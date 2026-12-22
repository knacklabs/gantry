import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import * as pgSchema from '@core/adapters/storage/postgres/schema/index.js';
import {
  _setRuntimeStorageForTest,
  tryAcquireRuntimeAdvisoryLease,
} from '@core/adapters/storage/postgres/runtime-store.js';
import { grantConsoleMcpAttachments } from '@core/adapters/storage/postgres/repositories/mcp-attachment-capability.postgres.js';
import { resolveAgentToolRuntimePolicy } from '@core/application/agents/agent-tool-runtime-rules.js';
import { capabilityIdForServer } from '@core/application/mcp/mcp-attachment-capability.js';
import { buildReviewedMcpCapabilityCandidate } from '@core/application/mcp/mcp-capability-candidate.js';
import { McpServerService } from '@core/application/mcp/mcp-server-service.js';
import { materializeReviewedMcpCapabilities } from '@core/application/mcp/mcp-tool-proxy-capabilities.js';
import { isReviewedMcpToolAllowed } from '@core/application/mcp/mcp-tool-authorization.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import { syncRuntimeSettingsFromProjection } from '@core/config/settings/restart-sync.js';
import {
  createDefaultRuntimeSettings,
  loadRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import { ensureAgentToolCatalogItem } from '@core/domain/tools/agent-tool-catalog-references.js';
import type { McpServerId } from '@core/domain/mcp/mcp-servers.js';
import type { PostgresIntegrationRuntime } from '../harness/postgres-integration-runtime.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

describe.runIf(hasPostgresIntegrationDatabase)(
  'MCP server Postgres integration',
  () => {
    let runtime: PostgresIntegrationRuntime;

    beforeEach(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'mcp',
      });
      const now = new Date().toISOString();
      await runtime.repositories.apps.saveApp({
        id: 'app-one' as never,
        slug: 'app-one',
        name: 'App One',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      await runtime.repositories.agents.saveAgent({
        id: 'agent:one' as never,
        appId: 'app-one' as never,
        name: 'Agent One',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
    }, 30_000);

    afterEach(async () => {
      if (runtime) await runtime.cleanup();
    });

    it('persists connected definitions, bindings, materialization, and audit events in isolated schema', async () => {
      const service = new McpServerService(
        runtime.repositories.mcpServers,
        runtime.repositories.agents,
      );

      const created = await service.connectServer({
        appId: 'app-one' as never,
        name: 'linear',
        transportConfig: {
          transport: 'stdio_template',
          templateId: 'npx-package',
          args: ['@modelcontextprotocol/server-linear'],
        },
        sandboxProfileId: 'sandbox:mcp-linear',
        allowedToolPatterns: ['search_issues'],
        autoApproveToolPatterns: ['search_issues'],
        credentialRefs: [
          { name: 'LINEAR_TOKEN_REF', target: 'env', key: 'LINEAR_TOKEN' },
        ],
        createdBy: 'admin-user',
      });
      await service.bindToAgent({
        appId: 'app-one' as never,
        agentId: 'agent:one' as never,
        serverId: created.id,
      });

      const materialized = await service.materializeForAgent({
        appId: 'app-one' as never,
        agentId: 'agent:one' as never,
        credentialEnv: { LINEAR_TOKEN_REF: 'broker-safe-linear-token' },
      });
      expect(materialized).toHaveLength(1);
      expect(materialized[0]).toMatchObject({
        name: 'linear',
        serverId: created.id,
        bindingId: expect.stringContaining(
          `agent-mcp-binding:agent:one:${created.id}`,
        ),
        sourceRevision: expect.stringContaining(created.id),
        config: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-linear'],
          env: { LINEAR_TOKEN: 'broker-safe-linear-token' },
        },
        allowedToolNames: ['mcp__linear__search_issues'],
        allowedToolPatterns: ['search_issues'],
        autoApproveToolNames: ['mcp__linear__search_issues'],
        autoApproveToolPatterns: ['search_issues'],
        networkHosts: [],
        required: false,
      });

      const second = await service.connectServer({
        appId: 'app-one' as never,
        name: 'github',
        transportConfig: {
          transport: 'stdio_template',
          templateId: 'npx-package',
          args: ['@modelcontextprotocol/server-github'],
        },
        sandboxProfileId: 'sandbox:mcp-github',
        allowedToolPatterns: ['search_repositories'],
      });
      await service.bindToAgent({
        appId: 'app-one' as never,
        agentId: 'agent:one' as never,
        serverId: second.id,
      });
      const appTwoNow = new Date().toISOString();
      await runtime.repositories.apps.saveApp({
        id: 'app-two' as never,
        slug: 'app-two',
        name: 'App Two',
        status: 'active',
        createdAt: appTwoNow,
        updatedAt: appTwoNow,
      });
      const otherAppServer = await service.connectServer({
        appId: 'app-two' as never,
        name: 'other_app_server',
        transportConfig: {
          transport: 'stdio_template',
          templateId: 'npx-package',
          args: ['@modelcontextprotocol/server-other'],
        },
        sandboxProfileId: 'sandbox:mcp-other',
      });
      await runtime.repositories.mcpServers.saveAgentBinding({
        id: `agent-mcp-binding:agent:one:${otherAppServer.id}` as never,
        appId: 'app-one' as never,
        agentId: 'agent:one' as never,
        serverId: otherAppServer.id,
        status: 'active',
        required: false,
        permissionPolicyIds: [],
        allowedToolPatterns: [],
        createdAt: appTwoNow as never,
        updatedAt: appTwoNow as never,
      });

      await expect(
        runtime.repositories.mcpServers.listMaterializedServersForAgent({
          appId: 'app-one' as never,
          agentId: 'agent:one' as never,
        }),
      ).resolves.toHaveLength(2);
      await expect(
        runtime.repositories.mcpServers.listMaterializedServersForAgent({
          appId: 'app-one' as never,
          agentId: 'agent:one' as never,
          serverIds: [created.id],
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          definition: expect.objectContaining({ id: created.id }),
        }),
      ]);
      await expect(
        runtime.repositories.mcpServers.listMaterializedServersForAgent({
          appId: 'app-one' as never,
          agentId: 'agent:one' as never,
          serverIds: [otherAppServer.id],
        }),
      ).resolves.toEqual([]);
      await expect(
        service.materializeForAgent({
          appId: 'app-one' as never,
          agentId: 'agent:one' as never,
          serverIds: [created.id],
          credentialEnv: { LINEAR_TOKEN_REF: 'broker-safe-linear-token' },
        }),
      ).resolves.toHaveLength(1);
      await expect(
        service.materializeForAgent({
          appId: 'app-one' as never,
          agentId: 'agent:one' as never,
          serverIds: [],
          credentialEnv: { LINEAR_TOKEN_REF: 'broker-safe-linear-token' },
        }),
      ).resolves.toEqual([]);
      await expect(
        runtime.repositories.mcpServers.listAuditEvents({
          appId: 'app-one' as never,
          serverId: created.id,
        }),
      ).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ eventType: 'connect' }),
          expect.objectContaining({ eventType: 'bind' }),
          expect.objectContaining({ eventType: 'materialize' }),
        ]),
      );
    });

    it('applies paginated MCP listings and conditional lifecycle transitions', async () => {
      const service = new McpServerService(
        runtime.repositories.mcpServers,
        runtime.repositories.agents,
      );
      const first = await service.connectServer({
        appId: 'app-one' as never,
        name: 'first_page',
        transportConfig: {
          transport: 'http',
          url: 'https://93.184.216.34/first',
        },
      });
      await service.connectServer({
        appId: 'app-one' as never,
        name: 'second_page',
        transportConfig: {
          transport: 'http',
          url: 'https://93.184.216.34/second',
        },
      });

      const firstPage = await service.listServers({
        appId: 'app-one' as never,
        statuses: ['active'],
        limit: 1,
      });
      expect(firstPage).toHaveLength(1);
      await service.disableServer({
        appId: 'app-one' as never,
        serverId: first.id,
        reason: 'not needed',
      });
      await expect(
        service.bindToAgent({
          appId: 'app-one' as never,
          agentId: 'agent:one' as never,
          serverId: first.id,
        }),
      ).rejects.toThrow(/must be active/);
    });

    it('applies the newest-500 binding boundary before active filtering', async () => {
      const bindingCount = 501;
      const createdAt = (index: number) =>
        new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
      const servers = Array.from({ length: bindingCount }, (_, index) => ({
        id: `mcp:boundary:${index}`,
        appId: 'app-one',
        name: `boundary_${String(index).padStart(3, '0')}`,
        status: 'active',
        createdAt: createdAt(index),
        updatedAt: createdAt(index),
      }));
      await runtime.service.db
        .insert(pgSchema.mcpServersPostgres)
        .values(servers);
      await runtime.service.db
        .insert(pgSchema.agentMcpServerBindingsPostgres)
        .values(
          servers.map((server, index) => ({
            id: `agent-mcp-binding:agent:one:${server.id}`,
            appId: 'app-one',
            agentId: 'agent:one',
            serverId: server.id,
            status: index === bindingCount - 1 ? 'disabled' : 'active',
            createdAt: createdAt(index),
            updatedAt: createdAt(index),
          })),
        );

      const snapshot =
        await runtime.repositories.mcpServers.listAgentMcpAccessSnapshot({
          appId: 'app-one' as never,
          agentId: 'agent:one' as never,
        });

      expect(snapshot.activeBindings).toHaveLength(499);
      expect(snapshot.materializedServers).toHaveLength(499);
      expect(
        snapshot.activeBindings.map((row) => String(row.binding.serverId)),
      ).toEqual(
        Array.from(
          { length: 499 },
          (_, index) => `mcp:boundary:${499 - index}`,
        ),
      );
      expect(
        snapshot.materializedServers.map((row) => row.definition.name),
      ).toEqual(
        Array.from(
          { length: 499 },
          (_, index) => `boundary_${String(index + 1).padStart(3, '0')}`,
        ),
      );
      expect(
        snapshot.activeBindings.map((row) => String(row.binding.serverId)),
      ).not.toContain('mcp:boundary:0');
      expect(
        snapshot.activeBindings.map((row) => String(row.binding.serverId)),
      ).not.toContain('mcp:boundary:500');
    }, 30_000);
  },
);

