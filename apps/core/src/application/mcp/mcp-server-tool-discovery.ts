import type { AgentId } from '../../domain/agent/agent.js';
import type { AppId } from '../../domain/app/app.js';
import {
  assertNoRawSecretsInMcpConfig,
  type AgentMcpServerBinding,
  type McpCredentialRef,
  type McpServerDefinition,
  type McpServerId,
  type McpServerTransportConfig,
} from '../../domain/mcp/mcp-servers.js';
import type { HostnameLookup } from '../../domain/network/public-address-policy.js';
import type { McpServerRepository } from '../../domain/ports/repositories.js';
import { logger } from '../../infrastructure/logging/logger.js';
import { nowIso, nowMs } from '../../shared/time/datetime.js';
import { ApplicationError } from '../common/application-error.js';
import {
  materializeMcpRecord,
  MissingCapabilitySecretError,
} from './mcp-server-materialization.js';
import {
  assertRemoteMcpDestinationPublic,
  validateTransportConfig,
} from './mcp-server-policy.js';
import {
  fetchMcpToolListPages,
  type McpToolListClient,
} from './mcp-tool-list-fetch.js';
import { closeCachedMcpClient } from './mcp-tool-proxy-client-cache.js';
import {
  connectMcpToolProxyClient,
  MCP_TOOL_PROXY_CLIENT_ADAPTERS,
  type McpToolProxyClientAdapters,
} from './mcp-tool-proxy-connection.js';

const LISTING_TIMEOUT_MS = 10_000;
const DISCOVERY_CACHE_MS = 60_000;

export type McpToolDiscoveryStatus =
  | 'listed'
  | 'needs_login'
  | 'local_process'
  | 'unreachable';

export interface McpToolDiscoveryResult {
  status: McpToolDiscoveryStatus;
  tools: Array<{ name: string; description?: string }>;
  truncated: boolean;
}

type ListingClient = McpToolListClient & {
  connect(transport: unknown, options: { timeout: number }): Promise<unknown>;
  close(): Promise<unknown> | unknown;
};

export interface McpToolListingInput {
  appId: AppId;
  config: McpServerTransportConfig;
  credentialRefs: McpCredentialRef[];
  /** Login values for the credential refs. Absent means no login is known. */
  resolvedCredentials?: Record<string, string>;
  egressDenylist: readonly string[];
  lookupHostname?: HostnameLookup;
  timeoutMs?: number;
  /** Client adapters; the runtime's MCP SDK adapters by default. */
  adapters?: McpToolProxyClientAdapters<unknown, ListingClient>;
}

const empty = (status: McpToolDiscoveryStatus): McpToolDiscoveryResult => ({
  status,
  tools: [],
  truncated: false,
});

/**
 * Lists the tools of a server described by its transport config, through the
 * same checks and client path the runtime uses. Refused addresses throw
 * ApplicationError; a login wall gives needs_login and any other failure
 * gives unreachable. The client never outlives the call.
 */
export async function listMcpToolsForConfig(
  input: McpToolListingInput,
): Promise<McpToolDiscoveryResult> {
  const { config } = input;
  if (config.transport === 'stdio_template') return empty('local_process');
  validateTransportConfig(config);
  assertNoRawSecretsInMcpConfig(config);
  await assertRemoteMcpDestinationPublic(config, input.lookupHostname);
  if (input.credentialRefs.length > 0 && !input.resolvedCredentials) {
    return empty('needs_login');
  }
  let capability;
  try {
    capability = materializeMcpRecord(
      previewRecord(input),
      input.resolvedCredentials ?? {},
    );
  } catch (error) {
    if (error instanceof MissingCapabilitySecretError) {
      return empty('needs_login');
    }
    throw error;
  }
  const adapters: McpToolProxyClientAdapters<unknown, ListingClient> =
    input.adapters ?? MCP_TOOL_PROXY_CLIENT_ADAPTERS;
  const timeoutMs = input.timeoutMs ?? LISTING_TIMEOUT_MS;
  const startedAt = nowMs();
  try {
    const client = await connectMcpToolProxyClient(
      capability,
      {
        lookupHostname: input.lookupHostname,
        egressDenylist: input.egressDenylist,
        timeoutMs,
      },
      adapters,
    );
    const listed = await fetchMcpToolListPages({
      client,
      timeoutMs: Math.max(1, timeoutMs - (nowMs() - startedAt)),
    });
    return {
      status: 'listed',
      tools: listed.tools.map((tool) => ({
        name: tool.name,
        ...(typeof tool.description === 'string'
          ? { description: tool.description }
          : {}),
      })),
      truncated: listed.truncated,
    };
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    if (isLoginRefusal(error)) return empty('needs_login');
    logger.warn(
      { err: error, code: 'MCP_TOOL_LISTING_FAILED' },
      'Tool server could not be reached to list its tools',
    );
    return empty('unreachable');
  } finally {
    await closeCachedMcpClient(capability);
  }
}

