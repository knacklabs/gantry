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
import type { ToolId } from '../../../../domain/tools/tools.js';
import { nowIso } from '../../../../shared/time/datetime.js';
import { lockAgentMcpBindingSet } from './mcp-binding-authority-fence.postgres.js';
import {
  capabilityIdForServer,
  grantMcpServerCapability,
} from '../../../../application/mcp/mcp-attachment-capability.js';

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
    if (
      binding.status !== 'active' ||
      grant.server.allowedToolPatterns.length === 0
    ) {
      await revokeMcpServerCapability(grant);
    } else if (grantServerIds.includes(server.id)) {
      await grantMcpServerCapability(grant);
    }
  }
}