describe.runIf(hasPostgresIntegrationDatabase)('Deleting a tool server', () => {
  const appId = 'default' as AppId;
  const first = 'agent:main_agent' as AgentId;
  const second = 'agent:second_agent' as AgentId;
  let runtime: PostgresIntegrationRuntime | undefined;

  afterEach(async () => {
    await runtime?.cleanup();
    runtime = undefined;
  });

  async function setup() {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'mcp_delete',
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
    const connect = (allowedToolPatterns: string[]) =>
      service.connectServer({
        appId,
        name: 'records',
        sandboxProfileId: 'sandbox:records',
        transportConfig: {
          transport: 'stdio_template',
          templateId: 'npx-package',
          args: ['records-server'],
        },
        allowedToolPatterns,
      });
    const attach = async (agentId: AgentId, serverId: McpServerId) => {
      await service.bindToAgent({ appId, agentId, serverId });
      await grantConsoleMcpAttachments(runtime!.service.db, {
        appId,
        agentId,
        serverIds: [serverId],
      });
    };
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
    const activeToolIds = async (agentId: AgentId) =>
      (await repositories.tools.listAgentToolBindings({ appId, agentId }))
        .filter((binding) => binding.status === 'active')
        .map((binding) => String(binding.toolId));
    return {
      repositories,
      service,
      connect,
      attach,
      seedApprovedRequest,
      activeToolIds,
    };
  }

  it('deleting a server takes its tools away from every attached employee and frees the name', async () => {
    const t = await setup();
    const old = await t.connect(['get_record']);
    await t.attach(first, old.id);
    await t.attach(second, old.id);
    const approved = await t.seedApprovedRequest(first);
    const capabilityToolId = `tool:capability:${capabilityIdForServer(old)}`;
    expect(await t.activeToolIds(first)).toEqual(
      expect.arrayContaining([capabilityToolId, String(approved.id)]),
    );

    const result = await t.service.deleteServer({
      appId,
      serverId: old.id,
      deletedBy: 'admin-user',
    });

    expect(result.agentIds).toEqual([first, second]);
    expect(await t.repositories.mcpServers.getServer(old.id)).toBeNull();
    for (const agentId of [first, second]) {
      const active = await t.activeToolIds(agentId);
      expect(active).not.toContain(capabilityToolId);
      expect(active).not.toContain(String(approved.id));
    }
    expect(
      (await t.repositories.tools.getTool(capabilityToolId as never))?.status,
    ).toBe('disabled');
    expect((await t.repositories.tools.getTool(approved.id))?.status).toBe(
      'disabled',
    );
    const audit = await t.repositories.mcpServers.listAuditEvents({ appId });
    expect(audit.map((event) => event.eventType)).toEqual(
      expect.arrayContaining(['connect', 'bind', 'delete']),
    );
    expect(
      audit.find((event) => event.eventType === 'delete')?.metadata,
    ).toMatchObject({ serverId: old.id, name: 'records' });

    // The name is free again, and the new server inherits nothing.
    const fresh = await t.connect(['list_records']);
    expect(fresh.id).not.toBe(old.id);
    await t.attach(first, fresh.id);
    const policy = await resolveAgentToolRuntimePolicy({
      repository: t.repositories.tools,
      appId,
      agentId: first,
      errorSubject: 'Allowed tools',
    });
    expect(policy.rules).toContain('mcp__records__list_records');
    expect(policy.rules).not.toContain('mcp__records__get_record');
    expect(JSON.stringify(policy.runtimeAccess)).not.toContain(
      String(approved.id),
    );
    const reviewed = (
      await materializeReviewedMcpCapabilities({
        appId,
        agentId: first,
        mcpServers: t.repositories.mcpServers,
        tools: t.repositories.tools,
      })
    ).find((item) => item.name === 'records');
    expect(
      reviewed ? isReviewedMcpToolAllowed(reviewed, 'get_record') : false,
    ).toBe(false);
  }, 30_000);

  it('a delete and an allowed-tools save of the same server both finish without a deadlock', async () => {
    const t = await setup();
    for (let round = 0; round < 5; round += 1) {
      const server = await t.connect(['get_record']);
      await t.attach(first, server.id);
      await t.attach(second, server.id);
      const results = await Promise.allSettled([
        t.repositories.mcpServers.updateAllowedTools({
          appId,
          serverId: server.id,
          allowedToolPatterns: [],
          autoApproveToolPatterns: [],
          updatedAt: new Date().toISOString(),
        }),
        t.repositories.mcpServers.deleteServer(server),
      ]);
      expect(results.map((result) => result.status)).toEqual([
        'fulfilled',
        'fulfilled',
      ]);
      expect(await t.repositories.mcpServers.getServer(server.id)).toBeNull();
    }
  }, 60_000);

  it('deleting a server with an approved request capability keeps settings sync working', async () => {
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
    const server = await t.connect(['get_record']);
    await t.attach(first, server.id);
    const approved = await t.seedApprovedRequest(first);
    await sync();
    const requestCapabilityId = approved.name.replace(/^capability:/, '');
    const serverCapabilityId = capabilityIdForServer(server);
    expect(
      loadRuntimeSettings(home).agents.main_agent?.capabilities.map(
        (capability) => capability.id,
      ),
    ).toEqual(
      expect.arrayContaining([serverCapabilityId, requestCapabilityId]),
    );

    await t.service.deleteServer({ appId, serverId: server.id });
    await sync();

    const exported = loadRuntimeSettings(home);
    const ids = exported.agents.main_agent?.capabilities.map(
      (capability) => capability.id,
    );
    expect(ids).not.toContain(serverCapabilityId);
    expect(ids).not.toContain(requestCapabilityId);
    expect(JSON.stringify(exported)).not.toContain(server.id);

    // A hand-edited file that still names the old request is only a warning.
    exported.agents.main_agent!.capabilities.push({
      id: requestCapabilityId,
      version: '1',
    });
    const desired = new SettingsDesiredStateService({
      ops: rt.ops as never,
      repositories: rt.repositories as never,
      appId,
    });
    const reconciled = await desired.reconcile(exported);
    expect(reconciled.invalidReferences).toEqual([]);
  }, 60_000);
});

describe.skipIf(hasPostgresIntegrationDatabase)(
  'MCP server Postgres integration',
  () => {
    it('skips when GANTRY_TEST_DATABASE_URL is absent', () => {
      expect(process.env.GANTRY_TEST_DATABASE_URL).toBeUndefined();
    });
  },
);
