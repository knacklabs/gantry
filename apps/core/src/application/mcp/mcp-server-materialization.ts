import type {
  MaterializedMcpServer,
  McpCredentialRef,
} from '../../domain/mcp/mcp-servers.js';
import { reviewedMcpToolPatterns } from '../../shared/mcp-tool-scope.js';
import { formatMissingGantrySecretsMessage } from '../../shared/user-visible-messages.js';
import { ApplicationError } from '../common/application-error.js';
import type { OwnerAttentionService } from '../attention/owner-attention-service.js';
import { mcpCredentialMissingKey } from '../../domain/attention/owner-attention.js';
import type { AppId } from '../../domain/app/app.js';
import { STDIO_TEMPLATE_COMMANDS } from './mcp-server-policy.js';

export type SdkMcpServerConfig =
  | {
      type?: 'stdio';
      command: string;
      args?: string[];
      env?: Record<string, string>;
    }
  | { type: 'http'; url: string; headers?: Record<string, string> }
  | { type: 'sse'; url: string; headers?: Record<string, string> };

export interface MaterializedMcpCapability {
  appId: string;
  agentId: string;
  conversationId?: string;
  threadId?: string;
  name: string;
  serverId: string;
  bindingId: string;
  sourceRevision?: string;
  config: SdkMcpServerConfig;
  allowedToolPatterns: string[];
  autoApproveToolPatterns: string[];
  allowedToolNames: string[];
  autoApproveToolNames: string[];
  networkHosts: string[];
  required: boolean;
}

export function materializeMcpRecord(
  record: MaterializedMcpServer,
  credentialEnv: Record<string, string>,
): MaterializedMcpCapability {
  const config = record.definition.config;
  const credentialValues = resolveCredentialValues(
    record.definition.credentialRefs,
    credentialEnv,
  );
  const definitionPatterns = reviewedMcpToolPatterns(record.definition);
  // Per-agent scope: when the binding declares its own allowed tool patterns,
  // the agent is restricted to that subset of the server definition. Empty means
  // the agent inherits the definition's full reviewed set.
  const bindingPatterns = record.binding.allowedToolPatterns ?? [];
  const allowedToolPatterns =
    bindingPatterns.length > 0 ? bindingPatterns : definitionPatterns;
  const allowedToolNames = allowedToolPatterns.map(
    (tool) => `mcp__${record.definition.name}__${tool}`,
  );
  const autoApproveToolNames = record.definition.autoApproveToolPatterns.map(
    (tool) => `mcp__${record.definition.name}__${tool}`,
  );
  if (config.transport === 'http' || config.transport === 'sse') {
    if (!config.url) {
      throw new ApplicationError(
        'INVALID_REQUEST',
        `${config.transport} MCP server requires url.`,
      );
    }
    const headers = {
      ...(config.headers ?? {}),
      ...credentialValues.headers,
    };
    return {
      appId: record.definition.appId,
      agentId: record.binding.agentId,
      conversationId: record.binding.conversationId,
      threadId: record.binding.threadId,
      name: record.definition.name,
      serverId: record.definition.id,
      bindingId: record.binding.id,
      sourceRevision: mcpSourceRevision(record),
      config: {
        type: config.transport,
        url: config.url,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      },
      allowedToolPatterns,
      autoApproveToolPatterns: record.definition.autoApproveToolPatterns,
      allowedToolNames,
      autoApproveToolNames,
      networkHosts: record.definition.networkHosts ?? [],
      required: record.binding.required,
    };
  }

  const template = STDIO_TEMPLATE_COMMANDS[config.templateId ?? ''];
  if (!template) {
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Stored MCP stdio_template config references an unsupported templateId.',
    );
  }
  const env = {
    ...(config.env ?? {}),
    ...credentialValues.env,
  };
  return {
    appId: record.definition.appId,
    agentId: record.binding.agentId,
    conversationId: record.binding.conversationId,
    threadId: record.binding.threadId,
    name: record.definition.name,
    serverId: record.definition.id,
    bindingId: record.binding.id,
    sourceRevision: mcpSourceRevision(record),
    config: {
      type: 'stdio',
      command: template.command,
      args: [...template.args, ...(config.args ?? [])],
      ...(Object.keys(env).length > 0 ? { env } : {}),
    },
    allowedToolPatterns,
    autoApproveToolPatterns: record.definition.autoApproveToolPatterns,
    allowedToolNames,
    autoApproveToolNames,
    networkHosts: record.definition.networkHosts ?? [],
    required: record.binding.required,
  };
}

function mcpSourceRevision(record: MaterializedMcpServer): string {
  return JSON.stringify({
    serverId: record.definition.id,
    serverUpdatedAt: record.definition.updatedAt,
    bindingId: record.binding.id,
    bindingUpdatedAt: record.binding.updatedAt,
  });
}

/** A tool server login is not stored yet. The owner adds it; the chat never sees the names. */
export class MissingCapabilitySecretError extends ApplicationError {
  constructor(readonly names: readonly string[]) {
    super('INVALID_REQUEST', formatMissingGantrySecretsMessage(names));
    this.name = 'MissingCapabilitySecretError';
  }
}

/** Records a missing tool server login for the owner, and clears it once the server starts. */
export type McpOwnerAttention = Pick<
  OwnerAttentionService,
  'record' | 'resolve'
>;

export async function reportMcpLogin(
  ownerAttention: McpOwnerAttention | undefined,
  input: { appId: AppId; agentId: string },
  record: MaterializedMcpServer,
  missing?: MissingCapabilitySecretError,
): Promise<void> {
  if (!ownerAttention) return;
  const serverId = record.definition.id;
  if (!missing) {
    await ownerAttention.resolve({
      appId: input.appId,
      keyPrefix: mcpCredentialMissingKey(input.agentId, serverId),
    });
    return;
  }
  await ownerAttention.record({
    appId: input.appId,
    agentId: input.agentId,
    event: {
      kind: 'credential_missing',
      login: 'mcp',
      serverId,
      serverName: record.definition.displayName || record.definition.name,
      names: missing.names,
    },
  });
}

function resolveCredentialValues(
  refs: McpCredentialRef[],
  credentialEnv: Record<string, string>,
): { env: Record<string, string>; headers: Record<string, string> } {
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const missing: string[] = [];
  for (const ref of refs) {
    const value = credentialEnv[ref.name];
    if (!value) {
      missing.push(ref.name);
      continue;
    }
    if (ref.target === 'env') env[ref.key] = value;
    else headers[ref.key] = value;
  }
  if (missing.length > 0) {
    throw new MissingCapabilitySecretError([...new Set(missing)]);
  }
  return { env, headers };
}
