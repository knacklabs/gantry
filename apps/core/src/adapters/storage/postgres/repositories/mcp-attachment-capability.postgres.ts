import { and, eq } from 'drizzle-orm';

import type {
  CanonicalDb,
  CanonicalExecutor,
} from './canonical-graph-repository.postgres.js';
import { PostgresToolCatalogRepository } from './tool-repository.postgres.js';
import * as pgSchema from '../schema/schema.js';
import type { AgentId } from '../../../../domain/agent/agent.js';
import type { AppId } from '../../../../domain/app/app.js';
import type { McpServerDefinition } from '../../../../domain/mcp/mcp-servers.js';
import type { ToolCatalogRepository } from '../../../../domain/ports/repositories.js';
import type {
  AgentToolBinding,
  ToolCatalogItem,
  ToolId,
} from '../../../../domain/tools/tools.js';
import { nowIso } from '../../../../shared/time/datetime.js';
import { lockAgentMcpBindingSet } from './mcp-binding-authority-fence.postgres.js';
import {
  capabilityIdForServer,
  ensureMcpServerCapabilityItem,
  grantMcpServerCapability,
  isMcpServerCatalogItem,
  type McpCapabilityGrantInput,
} from '../../../../application/mcp/mcp-attachment-capability.js';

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

/** Console approval shares the detach lock through its final capability write. */
export async function grantConsoleMcpAttachments(
  db: CanonicalDb,
  input: { appId: AppId; agentId: AgentId; serverIds: string[] },
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockAgentMcpBindingSet(tx, input);
    await syncMcpAttachmentCapabilities(tx, input, input.serverIds);
  });
}

/** Revoke invalid attachment grants in every writer; only the Console grants. */
export async function syncMcpAttachmentCapabilities(
  db: CanonicalExecutor,
  input: { appId: AppId; agentId: AgentId },
  grantServerIds: readonly string[] = [],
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
    // An empty server is switched off at its catalog items, not here.
    if (binding.status !== 'active') {
      await revokeMcpServerCapability(grant);
    } else if (grantServerIds.includes(server.id)) {
      await grantMcpServerCapability(grant);
    }
  }
}

type McpServerCatalogScope = McpCapabilityGrantInput['server'];

/** The server's catalog items, found by server id (never by name). */
export async function listMcpServerCatalogItems(
  tools: ToolCatalogRepository,
  server: McpServerCatalogScope,
): Promise<ToolCatalogItem[]> {
  const items = await tools.listTools({ appId: server.appId });
  return items.filter((tool) => isMcpServerCatalogItem(tool, server));
}

/**
 * Applies a server's new allowed tools inside the caller's transaction.
 * Empty patterns disable the server's catalog items and keep every binding,
 * so each employee's choice returns when tools are set again.
 */
export async function resyncMcpServerAllowedTools(
  db: CanonicalExecutor,
  server: McpServerCatalogScope,
): Promise<void> {
  const attached = await db
    .select({ agentId: pgSchema.agentMcpServerBindingsPostgres.agentId })
    .from(pgSchema.agentMcpServerBindingsPostgres)
    .innerJoin(
      pgSchema.agentsPostgres,
      and(
        eq(
          pgSchema.agentsPostgres.id,
          pgSchema.agentMcpServerBindingsPostgres.agentId,
        ),
        eq(
          pgSchema.agentsPostgres.appId,
          pgSchema.agentMcpServerBindingsPostgres.appId,
        ),
      ),
    )
    .where(
      and(
        eq(pgSchema.agentMcpServerBindingsPostgres.appId, server.appId),
        eq(pgSchema.agentMcpServerBindingsPostgres.serverId, server.id),
        eq(pgSchema.agentMcpServerBindingsPostgres.status, 'active'),
        eq(pgSchema.agentsPostgres.status, 'active'),
      ),
    );
  const agentIds = [...new Set(attached.map((row) => row.agentId))].sort();
  for (const agentId of agentIds) {
    await lockAgentMcpBindingSet(db, { appId: server.appId, agentId });
  }
  const tools = new PostgresToolCatalogRepository(db);
  const now = nowIso();
  const status = server.allowedToolPatterns.length > 0 ? 'active' : 'disabled';
  for (const item of await listMcpServerCatalogItems(tools, server)) {
    if (item.status !== status) {
      await tools.saveTool({ ...item, status, updatedAt: now as never });
    }
  }
  const capability = await ensureMcpServerCapabilityItem({
    tools,
    appId: server.appId,
    server,
  });
  if (!capability || agentIds.length === 0) return;
  const bound = await tools.listAgentToolBindingsForAgents({
    appId: server.appId,
    agentIds: agentIds as AgentId[],
  });
  for (const agentId of agentIds) {
    const hasRow = bound.some(
      (binding) =>
        binding.agentId === agentId &&
        binding.toolId === capability.id &&
        binding.personId == null,
    );
    if (hasRow) continue;
    await tools.saveAgentToolBinding({
      id: `agent-tool-binding:${agentId}:${capability.id}` as AgentToolBinding['id'],
      appId: server.appId,
      agentId: agentId as AgentId,
      toolId: capability.id,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
  }
}
