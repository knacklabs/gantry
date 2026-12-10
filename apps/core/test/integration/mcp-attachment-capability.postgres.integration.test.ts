import { afterEach, describe, expect, it } from 'vitest';

import { resolveAgentToolRuntimePolicy } from '@core/application/agents/agent-tool-runtime-rules.js';
import { McpServerService } from '@core/application/mcp/mcp-server-service.js';
import { materializeReviewedMcpCapabilities } from '@core/application/mcp/mcp-tool-proxy-capabilities.js';
import { isReviewedMcpToolAllowed } from '@core/application/mcp/mcp-tool-authorization.js';
import type { PostgresIntegrationRuntime } from '../harness/postgres-integration-runtime.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

// STORY: attaching-an-mcp-server-never-lets-the-a
// Attachment selects the reviewed server capability; source inventory alone
// previously left the agent unable to run any of the server's tools.
describe.runIf(hasPostgresIntegrationDatabase)(
  'MCP attachment capability',
  () => {
    let runtime: PostgresIntegrationRuntime | undefined;

    afterEach(async () => {
      await runtime?.cleanup();
    });

    it('grants run eligibility on single and bulk attach, revokes on detach, and grants nothing without allowed patterns', async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'mcp_attach',
      });
      const { repositories } = runtime;
      const appId = 'app:mcp-attach' as never;
      const agentIds = ['agent:single', 'agent:bulk'] as never[];
      const now = new Date().toISOString();
      await repositories.apps.saveApp({
        id: appId,
        slug: 'mcp-attach',
        name: 'MCP Attachment',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      for (const agentId of agentIds) {
        await repositories.agents.saveAgent({
          id: agentId,
          appId,
          name: agentId,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
      }
      const service = new McpServerService(
        repositories.mcpServers,
        repositories.agents,
        { tools: repositories.tools },
      );
      const server = await service.connectServer({
        appId,
        name: 'records',
        allowedToolPatterns: ['list_*', 'get_record'],
        riskClass: 'medium',
        sandboxProfileId: 'sandbox:records',
        transportConfig: {
          transport: 'stdio_template',
          templateId: 'npx-package',
          args: ['records-server'],
        },
      });
      const emptyServer = await service.connectServer({
        appId,
        name: 'inventory',
        sandboxProfileId: 'sandbox:inventory',
        transportConfig: {
          transport: 'stdio_template',
          templateId: 'npx-package',
          args: ['inventory-server'],
        },
      });
      await service.bindToAgent({
        appId,
        agentId: agentIds[0]!,
        serverId: emptyServer.id,
      });
      await service.bindToAgents({
        appId,
        agentIds: [agentIds[1]!],
        serverId: emptyServer.id,
      });
      for (const agentId of agentIds) {
        expect(
          await repositories.tools.listAgentToolBindings({ appId, agentId }),
        ).toEqual([]);
      }
      await service.bindToAgent({
        appId,
        agentId: agentIds[0]!,
        serverId: server.id,
      });
      await service.bindToAgents({
        appId,
        agentIds: [agentIds[1]!],
        serverId: server.id,
      });
      for (const agentId of agentIds) {
        const policy = await resolveAgentToolRuntimePolicy({
          repository: repositories.tools,
          appId,
          agentId,
          errorSubject: 'MCP attachment',
        });
        expect(policy.rules).toEqual([
          expect.stringMatching(/^capability:mcp\.records\.[0-9a-f]{12}$/),
          'mcp__records__list_*',
          'mcp__records__get_record',
        ]);
        expect(policy.semanticCapabilities).toEqual([
          expect.objectContaining({ risk: 'write' }),
        ]);
        const materialized = await materializeReviewedMcpCapabilities({
          appId,
          agentId,
          mcpServers: repositories.mcpServers,
          tools: repositories.tools,
        });
        const reviewed = materialized.find((item) => item.name === 'records')!;
        const inventory = materialized.find(
          (item) => item.name === 'inventory',
        )!;
        expect(isReviewedMcpToolAllowed(inventory, 'list_records')).toBe(false);
        expect(isReviewedMcpToolAllowed(reviewed, 'list_records')).toBe(true);
        expect(isReviewedMcpToolAllowed(reviewed, 'get_record')).toBe(true);
        expect(isReviewedMcpToolAllowed(reviewed, 'delete_record')).toBe(false);
        await service.unbindFromAgent({ appId, agentId, serverId: server.id });
        const detachedPolicy = await resolveAgentToolRuntimePolicy({
          repository: repositories.tools,
          appId,
          agentId,
          errorSubject: 'MCP attachment',
        });
        expect(detachedPolicy.rules).toEqual([]);
        expect(detachedPolicy.semanticCapabilities).toEqual([]);
        expect(
          await service.materializeForAgent({
            appId,
            agentId,
            serverIds: [server.id],
          }),
        ).toEqual([]);
      }
    }, 30_000);
  },
);
