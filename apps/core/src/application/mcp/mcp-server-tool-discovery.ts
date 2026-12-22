import type { AgentId } from '../../domain/agent/agent.js';
import type { AppId } from '../../domain/app/app.js';
import type {
  AgentMcpServerBinding,
  McpCredentialRef,
  McpServerDefinition,
  McpServerId,
  McpServerTransportConfig,
} from '../../domain/mcp/mcp-servers.js';
import type { HostnameLookup } from '../../domain/network/public-address-policy.js';
import type { McpServerRepository } from '../../domain/ports/repositories.js';
import { nowIso, nowMs } from '../../shared/time/datetime.js';
import {
  materializeMcpRecord,
  MissingCapabilitySecretError,
} from './mcp-server-materialization.js';
import {
  assertRemoteMcpDestinationPublic,
  type RemoteMcpDnsValidationCache,
  validateTransportConfig,
} from './mcp-server-policy.js';
import { fetchMcpToolListPages } from './mcp-tool-list-fetch.js';
import {
  connectMcpToolProxyClient,
  MCP_TOOL_PROXY_CLIENT_ADAPTERS,
} from './mcp-tool-proxy-connection.js';

const DISCOVERY_TIMEOUT_MS = 15_000;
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

export interface McpToolDiscoveryTarget {
  appId: AppId;
  name: string;
  transportConfig: McpServerTransportConfig;
  credentialRefs?: McpCredentialRef[];
  /** Login values for the credential refs, resolved by the caller. */
  credentialEnv?: Record<string, string>;
  networkHosts?: string[];
  sandboxProfileId?: string;
}

export interface McpToolDiscoveryOptions {
  lookupHostname?: HostnameLookup;
  dnsValidationCache?: RemoteMcpDnsValidationCache;
  egressDenylist?: readonly string[];
}

const empty = (status: McpToolDiscoveryStatus): McpToolDiscoveryResult => ({
  status,
  tools: [],
  truncated: false,
});

/**
 * Lists a server's tools whatever its allowed patterns are, through the same
 * checks and client path the runtime uses.
 */
export async function discoverMcpServerTools(
  target: McpToolDiscoveryTarget,
  options: McpToolDiscoveryOptions = {},
): Promise<McpToolDiscoveryResult> {
  const config = target.transportConfig;
  if (config.transport === 'stdio_template') return empty('local_process');
  let capability;
  try {
    capability = materializeMcpRecord(
      discoveryRecord(target),
      target.credentialEnv ?? {},
    );
  } catch (error) {
    if (error instanceof MissingCapabilitySecretError) {
      return empty('needs_login');
    }
    throw error;
  }
  try {
    validateTransportConfig(config, {
      sandboxProfileId: target.sandboxProfileId,
    });
    await assertRemoteMcpDestinationPublic(config, options.lookupHostname, {
      cache: options.dnsValidationCache,
    });
    const client = await connectMcpToolProxyClient(
      capability,
      options,
      MCP_TOOL_PROXY_CLIENT_ADAPTERS,
    );
    const listed = await fetchMcpToolListPages({
      client,
      timeoutMs: DISCOVERY_TIMEOUT_MS,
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
  } catch {
    return empty('unreachable');
  }
}

function discoveryRecord(target: McpToolDiscoveryTarget) {
  const now = nowIso();
  const id = `mcp:discovery:${target.name}` as McpServerId;
  const definition: McpServerDefinition = {
    id,
    appId: target.appId,
    name: target.name,
    status: 'active',
    createdSource: 'admin',
    riskClass: 'medium',
    transport: target.transportConfig.transport,
    config: target.transportConfig,
    allowedToolPatterns: [],
    autoApproveToolPatterns: [],
    credentialRefs: target.credentialRefs ?? [],
    networkHosts: target.networkHosts ?? [],
    sandboxProfileId: target.sandboxProfileId,
    createdAt: now,
    updatedAt: now,
  };
  const binding: AgentMcpServerBinding = {
    id: `agent-mcp-binding:discovery:${id}` as AgentMcpServerBinding['id'],
    appId: target.appId,
    agentId: 'discovery' as AgentId,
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
  options: McpToolDiscoveryOptions = {},
): Promise<McpToolDiscoveryResult> {
  const { server } = input;
  const key = `${server.appId}:${server.id}`;
  const cached = savedServerCache.get(key);
  if (cached && cached.expiresAt > nowMs()) return cached.result;
  const result = await discoverWithEmployeeLogin(input, options);
  savedServerCache.set(key, {
    expiresAt: nowMs() + DISCOVERY_CACHE_MS,
    result,
  });
  return result;
}

async function discoverWithEmployeeLogin(
  input: Parameters<typeof discoverSavedMcpServerTools>[0],
  options: McpToolDiscoveryOptions,
): Promise<McpToolDiscoveryResult> {
  const { server } = input;
  const target: McpToolDiscoveryTarget = {
    appId: server.appId,
    name: server.name,
    transportConfig: server.config,
    credentialRefs: server.credentialRefs,
    networkHosts: server.networkHosts,
    sandboxProfileId: server.sandboxProfileId,
  };
  if (
    server.transport === 'stdio_template' ||
    server.credentialRefs.length === 0
  ) {
    return discoverMcpServerTools(target, options);
  }
  const activeAgentIds = new Set(await input.listActiveAgentIds());
  const bindings = await input.mcpServers.listAgentBindingsForAgents({
    appId: server.appId,
    agentIds: [...activeAgentIds],
  });
  const lender = bindings.find(
    (binding) => binding.serverId === server.id && binding.status === 'active',
  );
  if (!lender) return empty('needs_login');
  return discoverMcpServerTools(
    {
      ...target,
      credentialEnv: await input.resolveCredentialEnv(lender.agentId),
    },
    options,
  );
}
