import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { handleBrowserAgentRoutes } from '@core/control/server/routes/browser-agents.js';
import { handleBrowserMcpServerRoutes } from '@core/control/server/routes/browser-mcp-servers.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PostgresToolCatalogRepository } from '@core/adapters/storage/postgres/repositories/tool-repository.postgres.js';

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

// STORY: only-a-console-attach-may-grant-mcp-tool
// Real Console routes own approval; repository writers own revocation.
describe.runIf(hasPostgresIntegrationDatabase)(
  'MCP attachment capability',
  () => {
    let runtime: PostgresIntegrationRuntime | undefined;

    let httpServer: Server | undefined;

    afterEach(async () => {
      if (httpServer)
        await new Promise<void>((resolve, reject) =>
          httpServer!.close((error) => (error ? reject(error) : resolve())),
        );
      await runtime?.cleanup();
    });

    it('only Console attachment grants tools while every detach writer revokes', async () => {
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
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const settings = createDefaultRuntimeSettings();
      const authentication = new PostgresAuthenticationRepository(
        runtime.service.db,
      );
      const userId = await authentication.ensureLocalAdministrator(appId, now);
      const expires = new Date(Date.now() + 120_000).toISOString();
      await authentication.createBrowserSession({
        appId,
        userId,
        sessionHash: hashAuthToken('console-attach'),
        csrfHash: hashAuthToken('csrf'),
        idleExpiresAt: expires,
        absoluteExpiresAt: expires,
        now,
      });
      const ctx = {
        syncSettingsFromProjection: async () => {},
      } as unknown as ControlRouteContext;
      httpServer = createServer((req, res) => {
        const url = new URL(req.url!, settings.authentication.canonicalOrigin);
        void (async () => {
          if (
            await handleBrowserMcpServerRoutes(
              req,
              res,
              ctx,
              url.pathname,
              settings,
            )
          )
            return;
          await handleBrowserAgentRoutes(
            req,
            res,
            ctx,
            url.pathname,
            url,
            settings,
          );
        })().catch((error) => {
          res.statusCode = 500;
          res.end(String(error));
        });
      });
      httpServer.listen(0, '127.0.0.1');
      await once(httpServer, 'listening');
      const address = httpServer.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing HTTP address');
      const baseUrl = `http://127.0.0.1:${address.port}`;
      settings.authentication.canonicalOrigin = baseUrl;
      const consoleAttach = async (index: number, serverIds: McpServerId[]) => {
        const agentId = agentIds[index]!;
        const sourceEditor = index % 3 === 0;
        const bulk = index % 3 === 1;
        // The Sources editor replaces the whole list; server routes attach one
        // server per request.
        for (const serverId of sourceEditor ? serverIds.slice(-1) : serverIds) {
          const path = sourceEditor
            ? `/ui/api/agents/${encodeURIComponent(agentId)}/sources`
            : `/ui/api/mcp-servers/${encodeURIComponent(serverId)}/agents${bulk ? '' : '/' + encodeURIComponent(agentId)}`;
          const response = await fetch(baseUrl + path, {
            method: 'PUT',
            headers: {
              cookie: 'gantry_session=console-attach',
              'x-csrf-token': 'csrf',
              origin: baseUrl,
              'content-type': 'application/json',
            },
            body: JSON.stringify(
              sourceEditor
                ? {
                    sources: {
                      skills: [],
                      tools: [],
                      mcpServers: serverIds.map((id) => ({ id })),
                    },
                  }
                : bulk
                  ? { agentIds: [agentId] }
                  : {},
            ),
          });
          expect(await response.text()).not.toContain('INVALID_REQUEST');
          expect(response.status).toBe(200);
        }
      };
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
        await replaceAttachments(index, []);
        await consoleAttach(index, [emptyServer.id]);
        expect(
          await repositories.tools.listAgentToolBindings({ appId, agentId }),
        ).toEqual([]);
        await replaceAttachments(index, [emptyServer.id, server.id]);
        const sourceOnlyPolicy = await resolveAgentToolRuntimePolicy({
          repository: repositories.tools,
          appId,
          agentId,
          errorSubject: 'Source attachment',
        });
        expect(sourceOnlyPolicy.rules).toEqual([]);
        if (index === 0) {
          // Hold the real grant at its final write. The detach must either
          // finish before it (the regression) or wait for its transaction.
          let releaseWrite!: () => void;
          const writeGate = new Promise<void>((resolve) => {
            releaseWrite = resolve;
          });
          let grantPaused = false;
          const originalSave =
            PostgresToolCatalogRepository.prototype.saveAgentToolBinding;
          const save = vi
            .spyOn(
              PostgresToolCatalogRepository.prototype,
              'saveAgentToolBinding',
            )
            .mockImplementation(async function (
              this: PostgresToolCatalogRepository,
              binding,
            ) {
              if (
                binding.agentId === agentId &&
                binding.status === 'active' &&
                binding.toolId.startsWith('tool:capability:mcp.')
              ) {
                grantPaused = true;
                await writeGate;
              }
              await originalSave.call(this, binding);
            });
          await replaceAttachments(index, []);
          const attachment = consoleAttach(index, [emptyServer.id, server.id]);
          let detach: Promise<unknown> | undefined;
          let detachCommitted = false;
          const { service: storage, schemaName } = runtime;
          try {
            await vi.waitFor(() => expect(grantPaused).toBe(true), {
              timeout: 5_000,
            });
            detach = service
              .unbindFromAgent({ appId, agentId, serverId: server.id })
              .then((binding) => {
                detachCommitted = true;
                return binding;
              });
            await vi.waitFor(
              async () => {
                const { rows } = await storage.pool.query<{ waiting: boolean }>(
                  `SELECT EXISTS (
                    SELECT 1 FROM pg_locks
                    WHERE relation = to_regclass($1)
                      AND cardinality(pg_blocking_pids(pid)) > 0
                  ) AS waiting`,
                  [`${schemaName}.agents`],
                );
                expect(detachCommitted || rows[0]?.waiting).toBe(true);
              },
              { timeout: 5_000 },
            );
            releaseWrite();
            await Promise.all([attachment, detach]);
            const afterDetach = await resolveAgentToolRuntimePolicy({
              repository: repositories.tools,
              appId,
              agentId,
              errorSubject: 'Concurrent detach',
            });
            expect(afterDetach.rules).toEqual([]);
            // A later chat/settings attach must not inherit stale authority.
            await replaceAttachments(index, [emptyServer.id, server.id]);
            expect(
              (
                await repositories.tools.listAgentToolBindings({
                  appId,
                  agentId,
                })
              ).filter((binding) => binding.status === 'active'),
            ).toEqual([]);
          } finally {
            releaseWrite();
            await Promise.allSettled([attachment, detach]);
            save.mockRestore();
          }
        }
        if (index === 2) {
          // Commit a detach after the route attaches, before its grant step.
          const originalBind = McpServerService.prototype.bindToAgent;
          const bind = vi
            .spyOn(McpServerService.prototype, 'bindToAgent')
            .mockImplementation(async function (this: McpServerService, input) {
              const binding = await originalBind.call(this, input);
              await this.unbindFromAgent(input);
              return binding;
            });
          await replaceAttachments(index, []);
          try {
            await consoleAttach(index, [emptyServer.id, server.id]);
          } finally {
            bind.mockRestore();
          }
          expect(
            (
              await repositories.mcpServers.listAgentBindings({
                appId,
                agentId,
              })
            ).find((binding) => binding.serverId === server.id)?.status,
          ).toBe('disabled');
          expect(
            (
              await repositories.tools.listAgentToolBindings({ appId, agentId })
            ).filter((binding) => binding.status === 'active'),
          ).toEqual([]);
          await replaceAttachments(index, [emptyServer.id, server.id]);
        }
        await replaceAttachments(index, []);
        await consoleAttach(index, [emptyServer.id, server.id]);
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
