import type { AgentId } from '../../domain/agent/agent.js';
import type { AppId } from '../../domain/app/app.js';
import type { McpServerDefinition } from '../../domain/mcp/mcp-servers.js';
import type {
  McpServerRepository,
  ToolCatalogRepository,
} from '../../domain/ports/repositories.js';
import { ensureAgentToolCatalogItem } from '../../domain/tools/agent-tool-catalog-references.js';
import type {
  AgentToolBinding,
  ToolCatalogItem,
} from '../../domain/tools/tools.js';
import { semanticCapabilityRule } from '../../shared/semantic-capability-ids.js';
import {
  semanticCapabilityFromToolCatalogItem,
  type SemanticCapabilityDefinition,
} from '../../shared/semantic-capabilities.js';
import { stableSha256Json } from '../../shared/stable-hash.js';
import { nowIso } from '../../shared/time/datetime.js';

export interface McpCapabilityGrantInput {
  tools: ToolCatalogRepository;
  appId: AppId;
  agentId: AgentId;
  server: Pick<
    McpServerDefinition,
    | 'id'
    | 'appId'
    | 'name'
    | 'displayName'
    | 'riskClass'
    | 'allowedToolPatterns'
  >;
}

export function capabilityIdForServer(
  server: McpCapabilityGrantInput['server'],
): string {
  const name =
    server.name.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'server';
  // Catalog ids are global; preserve app/server identity when names normalize alike.
  return `mcp.${name}.${stableSha256Json([server.appId, server.id]).slice(0, 12)}`;
}

/** Writes the server's catalog definition; null while the server has no tools. */
export async function ensureMcpServerCapabilityItem(
  input: Omit<McpCapabilityGrantInput, 'agentId'>,
): Promise<ToolCatalogItem | null> {
  if (input.server.allowedToolPatterns.length === 0) return null;
  const capabilityId = capabilityIdForServer(input.server);
  const definition: SemanticCapabilityDefinition = {
    capabilityId,
    version: '1',
    displayName: input.server.displayName ?? input.server.name,
    category: 'mcp',
    risk:
      input.server.riskClass === 'low'
        ? 'read'
        : input.server.riskClass === 'medium'
          ? 'write'
          : 'admin',
    can: 'Call the tools allowed by this MCP server.',
    cannot: 'Call tools outside the reviewed server patterns.',
    credentialSource: 'configured_access',
    implementationBindings: [
      {
        kind: 'mcp_pattern',
        mcpServer: input.server.name,
        mcpToolPatterns: input.server.allowedToolPatterns,
      },
    ],
  };
  return ensureAgentToolCatalogItem({
    repository: input.tools,
    appId: input.appId,
    reference: semanticCapabilityRule(capabilityId),
    now: nowIso(),
    semanticCapabilityDefinitions: { [capabilityId]: definition },
  });
}

/** True for the server's own capability and its approved request capabilities. */
export function isMcpServerCatalogItem(
  tool: ToolCatalogItem,
  server: McpCapabilityGrantInput['server'],
): boolean {
  if (tool.id === `tool:capability:${capabilityIdForServer(server)}`) {
    return true;
  }
  const source = semanticCapabilityFromToolCatalogItem(tool)?.source as
    | { kind?: unknown; serverId?: unknown }
    | undefined;
  return (
    source?.kind === 'mcp_capability_proposal' && source.serverId === server.id
  );
}

export async function grantMcpServerCapability(
  input: McpCapabilityGrantInput,
): Promise<void> {
  const tool = await ensureMcpServerCapabilityItem(input);
  if (!tool) return;
  const now = nowIso();
  const existing = (await input.tools.listAgentToolBindings(input)).find(
    (binding) => binding.toolId === tool.id && binding.personId == null,
  );
  if (existing?.status === 'active') return;
  await input.tools.saveAgentToolBinding({
    id:
      existing?.id ??
      (`agent-tool-binding:${input.agentId}:${tool.id}` as AgentToolBinding['id']),
    appId: input.appId,
    agentId: input.agentId,
    toolId: tool.id,
    status: 'active',
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });
}

export interface AttachedToolServer {
  serverId: string;
  name: string;
  /** Null while the server has no allowed tools. */
  capability: { id: string; version: string } | null;
  tools: string[];
}

/** Tool servers attached to an employee, each with its one capability. */
export async function listAttachedToolServers(input: {
  mcpServers: Pick<McpServerRepository, 'listAgentBindings' | 'getServer'>;
  appId: AppId;
  agentId: AgentId;
}): Promise<AttachedToolServer[]> {
  const bindings = await input.mcpServers.listAgentBindings({
    appId: input.appId,
    agentId: input.agentId,
    limit: 500,
  });
  const servers = await Promise.all(
    bindings
      .filter((binding) => binding.status === 'active')
      .map((binding) => input.mcpServers.getServer(binding.serverId)),
  );
  return servers.flatMap((server) =>
    server && server.appId === input.appId
      ? [
          {
            serverId: server.id,
            name: server.displayName ?? server.name,
            capability:
              server.allowedToolPatterns.length > 0
                ? { id: capabilityIdForServer(server), version: '1' }
                : null,
            tools: server.allowedToolPatterns,
          },
        ]
      : [],
  );
}