/**
 * The SDK's HTTP and SSE errors carry the status as a number. Gantry passes
 * no auth provider, so the SDK never throws its own unauthorized error here.
 */
function isLoginRefusal(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 401 || code === 403;
}

/** A one-off record with a random id, so no cached client is shared. */
function previewRecord(input: McpToolListingInput) {
  const now = nowIso();
  const id = `mcp-preview:${crypto.randomUUID()}` as McpServerId;
  const definition: McpServerDefinition = {
    id,
    appId: input.appId,
    name: 'console-preview',
    status: 'active',
    createdSource: 'admin',
    riskClass: 'medium',
    transport: input.config.transport,
    config: input.config,
    allowedToolPatterns: [],
    autoApproveToolPatterns: [],
    credentialRefs: input.credentialRefs,
    networkHosts: [],
    createdAt: now,
    updatedAt: now,
  };
  const binding: AgentMcpServerBinding = {
    id: id as string as AgentMcpServerBinding['id'],
    appId: input.appId,
    agentId: 'console-preview' as AgentId,
    serverId: id,
    status: 'active',
    required: false,
    permissionPolicyIds: [],
    allowedToolPatterns: [],
    createdAt: now,
    updatedAt: now,
  };
  return { definition, binding };
}

const savedServerCache = new Map<
  string,
  { expiresAt: number; result: McpToolDiscoveryResult }
>();

type SavedServerListingOptions = Pick<
  McpToolListingInput,
  'egressDenylist' | 'lookupHostname'
>;

/**
 * Discovery for a saved server. A server that needs a login borrows the
 * login of its first active attached employee. Results are kept 60 seconds.
 */
export async function discoverSavedMcpServerTools(
  input: {
    server: McpServerDefinition;
    mcpServers: McpServerRepository;
    resolveCredentialEnv: (agentId: AgentId) => Promise<Record<string, string>>;
    listActiveAgentIds: () => Promise<AgentId[]>;
  },
  options: SavedServerListingOptions,
): Promise<McpToolDiscoveryResult> {
  const { server } = input;
  const key = `${server.appId}:${server.id}`;
  const cached = savedServerCache.get(key);
  if (cached && cached.expiresAt > nowMs()) return cached.result;
  const result = await listMcpToolsForConfig({
    ...options,
    appId: server.appId,
    config: server.config,
    credentialRefs: server.credentialRefs,
    resolvedCredentials: await borrowedLogin(input),
  });
  savedServerCache.set(key, {
    expiresAt: nowMs() + DISCOVERY_CACHE_MS,
    result,
  });
  return result;
}

/** The first active attached employee's login, when the server needs one. */
async function borrowedLogin(
  input: Parameters<typeof discoverSavedMcpServerTools>[0],
): Promise<Record<string, string> | undefined> {
  const { server } = input;
  if (
    server.transport === 'stdio_template' ||
    server.credentialRefs.length === 0
  ) {
    return undefined;
  }
  const activeAgentIds = await input.listActiveAgentIds();
  const bindings = await input.mcpServers.listAgentBindingsForAgents({
    appId: server.appId,
    agentIds: activeAgentIds,
  });
  const lender = bindings.find(
    (binding) => binding.serverId === server.id && binding.status === 'active',
  );
  return lender ? input.resolveCredentialEnv(lender.agentId) : undefined;
}
