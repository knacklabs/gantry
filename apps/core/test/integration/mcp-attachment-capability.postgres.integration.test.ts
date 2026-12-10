import { afterEach, describe, expect, it } from 'vitest';

import { AgentCapabilityAdministrationService } from '@core/application/agents/agent-capability-administration-service.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { McpServerId } from '@core/domain/mcp/mcp-servers.js';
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

    it('grants run eligibility through every attachment writer, revokes on detach, and grants nothing without allowed patterns', async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'mcp_attach',
      });
      const { repositories } = runtime;
      const appId = 'app:mcp-attach' as never;
      const modes = [
        'single',
        'bulk',
        'sources',
        'access',
        'settings',
        'settings-batch',
      ] as const;
      const agentIds = modes.map((mode) => `agent:${mode}` as AgentId);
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
      // The approved agent-request path constructs this service without tools.
      const service = new McpServerService(
        repositories.mcpServers,
        repositories.agents,
      );
      const administration = new AgentCapabilityAdministrationService(
        repositories,
      );
      const replaceAttachments = async (
        index: number,
        serverIds: McpServerId[],
      ) => {
        const agentId = agentIds[index]!;
        const mode = modes[index]!;
        const sources = {
          skills: [],
          tools: [],
          mcpServers: serverIds.map((id) => ({ id })),
        };
        if (mode === 'sources') {
          await administration.replaceSources({ appId, agentId, sources });
        } else if (mode === 'access') {
          await administration.replaceAccessDocument({
            appId,
            agentId,
            sources,
            capabilities: [],
          });
        } else if (mode === 'settings' || mode === 'settings-batch') {
          // Desired-state reconciliation uses these replacement repository methods.
          // Preserve the old tool snapshot to prove detaching overrides a stale grant.
          const replacement = {
            agentId,
            toolBindings: await repositories.tools.listAgentToolBindings({
              appId,
              agentId,
            }),
            skillBindings: [],
            mcpBindings: serverIds.map((serverId) => ({
              id: `agent-mcp-binding:${agentId}:${serverId}` as never,
              appId,
              agentId,
              serverId,
              status: 'active' as const,
              required: false,
              permissionPolicyIds: [],
              allowedToolPatterns: [],
              createdAt: now,
              updatedAt: now,
            })),
            updatedAt: now,
          };
          if (mode === 'settings') {
            await repositories.agents.replaceAgentCapabilityBindings({
              appId,
              ...replacement,
            });
          } else {
            await repositories.agents.replaceAgentCapabilityBindingsBatch({
              appId,
              agents: [],
              replacements: [replacement],
              expectedMcpBindingAgentIds: [],
              expectedMcpBindings: [],
            });
          }
        } else {
          const existing = await repositories.mcpServers.listAgentBindings({
            appId,
            agentId,
          });
          for (const binding of existing) {
            if (!serverIds.includes(binding.serverId)) {
              await service.unbindFromAgent({
                appId,
                agentId,
                serverId: binding.serverId,
              });
            }
          }
          for (const serverId of serverIds) {
            if (
              existing.some(
                (binding) =>
                  binding.serverId === serverId && binding.status === 'active',
              )
            )
              continue;
            if (mode === 'single')
              await service.bindToAgent({ appId, agentId, serverId });
            else
              await service.bindToAgents({
                appId,
                agentIds: [agentId],
                serverId,
              });
          }
        }
      };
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
      for (const [index, agentId] of agentIds.entries()) {
        await replaceAttachments(index, [emptyServer.id]);
        expect(
          await repositories.tools.listAgentToolBindings({ appId, agentId }),
        ).toEqual([]);
        await replaceAttachments(index, [emptyServer.id, server.id]);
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
        await replaceAttachments(index, [emptyServer.id]);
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
