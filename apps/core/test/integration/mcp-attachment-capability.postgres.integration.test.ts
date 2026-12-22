import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { handleBrowserAgentRoutes } from '@core/control/server/routes/browser-agents.js';
import { handleBrowserMcpServerRoutes } from '@core/control/server/routes/browser-mcp-servers.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { capabilityIdForServer } from '@core/application/mcp/mcp-attachment-capability.js';
import { buildReviewedMcpCapabilityCandidate } from '@core/application/mcp/mcp-capability-candidate.js';
import { grantConsoleMcpAttachments } from '@core/adapters/storage/postgres/repositories/mcp-attachment-capability.postgres.js';
import { tryAcquireRuntimeAdvisoryLease } from '@core/adapters/storage/postgres/runtime-store.js';
import {
  loadRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { syncRuntimeSettingsFromProjection } from '@core/config/settings/restart-sync.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import { ensureAgentToolCatalogItem } from '@core/domain/tools/agent-tool-catalog-references.js';
import type { AppId } from '@core/domain/app/app.js';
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

// Done when 3: the owner changes a tool server's allowed tools after adding it,
// and attached employees use them without reattaching. The server's catalog
// items carry the on/off switch; employee bindings keep the owner's choice.
describe.runIf(hasPostgresIntegrationDatabase)(
  'changing a tool server allowed tools',
  () => {
    let runtime: PostgresIntegrationRuntime | undefined;
    const appId = 'default' as AppId;
    const first = 'agent:main_agent' as AgentId;
    const second = 'agent:second_agent' as AgentId;

    afterEach(async () => {
      await runtime?.cleanup();
      runtime = undefined;
    });

    async function setup() {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'mcp_allowed',
      });
      const { repositories } = runtime;
      const now = new Date().toISOString();
      await repositories.apps.saveApp({
        id: appId,
        slug: 'default',
        name: 'Default',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      for (const [id, name] of [
        [first, 'Main'],
        [second, 'Second'],
      ] as const) {
        await repositories.agents.saveAgent({
          id,
          appId,
          name,
          folder: id.replace('agent:', ''),
          status: 'active',
          createdAt: now,
          updatedAt: now,
        } as never);
      }
      const service = new McpServerService(
        repositories.mcpServers,
        repositories.agents,
      );
      const server = await service.connectServer({
        appId,
        name: 'records',
        sandboxProfileId: 'sandbox:records',
        transportConfig: {
          transport: 'stdio_template',
          templateId: 'npx-package',
          args: ['records-server'],
        },
      });
      const db = runtime.service.db;
      const attach = async (agentId: AgentId) => {
        await service.bindToAgent({ appId, agentId, serverId: server.id });
        await grantConsoleMcpAttachments(db, {
          appId,
          agentId,
          serverIds: [server.id],
        });
      };
      const setTools = (allowedToolPatterns: string[]) =>
        service.updateAllowedTools({
          appId,
          serverId: server.id,
          allowedToolPatterns,
        });
      const capabilityToolId = `tool:capability:${capabilityIdForServer(server)}`;
      const serverBindings = async (agentId: AgentId) =>
        (await repositories.tools.listAgentToolBindings({ appId, agentId }))
          .filter((binding) => binding.toolId === capabilityToolId)
          .map((binding) => binding.status);
      const policy = (agentId: AgentId) =>
        resolveAgentToolRuntimePolicy({
          repository: repositories.tools,
          appId,
          agentId,
          errorSubject: 'Allowed tools',
        });
      const reviewedRecords = async (agentId: AgentId) =>
        (
          await materializeReviewedMcpCapabilities({
            appId,
            agentId,
            mcpServers: repositories.mcpServers,
            tools: repositories.tools,
          })
        ).find((item) => item.name === 'records');
      const seedApprovedRequest = async (agentId: AgentId) => {
        const candidate = await buildReviewedMcpCapabilityCandidate({
          mcpServers: repositories.mcpServers,
          appId,
          agentId,
          serverName: 'records',
          tools: ['get_record'],
          displayName: 'Read records',
        });
        const item = await ensureAgentToolCatalogItem({
          repository: repositories.tools,
          appId,
          reference: `capability:${candidate.definition.capabilityId}`,
          now,
          semanticCapabilityDefinitions: {
            [candidate.definition.capabilityId]: candidate.definition,
          },
        });
        await repositories.tools.saveAgentToolBinding({
          id: `agent-tool-binding:${agentId}:${item.id}` as never,
          appId,
          agentId,
          toolId: item.id,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        return item;
      };
      return {
        repositories,
        service,
        server,
        attach,
        setTools,
        capabilityToolId,
        serverBindings,
        policy,
        reviewedRecords,
        seedApprovedRequest,
      };
    }

    it('re-syncs attached employees when the allowed tools change', async () => {
      const t = await setup();
      const administration = new AgentCapabilityAdministrationService(
        t.repositories,
      );
      // Attached while the server has no tools: no grant yet.
      await t.attach(first);
      await t.attach(second);
      expect(await t.serverBindings(first)).toEqual([]);

      // Empty to set: an employee attached earlier gets a binding.
      await t.setTools(['get_record']);
      expect(await t.serverBindings(first)).toEqual(['active']);
      expect((await t.policy(first)).rules).toContain(
        'mcp__records__get_record',
      );

      // Set to wider: the definition changes, no second binding is made.
      await t.setTools(['get_record', 'list_*']);
      expect(await t.serverBindings(first)).toEqual(['active']);
      const widened = await t.repositories.tools.getTool(
        t.capabilityToolId as never,
      );
      expect(JSON.stringify(widened?.inputSchema)).toContain('list_*');
      expect((await t.policy(first)).rules).toContain('mcp__records__list_*');

      // The owner switches the server off for the second employee only.
      await administration.replaceCapabilities({
        appId,
        agentId: second,
        capabilities: [],
      });
      expect(await t.serverBindings(second)).toEqual(['disabled']);

      const approved = await t.seedApprovedRequest(first);
      const before = await t.reviewedRecords(first);
      expect(before && isReviewedMcpToolAllowed(before, 'get_record')).toBe(
        true,
      );

      // Set to empty: every catalog item of the server is off, bindings stay.
      await t.setTools([]);
      expect(
        (await t.repositories.tools.getTool(t.capabilityToolId as never))
          ?.status,
      ).toBe('disabled');
      expect((await t.repositories.tools.getTool(approved.id))?.status).toBe(
        'disabled',
      );
      expect(await t.serverBindings(first)).toEqual(['active']);
      const emptied = await t.policy(first);
      expect(emptied.rules).toEqual([]);
      expect(emptied.runtimeAccess).toEqual([]);
      const afterEmpty = await t.reviewedRecords(first);
      expect(
        afterEmpty ? isReviewedMcpToolAllowed(afterEmpty, 'get_record') : false,
      ).toBe(false);

      // Set again: tools are back without reattaching; the switched-off
      // employee stays off.
      await t.setTools(['get_record']);
      expect((await t.policy(first)).rules).toContain(
        'mcp__records__get_record',
      );
      expect(await t.serverBindings(second)).toEqual(['disabled']);

      // Detach then reattach still grants.
      await t.service.unbindFromAgent({
        appId,
        agentId: first,
        serverId: t.server.id,
      });
      expect(await t.serverBindings(first)).toEqual(['disabled']);
      await t.attach(first);
      expect(await t.serverBindings(first)).toEqual(['active']);
    }, 30_000);

    it('saving Capabilities while a server is empty keeps the binding', async () => {
      const t = await setup();
      const administration = new AgentCapabilityAdministrationService(
        t.repositories,
      );
      await t.setTools(['get_record']);
      await t.attach(first);
      const capabilityId = capabilityIdForServer(t.server);
      await t.setTools([]);
      for (const capabilities of [[], [{ id: capabilityId, version: '1' }]]) {
        await administration.replaceCapabilities({
          appId,
          agentId: first,
          capabilities,
        });
        expect(await t.serverBindings(first)).toEqual(['active']);
        await administration.replaceAccessDocument({
          appId,
          agentId: first,
          sources: {
            skills: [],
            tools: [],
            mcpServers: [{ id: t.server.id }],
          },
          capabilities,
        });
        expect(await t.serverBindings(first)).toEqual(['active']);
      }
      await t.setTools(['get_record']);
      expect((await t.policy(first)).rules).toContain(
        'mcp__records__get_record',
      );
    }, 30_000);

    it("emptying a server keeps settings sync working and keeps the employee's choice", async () => {
      const t = await setup();
      const home = process.env.GANTRY_HOME!;
      fs.writeFileSync(
        `${home}/.env`,
        `GANTRY_DATABASE_URL=${process.env.GANTRY_TEST_DATABASE_URL}\nSECRET_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}\n`,
      );
      saveRuntimeSettings(home, createDefaultRuntimeSettings());
      const rt = runtime!;
      _setRuntimeStorageForTest(rt.storageRuntime);
      const sync = () =>
        syncRuntimeSettingsFromProjection({
          runtimeHome: home,
          ops: rt.ops,
          repositories: rt.repositories,
          appId,
          settingsRevisions: rt.repositories.settingsRevisions,
          pool: rt.service.pool,
          leases: { tryAcquire: tryAcquireRuntimeAdvisoryLease },
        });
      await t.setTools(['get_record']);
      await t.attach(first);
      const approved = await t.seedApprovedRequest(first);
      await sync();

      await t.setTools([]);
      await sync();
      const exported = loadRuntimeSettings(home);
      const capabilityIds = exported.agents.main_agent?.capabilities.map(
        (capability) => capability.id,
      );
      expect(capabilityIds).toEqual(
        expect.arrayContaining([
          capabilityIdForServer(t.server),
          approved.name.replace(/^capability:/, ''),
        ]),
      );
      const desired = new SettingsDesiredStateService({
        ops: rt.ops as never,
        repositories: rt.repositories as never,
        appId,
      });
      const reconciled = await desired.reconcile(exported);
      expect(reconciled.invalidReferences).toEqual([]);
      const active = (
        await t.repositories.tools.listAgentToolBindings({
          appId,
          agentId: first,
        })
      )
        .filter((binding) => binding.status === 'active')
        .map((binding) => binding.toolId);
      expect(active).toEqual(
        expect.arrayContaining([t.capabilityToolId, approved.id]),
      );

      await t.setTools(['get_record']);
      expect((await t.policy(first)).rules).toContain(
        'mcp__records__get_record',
      );

      exported.agents.main_agent!.capabilities.push({
        id: 'mcp.unknown.000000000000',
        version: '1',
      });
      const missing = await desired.reconcile(exported);
      expect(missing.invalidReferences).toEqual([
        expect.stringContaining('mcp.unknown.000000000000'),
      ]);
    }, 60_000);
  },
);
