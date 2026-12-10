import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '@core/channels/register-builtins.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
} from '@core/config/settings/runtime-settings.js';
import { SkillService } from '@core/application/skills/skill-service.js';
import { handleBrowserAgentRoutes } from '@core/control/server/routes/browser-agents.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import { RUNTIME_EVENT_TYPES } from '@core/domain/events/runtime-event-types.js';
import { systemPrincipal } from '@core/domain/identity/principal-ref.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Test audit: real HTTP and Postgres own relationships, audit boundaries and read
// authorization. Missing joins, global lists, reversed cursor reads and missing
// guards are credible regressions. Closest: conversation-member-picker Postgres
// HTTP coverage and runtime-event-outbox storage coverage; neither proves these
// employee reads. New file, no new production seam and no third-party fake.
const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const appId = 'default' as AppId;
const agentId = 'agent:map-reader' as AgentId;
const emptyId = 'agent:empty-reader' as AgentId;
const auditId = 'agent:audit-reader' as AgentId;
const now = new Date().toISOString();

maybeDescribe('Console employee map and audit reads (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  let server: Server;
  let baseUrl: string;
  const path = (id: string, suffix: string) =>
    `/ui/api/agents/${encodeURIComponent(id)}/${suffix}`;
  const read = (
    suffix: string,
    id = agentId,
    headers: Record<string, string> = {},
  ) =>
    fetch(`${baseUrl}${path(id, suffix)}`, {
      headers: { cookie: 'gantry_session=console-reader', ...headers },
    });

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'console_reads',
    });
    const settings = createDefaultRuntimeSettings();
    ensureConfiguredAgent(settings, {
      agentId: 'map-reader',
      agentFolder: 'map-reader',
      agentName: 'Map Reader',
    });
    ensureConfiguredAgent(settings, {
      agentId: 'empty-reader',
      agentFolder: 'empty-reader',
      agentName: 'Empty Reader',
    });
    ensureConfiguredAgent(settings, {
      agentId: 'audit-reader',
      agentFolder: 'audit-reader',
      agentName: 'Audit Reader',
    });
    await new SettingsDesiredStateService({
      ops: runtime.ops,
      repositories: runtime.repositories,
      clock: { now: () => now },
    }).reconcile(settings);
    _setRuntimeStorageForTest(runtime.storageRuntime);
    const authentication = new PostgresAuthenticationRepository(
      runtime.service.db,
    );
    const userId = await authentication.ensureLocalAdministrator(appId, now);
    const expires = new Date(Date.now() + 120_000).toISOString();
    await authentication.createBrowserSession({
      appId,
      userId,
      sessionHash: hashAuthToken('console-reader'),
      csrfHash: hashAuthToken('csrf'),
      idleExpiresAt: expires,
      absoluteExpiresAt: expires,
      now,
    });
    server = createServer((req, res) => {
      const url = new URL(req.url!, settings.authentication.canonicalOrigin);
      void handleBrowserAgentRoutes(
        req,
        res,
        {} as ControlRouteContext,
        url.pathname,
        url,
        settings,
      ).catch((error: unknown) => {
        res.statusCode = 500;
        res.end(String(error));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing HTTP address');
    baseUrl = `http://127.0.0.1:${address.port}`;
    settings.authentication.canonicalOrigin = baseUrl;
  }, 60_000);

  afterAll(async () => {
    if (server)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    await runtime?.cleanup();
  });

  it('Done when 3: reads installed conversations, jobs, model, sources and named approvers, with an empty employee', async () => {
    const repositories = runtime.repositories;
    const providerAccountId = 'map-slack' as never;
    const conversationId = 'conversation:map-slack:C/MAP' as never;
    await repositories.providerAccounts.saveProviderAccount({
      id: providerAccountId,
      appId,
      agentId,
      providerId: 'slack' as never,
      label: 'Work Slack',
      status: 'active',
      config: {},
      runtimeSecretRefs: {},
      createdAt: now,
      updatedAt: now,
    });
    await repositories.conversations.saveConversation({
      id: conversationId,
      appId,
      providerAccountId,
      externalRef: { kind: 'conversation', value: 'C/MAP' },
      kind: 'channel',
      title: 'Design room',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
    await repositories.providerAccounts.saveConversationInstall({
      id: 'install:map' as never,
      appId,
      agentId,
      providerAccountId,
      conversationId,
      displayName: 'Installed room',
      status: 'active',
      senderPolicy: 'provider_native',
      controlPolicy: 'conversation_approvers',
      memoryScope: 'conversation',
      memorySubject: { kind: 'conversation', appId, conversationId },
      permissionPolicyIds: [],
      createdAt: now,
      updatedAt: now,
    });
    const identity = new PostgresPersonIdentityRepository(runtime.service.db);
    await identity.resolveIdentity({
      appId,
      provider: 'slack',
      providerAccountId,
      externalUserId: 'U_APPROVER',
      displayName: 'Priya Reviewer',
      evidenceType: 'provider_user',
      createIfMissing: true,
    });
    await repositories.conversations.replaceConversationApprovers({
      appId,
      conversationId,
      externalUserIds: ['U_APPROVER'],
      updatedAt: now,
    });
    const skill = await new SkillService(
      repositories.skills,
      runtime.storageRuntime.skillArtifacts,
    ).installSkill({
      appId,
      assets: [
        {
          path: 'SKILL.md',
          content: Buffer.from('---\nname: Map Skill\n---\n# Summarize work'),
        },
      ],
      now,
    });
    await repositories.skills.saveAgentSkillBinding({
      id: 'binding:map-skill' as never,
      appId,
      agentId,
      skillId: skill.id,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
    await repositories.mcpServers.saveServer({
      id: 'mcp:map' as never,
      appId,
      name: 'map-server',
      displayName: 'Work server',
      status: 'active',
      createdSource: 'admin',
      riskClass: 'low',
      transport: 'http',
      config: { transport: 'http', url: 'https://example.com/mcp' },
      allowedToolPatterns: [],
      autoApproveToolPatterns: [],
      credentialRefs: [],
      networkHosts: [],
      createdAt: now,
      updatedAt: now,
    });
    await repositories.mcpServers.saveAgentBinding({
      id: 'binding:map-mcp' as never,
      appId,
      agentId,
      serverId: 'mcp:map' as never,
      status: 'active',
      required: false,
      permissionPolicyIds: [],
      allowedToolPatterns: [],
      createdAt: now,
      updatedAt: now,
    });
    // The job's session supplies app ownership to the real job read.
    const session = await runtime.control.ensureAppSession({
      appId,
      conversationId: 'map-job',
      chatJid: 'map-job',
      workspaceFolder: 'map-reader',
    });
    await runtime.ops.upsertJob({
      id: 'job:map',
      name: 'Daily summary',
      prompt: 'Summarize',
      schedule_type: 'cron',
      schedule_value: '0 9 * * *',
      workspace_key: 'map-reader',
      session_id: session.sessionId,
      execution_context: {
        conversationJid: 'map-job',
        threadId: null,
        workspaceKey: 'map-reader',
        sessionId: session.sessionId,
      },
      status: 'active',
      next_run: '2026-12-11T09:00:00.000Z',
    });
    const agent = await repositories.agents.getAgent(agentId);
    const config = agent?.currentConfigVersionId
      ? await repositories.agentConfigs.getConfigVersion(
          agent.currentConfigVersionId,
        )
      : null;
    if (!agent || !config)
      throw new Error('Job session did not create its agent configuration');
    const modelConfig = {
      ...config,
      id: 'config:map-reader:2' as typeof config.id,
      version: 2,
      modelAliasSnapshot: 'sonnet',
    };
    await repositories.agentConfigs.saveConfigVersion(modelConfig);
    await repositories.agents.saveAgent({
      ...agent,
      currentConfigVersionId: modelConfig.id,
    });
    const response = await read('workflow-map');
    expect(response.status).toBe(200);
    const map = (await response.json()) as { relationships: unknown[] };
    expect(map.relationships).toEqual([
      expect.objectContaining({
        id: 'install:map',
        kind: 'conversation',
        title: 'Design room',
        providerLabel: 'Work Slack · slack',
        status: 'active',
      }),
      expect.objectContaining({
        id: 'job:map',
        kind: 'job',
        name: 'Daily summary',
        schedule: 'cron · 0 9 * * *',
        nextRun: '2026-12-11T09:00:00.000Z',
      }),
      expect.objectContaining({ kind: 'model', alias: 'sonnet' }),
      expect.objectContaining({
        id: skill.id,
        kind: 'skill',
        name: 'Map Skill',
        sourceStatus: 'installed',
      }),
      expect.objectContaining({
        id: 'mcp:map',
        kind: 'mcp_server',
        name: 'Work server',
        sourceStatus: 'active',
      }),
      expect.objectContaining({
        kind: 'approver',
        displayName: 'Priya Reviewer',
        conversation: 'Design room',
        conversationId,
      }),
    ]);
    const empty = await read('workflow-map', emptyId);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ relationships: [] });

    // Extend the relationship owner test: clearing the last approver must not
    // invent a person. Mapping the durable clear marker regresses this state;
    // an employee with no installed conversations cannot exercise it. The real
    // repository write and HTTP read need no additional production seam.
    await repositories.conversations.replaceConversationApprovers({
      appId,
      conversationId,
      externalUserIds: [],
      updatedAt: now,
    });
    const cleared = await read('workflow-map');
    expect(cleared.status).toBe(200);
    const clearedMap = (await cleared.json()) as { relationships: unknown[] };
    expect(clearedMap.relationships).toContainEqual(
      expect.objectContaining({ kind: 'conversation', id: 'install:map' }),
    );
    expect(clearedMap.relationships).not.toContainEqual(
      expect.objectContaining({ kind: 'approver' }),
    );
  });

  it('Done when 4: pages audit by newest time at 50 and preserves successive ascending cursor batches', async () => {
    const events = [];
    const agentId = auditId;
    // Equal timestamps and a late insert with an older time distinguish time
    // ordering from id ordering, and exercise the tie breaker across a page.
    for (let index = 0; index < 103; index++) {
      events.push(
        await runtime.repositories.runtimeEvents.appendRuntimeEvent({
          appId,
          agentId,
          eventType: RUNTIME_EVENT_TYPES.JOB_STARTED,
          actor: systemPrincipal('console-test'),
          payload: { private: 'not for audit' },
          createdAt:
            index === 102
              ? '2026-01-01T00:00:00.000Z'
              : '2026-12-10T10:00:00.000Z',
        }),
      );
    }
    const expected = events.slice(0, 102).reverse().concat(events[102]!);
    for (let page = 1; page <= 4; page++) {
      const response = await read(`audit?page=${page}`, auditId);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        events: Array<{ eventId: number }>;
      };
      expect(body).toMatchObject({ page, pageSize: 50, hasNext: page < 3 });
      expect(
        body.events.map((event: { eventId: number }) => event.eventId),
      ).toEqual(
        expected
          .slice((page - 1) * 50, page * 50)
          .map((event) => event.eventId),
      );
      expect(JSON.stringify(body)).not.toContain('not for audit');
    }
    const defaultPage = await read('audit', auditId, { origin: baseUrl });
    expect(defaultPage.status).toBe(200);
    expect(await defaultPage.json()).toMatchObject({
      page: 1,
      pageSize: 50,
      hasNext: true,
    });
    for (const page of [
      '0',
      '-1',
      '1.5',
      'NaN',
      '9007199254740991',
      '1&page=2',
    ]) {
      const response = await read(`audit?page=${page}`, auditId);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: {
          code: 'INVALID_REQUEST',
          message: 'Audit page must be a positive whole number.',
        },
      });
    }
    const first = await runtime.repositories.runtimeEvents.listRuntimeEvents({
      appId,
      agentId,
      limit: 50,
    });
    const second = await runtime.repositories.runtimeEvents.listRuntimeEvents({
      appId,
      agentId,
      afterEventId: first.at(-1)!.eventId,
      limit: 50,
    });
    expect(first.map((event) => event.eventId)).toEqual(
      events.slice(0, 50).map((event) => event.eventId),
    );
    expect(second.map((event) => event.eventId)).toEqual(
      events.slice(50, 100).map((event) => event.eventId),
    );
  });

  it('Done when 3 and 4: refuses cross-site, non-admin and other-app employee reads', async () => {
    for (const suffix of ['workflow-map', 'audit']) {
      const crossSite = await read(suffix, agentId, {
        'sec-fetch-site': 'cross-site',
      });
      expect(crossSite.status).toBe(403);
      expect(await crossSite.json()).toMatchObject({
        error: {
          code: 'FORBIDDEN',
          message: 'Same-origin access is required.',
        },
      });
      expect(
        (await read(suffix, agentId, { origin: 'https://other.example' }))
          .status,
      ).toBe(403);
      expect((await read(suffix, agentId, { cookie: '' })).status).toBe(401);
    }
    const authentication = new PostgresAuthenticationRepository(
      runtime.service.db,
    );
    const otherApp = 'app:console-other' as AppId;
    await runtime.repositories.apps.saveApp({
      id: otherApp,
      slug: 'console-other',
      name: 'Other',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
    const otherUser = await authentication.ensureLocalAdministrator(
      otherApp,
      now,
    );
    const expires = new Date(Date.now() + 120_000).toISOString();
    await authentication.createBrowserSession({
      appId: otherApp,
      userId: otherUser,
      sessionHash: hashAuthToken('other-console-reader'),
      csrfHash: hashAuthToken('csrf'),
      idleExpiresAt: expires,
      absoluteExpiresAt: expires,
      now,
    });
    for (const suffix of ['workflow-map', 'audit'])
      expect(
        (
          await read(suffix, agentId, {
            cookie: 'gantry_session=other-console-reader',
          })
        ).status,
      ).toBe(404);
    // Change the existing authenticated grant: the same valid cookie must now fail.
    await runtime.service.pool.query(
      "UPDATE console_access_grants SET role = 'viewer' WHERE app_id = $1",
      [appId],
    );
    for (const suffix of ['workflow-map', 'audit'])
      expect((await read(suffix)).status).toBe(403);
  });
});
