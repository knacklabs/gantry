import { and, eq } from 'drizzle-orm';

import type { CanonicalExecutor } from './canonical-graph-repository.postgres.js';
import { PostgresToolCatalogRepository } from './tool-repository.postgres.js';
import * as pgSchema from '../schema/schema.js';
import type { AgentId } from '../../../../domain/agent/agent.js';
import type { AppId } from '../../../../domain/app/app.js';
import type { McpServerDefinition } from '../../../../domain/mcp/mcp-servers.js';
import type { ToolCatalogRepository } from '../../../../domain/ports/repositories.js';
import { ensureAgentToolCatalogItem } from '../../../../domain/tools/agent-tool-catalog-references.js';
import type {
  AgentToolBinding,
  ToolId,
} from '../../../../domain/tools/tools.js';
import { semanticCapabilityRule } from '../../../../shared/semantic-capability-ids.js';
import type { SemanticCapabilityDefinition } from '../../../../shared/semantic-capabilities.js';
import { stableSha256Json } from '../../../../shared/stable-hash.js';
import { nowIso } from '../../../../shared/time/datetime.js';

interface McpCapabilityGrantInput {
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

function capabilityIdForServer(
  server: McpCapabilityGrantInput['server'],
): string {
  const name =
    server.name.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'server';
  // Catalog ids are global; preserve app/server identity when names normalize alike.
  return `mcp.${name}.${stableSha256Json([server.appId, server.id]).slice(0, 12)}`;
}

async function grantMcpServerCapability(
  input: McpCapabilityGrantInput,
): Promise<void> {
  if (input.server.allowedToolPatterns.length === 0) return;
  const now = nowIso();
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
  const tool = await ensureAgentToolCatalogItem({
    repository: input.tools,
    appId: input.appId,
    reference: semanticCapabilityRule(capabilityId),
    now,
    semanticCapabilityDefinitions: { [capabilityId]: definition },
  });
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

async function revokeMcpServerCapability(
  input: McpCapabilityGrantInput,
): Promise<void> {
  const now = nowIso();
  await input.tools.disableAgentToolBinding({
    appId: input.appId,
    agentId: input.agentId,
    toolId: `tool:capability:${capabilityIdForServer(input.server)}` as ToolId,
    updatedAt: now,
  });
}

/** Keep automatic grants in the same transaction as every MCP attachment writer. */
export async function syncMcpAttachmentCapabilities(
  db: CanonicalExecutor,
  input: { appId: AppId; agentId: AgentId },
): Promise<void> {
  const rows = await db
    .select({
      binding: pgSchema.agentMcpServerBindingsPostgres,
      server: pgSchema.mcpServersPostgres,
    })
    .from(pgSchema.agentMcpServerBindingsPostgres)
    .innerJoin(
      pgSchema.mcpServersPostgres,
      and(
        eq(
          pgSchema.mcpServersPostgres.id,
          pgSchema.agentMcpServerBindingsPostgres.serverId,
        ),
        eq(
          pgSchema.mcpServersPostgres.appId,
          pgSchema.agentMcpServerBindingsPostgres.appId,
        ),
      ),
    )
    .where(
      and(
        eq(pgSchema.agentMcpServerBindingsPostgres.appId, input.appId),
        eq(pgSchema.agentMcpServerBindingsPostgres.agentId, input.agentId),
      ),
    );
  const tools = new PostgresToolCatalogRepository(db);
  for (const { binding, server } of rows) {
    const grant = {
      ...input,
      tools,
      server: {
        id: server.id as McpServerDefinition['id'],
        appId: input.appId,
        name: server.name,
        displayName: server.displayName ?? undefined,
        riskClass: server.riskClass as McpServerDefinition['riskClass'],
        allowedToolPatterns: JSON.parse(
          server.allowedToolPatternsJson,
        ) as string[],
      },
    };
    if (
      binding.status === 'active' &&
      grant.server.allowedToolPatterns.length > 0
    ) {
      await grantMcpServerCapability(grant);
    } else {
      await revokeMcpServerCapability(grant);
    }
  }
}
