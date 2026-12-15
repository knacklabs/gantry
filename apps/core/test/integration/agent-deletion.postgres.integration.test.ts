import { afterEach, describe, expect, it } from 'vitest';
import { eq, isNull, sql } from 'drizzle-orm';

import * as s from '@core/adapters/storage/postgres/schema/schema.js';
import { PostgresAgentDeletionRepository } from '@core/adapters/storage/postgres/repositories/agent-deletion-repository.postgres.js';
import { PostgresEmployeeArchiveRepository } from '@core/adapters/storage/postgres/repositories/employee-archive-repository.postgres.js';
import { PostgresSettingsRevisionRepository } from '@core/adapters/storage/postgres/repositories/settings-revision-repository.postgres.js';
import { PostgresRuntimeEventRepository } from '@core/adapters/storage/postgres/repositories/runtime-event-repository.postgres.js';
import {
  deleteAgent,
  type DeleteAgentInput,
} from '@core/application/agents/delete-agent.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
} from '@core/config/settings/runtime-settings.js';
import { removeAgentFromRuntimeSettings } from '@core/config/settings/agent-settings-removal.js';
import {
  settingsFromRevisionDocument,
  settingsToRevisionDocument,
} from '@core/config/settings/settings-revision-document.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import { AppMemoryService } from '@core/memory/app-memory-service.js';
import { resolveConversationBrowserProfile } from '@core/shared/browser-profile-scope.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Test audit: these new transaction-boundary cases own deletion, durable settings
// removal and atomic refusals. Closest: employee-archive's isolation test proves
// archive reads, not the deletion writer, cleanup refs or settings/reload contract.
// Credible regressions are a missed FK/leak, a resurrected settings entry, or a
// refusal after a write. Real reconcile and Postgres expose each; no new seam.
// The suite requires disposable Postgres to exercise FK and rollback behavior.
const suite = hasPostgresIntegrationDatabase ? describe : describe.skip;
const now = '2026-12-15T00:00:00.000Z';
const appId = 'default';
const actor = { kind: 'system', source: 'console-owner' } as const;

suite('employee data deletion', () => {
  let runtime: PostgresIntegrationRuntime | undefined;
  afterEach(async () => {
    await runtime?.cleanup();
    runtime = undefined;
  });

  async function seed() {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'agent_deletion',
    });
    const db = runtime.service.db;
    const settings = createDefaultRuntimeSettings();
    for (const folder of ['sales', 'sales-support'])
      ensureConfiguredAgent(settings, { agentId: folder, agentName: folder });
    settings.agents['sales-support'].delegates = ['sales'];
    settings.providers.slack.enabled = true;
    for (const folder of ['sales', 'sales-support'])
      settings.providerAccounts[folder] = {
        agentId: folder,
        provider: 'slack',
        label: folder,
        runtimeSecretRefs: {
          bot_token: 'gantry-secret:SHARED',
          own: `gantry-secret:${folder === 'sales' ? 'OWNED' : 'OTHER'}`,
        },
      };
    // A settings-only account's secret must be forgotten too. It has not reached
    // the provider projection yet, so DB-only reference collection misses it.
    const desired = new SettingsDesiredStateService({
      ops: runtime.ops,
      repositories: runtime.repositories,
      clock: { now: () => now },
    });
    await desired.reconcile(settings);
    settings.providerAccounts['settings-only'] = {
      agentId: 'sales',
      provider: 'slack',
      label: 'Not projected',
      runtimeSecretRefs: {
        bot_token: 'gantry-secret:SETTINGS_ONLY',
        mcp: 'gantry-secret:MCP_SHARED',
        settingsShared: 'gantry-secret:SETTINGS_SHARED',
      },
    };
    settings.providerAccounts['other-settings-only'] = {
      agentId: 'sales-support',
      provider: 'slack',
      label: 'Not projected either',
      runtimeSecretRefs: { bot_token: 'gantry-secret:SETTINGS_SHARED' },
    };
    const agentId = 'agent:sales' as DeleteAgentInput['agentId'];
    const otherId = 'agent:sales-support';
    await db.insert(s.conversationsPostgres).values({
      id: 'room',
      appId,
      providerAccountId: 'sales-support',
      kind: 'channel',
      title: 'Shared room',
    });
    const install = {
      status: 'active' as const,
      addedAt: now,
      memoryScope: 'conversation' as const,
    };
    settings.conversations.room = {
      providerAccount: 'sales-support',
      externalId: 'room',
      kind: 'channel',
      displayName: 'Shared room',
      senderPolicy: { allow: '*', mode: 'trigger' },
      controlApprovers: [],
      installedAgents: {
        sales: { ...install, agentId: 'sales', providerAccountId: 'sales' },
        support: {
          ...install,
          agentId: 'sales-support',
          providerAccountId: 'sales-support',
        },
      },
    };
    settings.bindings['sales-binding'] = {
      agent: 'sales',
      conversation: 'room',
      trigger: '@sales',
      addedAt: now,
      requiresTrigger: true,
      memoryScope: 'conversation',
    };
    settings.conversationInstalls.detached = {
      ...install,
      agentId: 'sales',
      providerAccountId: 'sales',
      conversationId: 'room',
    };
    // Every install for the employee must disappear, including a second entry.
    settings.conversations.room.installedAgents['second-sales'] = {
      ...install,
      agentId: 'sales',
      providerAccountId: 'sales',
    };
    await db.insert(s.conversationInstallsPostgres).values([
      {
        id: 'install-sales',
        appId,
        agentId,
        conversationId: 'room',
        providerAccountId: 'sales',
        displayName: 'Sales',
        memorySubjectJson: JSON.stringify({ type: 'conversation', id: 'room' }),
      },
      {
        id: 'install-support',
        appId,
        agentId: otherId,
        conversationId: 'room',
        providerAccountId: 'sales-support',
        displayName: 'Support',
        memorySubjectJson: JSON.stringify({ type: 'conversation', id: 'room' }),
      },
    ]);
    await db.insert(s.llmProfilesPostgres).values({
      id: 'test-model',
      appId,
      purpose: 'agent',
      modelAlias: 'test-model',
    });
    await db.insert(s.agentConfigVersionsPostgres).values(
      [agentId, otherId].map((owner) => ({
        id: `config-${owner}`,
        appId,
        agentId: owner,
        version: 1,
        promptProfileRef: 'default',
        llmProfileId: 'test-model',
      })),
    );
    const [config] = await db
      .select()
      .from(s.agentConfigVersionsPostgres)
      .where(eq(s.agentConfigVersionsPostgres.agentId, agentId));
    const [otherConfig] = await db
      .select()
      .from(s.agentConfigVersionsPostgres)
      .where(eq(s.agentConfigVersionsPostgres.agentId, otherId));
    await db
      .insert(s.agentSessionsPostgres)
      .values({ id: 'session', appId, agentId, conversationId: 'room' });
    await db.insert(s.agentSessionSummariesPostgres).values({
      id: 'summary',
      appId,
      agentSessionId: 'session',
      summary: 'Runtime state',
    });
    await db.insert(s.agentSessionDigestsPostgres).values({
      id: 'digest',
      appId,
      agentSessionId: 'session',
      trigger: 'turn',
      digest: 'Runtime digest',
    });
    await db.insert(s.messagesPostgres).values([
      {
        id: 'message',
        appId,
        providerId: 'slack',
        providerAccountId: 'sales',
        conversationId: 'room',
        direction: 'inbound',
        senderDisplayName: 'Alice',
        trust: 'untrusted',
        createdAt: now,
      },
      {
        id: 'other-message',
        appId,
        providerId: 'slack',
        providerAccountId: 'sales-support',
        conversationId: 'room',
        direction: 'outbound',
        trust: 'trusted',
        createdAt: now,
      },
    ]);
    await db.insert(s.messagePartsPostgres).values({
      messageId: 'message',
      ordinal: 0,
      kind: 'text',
      payloadJson: { text: 'Sales message' },
    });
    await db.insert(s.messageAttachmentsPostgres).values({
      id: 'attachment',
      messageId: 'message',
      kind: 'file',
      fileName: 'report.txt',
      contentType: 'text/plain',
      storageRef: 'attachments/exact-report.txt',
      trust: 'untrusted',
    });
    for (const [id, owner, version, messageId] of [
      ['run', agentId, config, 'message'],
      ['other-run', otherId, otherConfig, 'message'],
    ] as const)
      await db.insert(s.agentRunsPostgres).values({
        id,
        appId,
        agentId: owner,
        configVersionId: version.id,
        llmProfileId: version.llmProfileId,
        messageId,
        executionProviderId: 'anthropic:claude',
        cause: 'message',
        status: 'completed',
        createdAt: now,
      });
    const job = {
      appId,
      createdByActorId: 'owner',
      createdBySource: 'console',
      name: 'Schedule',
      prompt: 'Report',
      scheduleJson: {},
      leaseRunId: 'run',
      createdAt: now,
      updatedAt: now,
    };
    await db.insert(s.canonicalJobsPostgres).values([
      { ...job, id: 'job', agentId },
      { ...job, id: 'other-job', agentId: otherId },
    ]);
    await db.insert(s.canonicalJobTriggersPostgres).values([
      {
        id: 'trigger',
        appId,
        jobId: 'job',
        runId: 'run',
        requestedBy: 'owner',
        requestedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'other-trigger',
        appId,
        jobId: 'other-job',
        runId: 'run',
        requestedBy: 'owner',
        requestedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await db.insert(s.agentAsyncTasksPostgres).values(
      ['sales', 'sales-support'].map((folder) => ({
        id: `task-${folder}`,
        appId,
        agentId: `agent:${folder}`,
        parentRunId: 'run',
        parentJobId: 'job',
        kind: 'command',
        status: 'completed',
        admissionClass: 'background',
        authoritySnapshotJson: {},
        privateCorrelationJson: {},
        leaseToken: 'token',
        createdAt: now,
        updatedAt: now,
      })),
    );
    await new PostgresRuntimeEventRepository(db).appendRuntimeEvent({
      appId: appId as never,
      agentId,
      runId: 'run' as never,
      eventType: 'run.completed',
      actor,
      payload: { summary: 'Keep history' },
      createdAt: now as never,
    });
    await db.insert(s.permissionDecisionsPostgres).values({
      id: 'decision',
      appId,
      runId: 'run',
      effect: 'allow',
      reason: 'Approved',
    });
    await db.insert(s.permissionPromptsPostgres).values(
      ['open', 'settled'].map((state) => ({
        id: `prompt-${state}`,
        appId,
        sourceAgentFolder: 'sales',
        interactionId: `interaction-${state}`,
        matchKind: 'individual',
        memberCount: 1,
        renderedDecisionOptionsJson: [],
        renderedRequestJson: {},
        settlementState: state,
      })),
    );
    await db.insert(s.pendingInteractionsPostgres).values({
      id: 'approval',
      appId,
      runId: 'run',
      envelopeId: 'prompt-open',
      sourceAgentFolder: 'sales',
      kind: 'permission',
      payloadJson: {},
      idempotencyKey: 'approval',
      createdAt: now,
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    await db.insert(s.permissionDecisionMemoryPostgres).values({
      id: 'remembered',
      appId,
      agentFolder: 'sales',
      kind: 'tool',
      lookupIdentity: 'tool',
      reason: 'Allow',
      effectSchemaVersion: 1,
      railVersion: 1,
      provenance: 'human',
      createdAt: now,
    });
    await db.insert(s.permissionPromotionCountersPostgres).values({
      appId,
      agentFolder: 'sales',
      suggestionKey: 'tool',
      createdAt: now,
      updatedAt: now,
    });
    const memory = new AppMemoryService(db);
    const item = await memory.save({
      appId,
      agentId,
      subjectType: 'common',
      isAdminWrite: true,
      kind: 'fact',
      key: 'sales-report',
      value: 'Sales memory',
      source: 'test',
    });
    await db.insert(s.memoryItemsPostgres).values({
      id: 'shared-memory',
      appId,
      agentId: null,
      subjectType: 'common',
      subjectId: 'common',
      kind: 'fact',
      key: 'shared',
      valueJson: { value: 'Shared memory' },
      createdAt: now,
      updatedAt: now,
    });
    const otherItem = await memory.save({
      appId,
      agentId: otherId,
      subjectType: 'common',
      isAdminWrite: true,
      kind: 'fact',
      key: 'support-report',
      value: 'Support memory',
      source: 'test',
    });
    await db.insert(s.memoryEvidencePostgres).values({
      id: 'evidence',
      appId,
      agentId,
      subjectType: 'common',
      subjectId: 'common',
      sourceType: 'message',
      text: 'Sales evidence',
      createdAt: now,
    });
    await db.insert(s.memoryItemEmbeddingsPostgres).values({
      itemId: item.id,
      provider: 'openai',
      model: 'fixture',
      contentHash: 'hash',
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(s.fileArtifactsPostgres).values(
      ['sales', 'sales-support'].map((folder) => ({
        id: `file-${folder}`,
        appId,
        agentId: `agent:${folder}`,
        virtualScope: 'workspace',
        virtualPath: '/report.txt',
        version: 1,
        storageType: 'local',
        storageRef: `exact/${folder}/report-v1`,
        contentHash: 'hash',
        sizeBytes: 4,
        contentType: 'text/plain',
      })),
    );
    await db.insert(s.skillCatalogPostgres).values([
      { id: 'private-skill', appId, agentId, name: 'Sales private' },
      { id: 'shared-skill', appId, name: 'Shared skill' },
    ]);
    const profiles = [
      resolveConversationBrowserProfile({
        agentId: 'sales',
        conversationId: 'recorded',
        providerAccountId: 'sales',
      }),
      resolveConversationBrowserProfile({
        agentId: 'sales',
        conversationId: 'history',
        providerAccountId: null,
      }),
      resolveConversationBrowserProfile({
        agentId: 'sales',
        conversationId: 'old',
        providerAccountId: null,
      }),
    ];
    const otherProfile = resolveConversationBrowserProfile({
      agentId: 'sales-support',
      conversationId: 'recorded',
      providerAccountId: 'sales-support',
    });
    await db.insert(s.browserProfilesPostgres).values(
      [...profiles, otherProfile, 'gantry'].map((profileName, i) => ({
        profileName,
        appId,
        agentFolder: i === 0 ? 'sales' : null,
        contentHash: 'hash',
        storageRef: `browser-profiles/${profileName}/v1`,
        snapshottedAt: now,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await db.insert(s.capabilitySecretsPostgres).values(
      [
        'OWNED',
        'OTHER',
        'SHARED',
        'SETTINGS_ONLY',
        'MCP_SHARED',
        'SETTINGS_SHARED',
        'APP_TOOL',
      ].map((name) => ({
        id: `secret-${name}`,
        appId,
        name,
        valueEncrypted: 'encrypted',
      })),
    );
    await db.insert(s.mcpServersPostgres).values({
      id: 'server',
      appId,
      name: 'Shared server',
      transport: 'stdio',
      configJson: '{}',
      credentialRefsJson: JSON.stringify([
        { name: 'MCP_SHARED', target: 'env', key: 'TOKEN' },
      ]),
    });
    await db.insert(s.controlHttpWebhooksPostgres).values({
      webhookId: 'webhook',
      appId,
      agentId,
      name: 'Sales hook',
      url: 'https://example.com/hook',
      secret: 'hook-secret',
      eventTypes: ['run.completed'],
    });
    await db.insert(s.outboundDeliveriesPostgres).values(
      ['pending', 'sent'].map((status) => ({
        id: `delivery-${status}`,
        appId,
        conversationId: 'room',
        agentId,
        runId: 'run',
        profileId: 'reply',
        idempotencyKey: status,
        idempotencyFingerprint: status,
        status,
      })),
    );
    await db.insert(s.identityOffboardingAuditPostgres).values({
      id: 'audit',
      appId,
      idempotencyKey: 'offboard',
      personId: 'person:history',
      agentId,
      actor: JSON.stringify(actor),
      resultJson: {},
      createdAt: now,
    });
    await db.insert(s.mcpServerAuditEventsPostgres).values({
      id: 'mcp-audit',
      appId,
      agentId,
      serverId: 'server',
      eventType: 'binding.created',
      actorId: 'owner',
    });
    await db.insert(s.runtimeDependenciesPostgres).values({
      id: 'dependency',
      appId,
      requestedByAgentId: agentId,
      manifestHash: 'hash',
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(s.conversationHistoryCoveragePostgres).values({
      providerAccountId: 'sales',
      conversationId: 'room',
      providerGeneration: 1,
      scopeKind: 'channel',
      scopeId: null,
      complete: true,
      recordedAt: now,
      updatedAt: now,
    });
    await db.insert(s.groupJoinOnboardingPostgres).values({
      id: 'join',
      providerAccountId: 'sales',
      chatJid: 'slack:room',
      adder: 'Alice',
      approver: 'Owner',
      promptConversationJid: 'slack:owner',
      promptAgentFolder: 'sales',
      promptedAt: now,
    });
    await seedOperationalRows(runtime, agentId);
    const revisions = new PostgresSettingsRevisionRepository(db);
    await revisions.appendSettingsRevision({
      appId,
      settingsDocument: settingsToRevisionDocument(settings),
      minReaderVersion: 1,
      createdBy: 'owner',
      now,
    });
    const before = structuredClone(settings);
    removeAgentFromRuntimeSettings(settings, 'sales');
    const input: DeleteAgentInput = {
      appId,
      agentId,
      folder: 'sales',
      defaultAgentId: 'agent:main_agent' as never,
      keep: [],
      expectedSettingsRevision: 1,
      settingsDocument: settingsToRevisionDocument(settings),
      minReaderVersion: 1,
      createdBy: 'owner',
      actor,
      now,
      browserProfiles: [...profiles, 'gantry'],
      providerAccounts: before.providerAccounts,
    };
    const repository = new PostgresAgentDeletionRepository(db);
    return {
      db,
      settings,
      before,
      input,
      repository,
      revisions,
      profiles,
      otherProfile,
      memory,
      item,
      otherItem,
      desired,
    };
  }

  it('deletes everything the employee owned except the kinds it keeps, and keeps shared credentials and history', async () => {
    for (const kind of ['memory', 'conversations'] as const) {
      const f = await seed();
      const person = await f.db
        .select()
        .from(s.usersPostgres)
        .where(eq(s.usersPostgres.agentId, f.input.agentId));
      expect(person).toHaveLength(1);
      await f.db.insert(s.userAliasesPostgres).values({
        id: 'sales-alias',
        appId,
        userId: person[0].id,
        provider: 'slack',
        providerAccountId: 'sales',
        externalUserId: 'sales-bot',
      });
      const sharedSkills = await f.db
        .select()
        .from(s.skillCatalogPostgres)
        .where(isNull(s.skillCatalogPostgres.agentId));
      const result = await deleteAgent({
        ...f.input,
        keep: [kind],
        repository: f.repository,
      });
      expect(result).toMatchObject({
        name: 'sales',
        archiveId: expect.stringMatching(/^archive:/),
        fileRefs: ['exact/sales/report-v1'],
        skillIds: ['private-skill'],
        browserProfiles: f.profiles,
        counts: { memory: 1, messages: 1, files: 1 },
      });
      expect(result.attachmentRefs).toEqual(
        kind === 'memory'
          ? [
              {
                storageRef: 'attachments/exact-report.txt',
                workspaceFolder: 'sales',
              },
            ]
          : [],
      );
      expect(await f.memory.list({ appId, agentId: f.input.agentId })).toEqual(
        [],
      );
      const archive = new PostgresEmployeeArchiveRepository(f.db);
      expect(await archive.get(appId, result.archiveId!)).toMatchObject({
        kindsKept: [kind],
        memory: kind === 'memory' ? [{ id: f.item.id }] : [],
        conversations:
          kind === 'conversations'
            ? [{ conversationId: 'room', messageCount: 1 }]
            : [],
      });
      if (kind === 'memory') {
        expect(
          await f.db
            .select()
            .from(s.memoryItemEmbeddingsPostgres)
            .where(eq(s.memoryItemEmbeddingsPostgres.itemId, f.item.id)),
        ).toMatchObject([{ agentId: result.archiveId }]);
        expect(
          await f.db
            .select()
            .from(s.memoryEvidencePostgres)
            .where(eq(s.memoryEvidencePostgres.id, 'evidence')),
        ).toMatchObject([{ agentId: result.archiveId }]);
      } else {
        expect(
          await f.db
            .select()
            .from(s.memoryItemEmbeddingsPostgres)
            .where(eq(s.memoryItemEmbeddingsPostgres.itemId, f.item.id)),
        ).toEqual([]);
        expect(
          await f.db
            .select()
            .from(s.memoryEvidencePostgres)
            .where(eq(s.memoryEvidencePostgres.id, 'evidence')),
        ).toEqual([]);
        expect(
          await archive.getConversation(appId, result.archiveId!, 'room'),
        ).toMatchObject([
          {
            text: 'Sales message',
            attachments: [
              {
                storageRef: 'attachments/exact-report.txt',
                workspaceFolder: 'sales',
              },
            ],
          },
        ]);
      }
      for (const table of [
        'agents',
        'provider_accounts',
        'jobs',
        'agent_async_tasks',
        'conversation_installs',
        'agent_sessions',
        'control_http_webhooks',
        'pending_access_requests',
        'proactive_surfacing_opt_ins',
        'pattern_candidates',
        'live_admission_work_items',
        'memory_candidates',
        'memory_recall_events',
        'memory_review_requests',
        'memory_dream_runs',
        'memory_dream_decisions',
        'memory_embedding_backfill_runs',
        'skill_catalog',
        'file_artifacts',
      ]) {
        const column = table === 'agents' ? 'id' : 'agent_id';
        expect(
          (
            await f.db.execute(
              sql`SELECT * FROM ${sql.identifier(table)} WHERE ${sql.identifier(column)} = ${f.input.agentId}`,
            )
          ).rows,
          table,
        ).toEqual([]);
      }
      for (const table of [
        'permission_decision_memory',
        'permission_promotion_counters',
      ])
        expect(
          (
            await f.db.execute(
              sql`SELECT * FROM ${sql.identifier(table)} WHERE agent_folder = 'sales'`,
            )
          ).rows,
        ).toEqual([]);
      for (const table of ['message_parts', 'message_attachments'])
        expect(
          (
            await f.db.execute(
              sql`SELECT * FROM ${sql.identifier(table)} WHERE message_id = 'message'`,
            )
          ).rows,
        ).toEqual([]);
      for (const table of ['agent_session_summaries', 'agent_session_digests'])
        expect(
          (
            await f.db.execute(
              sql`SELECT * FROM ${sql.identifier(table)} WHERE agent_session_id = 'session'`,
            )
          ).rows,
        ).toEqual([]);
      expect(
        await f.db
          .select()
          .from(s.agentsPostgres)
          .where(eq(s.agentsPostgres.id, 'agent:sales-support')),
      ).toHaveLength(1);
      expect(await f.db.select().from(s.fileArtifactsPostgres)).toMatchObject([
        { id: 'file-sales-support' },
      ]);
      expect(
        await f.db
          .select()
          .from(s.providerAccountsPostgres)
          .where(eq(s.providerAccountsPostgres.id, 'sales-support')),
      ).toHaveLength(1);
      expect(await f.db.select().from(s.canonicalJobsPostgres)).toMatchObject([
        { id: 'other-job', leaseRunId: null },
      ]);
      expect(
        await f.db.select().from(s.canonicalJobTriggersPostgres),
      ).toMatchObject([{ id: 'other-trigger', runId: null }]);
      expect(await f.db.select().from(s.agentAsyncTasksPostgres)).toMatchObject(
        [{ id: 'task-sales-support', parentRunId: null, parentJobId: null }],
      );
      expect(await f.db.select().from(s.agentRunsPostgres)).toMatchObject([
        { id: 'other-run', messageId: null },
      ]);
      expect(await f.db.select().from(s.messagesPostgres)).toMatchObject([
        { id: 'other-message' },
      ]);
      expect(
        await f.db
          .select()
          .from(s.memoryItemsPostgres)
          .where(eq(s.memoryItemsPostgres.id, 'shared-memory')),
      ).toMatchObject([{ agentId: null, status: 'active' }]);
      expect(
        await f.memory.list({ appId, agentId: 'agent:sales-support' }),
      ).toMatchObject([{ id: f.otherItem.id }]);
      expect(
        (await f.db.select().from(s.browserProfilesPostgres))
          .map((row) => row.profileName)
          .sort(),
      ).toEqual([f.otherProfile, 'gantry'].sort());
      expect(
        (await f.db.select().from(s.capabilitySecretsPostgres))
          .map((row) => row.name)
          .sort(),
      ).toEqual(
        ['OTHER', 'SHARED', 'MCP_SHARED', 'SETTINGS_SHARED', 'APP_TOOL'].sort(),
      );
      expect(await f.db.select().from(s.skillCatalogPostgres)).toEqual(
        sharedSkills,
      );
      expect(
        await f.db.select().from(s.permissionDecisionsPostgres),
      ).toMatchObject([{ id: 'decision', runId: null }]);
      expect(
        await f.db.select().from(s.pendingInteractionsPostgres),
      ).toMatchObject([{ id: 'approval', status: 'cancelled', runId: null }]);
      expect(
        await f.db
          .select()
          .from(s.permissionPromptsPostgres)
          .where(eq(s.permissionPromptsPostgres.id, 'prompt-settled')),
      ).toMatchObject([{ settlementState: 'settled' }]);
      expect(
        await f.db
          .select()
          .from(s.permissionPromptsPostgres)
          .where(eq(s.permissionPromptsPostgres.id, 'prompt-open')),
      ).toMatchObject([{ settlementState: 'cancelled' }]);
      expect(
        await f.db.select().from(s.outboundDeliveriesPostgres),
      ).toMatchObject([{ id: 'delivery-sent', agentId: null, runId: null }]);
      expect(
        await f.db.select().from(s.identityOffboardingAuditPostgres),
      ).toHaveLength(1);
      expect(
        await f.db.select().from(s.mcpServerAuditEventsPostgres),
      ).toMatchObject([{ agentId: null }]);
      expect(
        await f.db.select().from(s.runtimeDependenciesPostgres),
      ).toHaveLength(1);
      expect(
        await f.db.select().from(s.conversationHistoryCoveragePostgres),
      ).toEqual([]);
      expect(await f.db.select().from(s.groupJoinOnboardingPostgres)).toEqual(
        [],
      );
      expect(
        await f.db
          .select()
          .from(s.usersPostgres)
          .where(eq(s.usersPostgres.id, person[0].id)),
      ).toMatchObject([{ status: 'offboarded' }]);
      expect(
        await f.db
          .select()
          .from(s.userAliasesPostgres)
          .where(eq(s.userAliasesPostgres.id, 'sales-alias')),
      ).toMatchObject([
        {
          userId: person[0].id,
          retiredAt: expect.any(String),
          retiredBy: expect.any(String),
        },
      ]);
      const events = await f.db.select().from(s.runtimeEventsPostgres);
      expect(
        events.find((event) => event.eventType === 'run.completed'),
      ).toMatchObject({ agentId: null, runId: null });
      const deleted = events.find(
        (event) => event.eventType === 'identity.deleted',
      );
      expect(deleted).toMatchObject({ agentId: null });
      expect(JSON.parse(deleted!.payloadJson)).toMatchObject({
        agentId: f.input.agentId,
        folder: 'sales',
        name: 'sales',
        keep: [kind],
        browserProfiles: f.profiles,
        deletedAt: now,
        counts: result.counts,
      });
      await runtime!.cleanup();
      runtime = undefined;
    }
  }, 60_000);

  it('a settings reload after deletion does not bring the employee back', async () => {
    const f = await seed();
    // Offboarding is not a prerequisite, but an offboarded employee is deletable.
    await f.db
      .update(s.agentsPostgres)
      .set({ status: 'offboarded' })
      .where(eq(s.agentsPostgres.id, f.input.agentId));
    const result = await deleteAgent({ ...f.input, repository: f.repository });
    expect(result.archiveId).toBeNull();
    const latest = await f.revisions.getLatestSettingsRevision(appId);
    expect(latest?.revision).toBe(2);
    const decoded = settingsFromRevisionDocument(latest!.settingsDocument);
    await f.desired.reconcile(decoded);
    const exported = await f.desired.exportCurrent(decoded);
    for (const settings of [decoded, exported]) {
      expect(settings.agents.sales).toBeUndefined();
      expect(
        Object.values(settings.providerAccounts).some(
          (account) => account.agentId === 'sales',
        ),
      ).toBe(false);
      expect(
        Object.values(settings.bindings).some(
          (binding) => binding.agent === 'sales',
        ),
      ).toBe(false);
      expect(
        Object.values(settings.conversations)
          .flatMap((conversation) =>
            Object.values(conversation.installedAgents),
          )
          .some((install) => install.agentId === 'sales'),
      ).toBe(false);
      expect(settings.agents['sales-support'].delegates).not.toContain('sales');
    }
    expect(
      await f.db
        .select()
        .from(s.agentsPostgres)
        .where(eq(s.agentsPostgres.id, f.input.agentId)),
    ).toEqual([]);
  }, 60_000);

  it('refuses the default employee and an employee with work in progress and changes nothing', async () => {
    const f = await seed();
    async function snapshot() {
      const tables = [
        'agents',
        'provider_accounts',
        'messages',
        'memory_items',
        'jobs',
        'settings_revisions',
        'employee_archives',
        'runtime_events',
      ];
      return Promise.all(
        tables.map(
          async (table) =>
            (
              await f.db.execute(
                sql`SELECT * FROM ${sql.identifier(table)} ORDER BY 1`,
              )
            ).rows,
        ),
      );
    }
    const before = await snapshot();
    await expect(
      deleteAgent({
        ...f.input,
        agentId: 'agent:main_agent' as never,
        folder: 'main_agent',
        repository: f.repository,
      }),
    ).rejects.toMatchObject({
      reason: 'default',
      message: 'The default AI employee cannot be deleted.',
    });
    expect(await snapshot()).toEqual(before);
    await f.db
      .update(s.agentRunsPostgres)
      .set({ status: 'leased' })
      .where(eq(s.agentRunsPostgres.id, 'run'));
    const leased = await snapshot();
    await expect(
      deleteAgent({ ...f.input, repository: f.repository }),
    ).rejects.toMatchObject({
      reason: 'working',
      message:
        'sales is working. Disable it and try again when its work stops.',
    });
    expect(await snapshot()).toEqual(leased);
    await f.db
      .update(s.agentRunsPostgres)
      .set({ status: 'completed' })
      .where(eq(s.agentRunsPostgres.id, 'run'));
    await expect(
      deleteAgent({
        ...f.input,
        expectedSettingsRevision: 0,
        repository: f.repository,
      }),
    ).rejects.toMatchObject({
      reason: 'settings_changed',
      message: 'Settings changed while deleting. Try again.',
    });
    expect(await snapshot()).toEqual(before);
    await expect(
      deleteAgent({ ...f.input, appId: 'other-app', repository: f.repository }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    expect(await snapshot()).toEqual(before);
    // The other employee uses the deleted account and has no replacement.
    await f.db
      .update(s.conversationsPostgres)
      .set({ providerAccountId: 'sales' })
      .where(eq(s.conversationsPostgres.id, 'room'));
    await f.db
      .update(s.conversationInstallsPostgres)
      .set({ providerAccountId: 'sales' })
      .where(eq(s.conversationInstallsPostgres.id, 'install-support'));
    const shared = await snapshot();
    await expect(
      deleteAgent({ ...f.input, repository: f.repository }),
    ).rejects.toMatchObject({
      reason: 'conversation_owner',
      message:
        'sales owns the channel connection for a conversation other employees still use. Remove them from that conversation first.',
    });
    expect(await snapshot()).toEqual(shared);
    // Once another account owns the install, the shared conversation survives.
    await f.db
      .update(s.conversationInstallsPostgres)
      .set({ providerAccountId: 'sales-support' })
      .where(eq(s.conversationInstallsPostgres.id, 'install-support'));
    await deleteAgent({ ...f.input, repository: f.repository });
    expect(
      await f.db
        .select()
        .from(s.conversationsPostgres)
        .where(eq(s.conversationsPostgres.id, 'room')),
    ).toMatchObject([{ providerAccountId: 'sales-support' }]);
  }, 60_000);
});

async function seedOperationalRows(
  runtime: PostgresIntegrationRuntime,
  agentId: string,
) {
  const db = runtime.service.db;
  const subject = {
    appId,
    agentId,
    subjectType: 'common',
    subjectId: 'common',
  };
  await db.insert(s.memoryCandidatesPostgres).values({
    ...subject,
    id: 'candidate',
    kind: 'fact',
    key: 'key',
    value: 'candidate',
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(s.memoryRecallEventsPostgres).values({
    appId,
    agentId,
    itemId: 'item',
    queryHash: 'hash',
    score: 1,
    subjectJson: '{}',
    createdAt: now,
  });
  await db.insert(s.memoryDreamRunsPostgres).values({
    ...subject,
    id: 'dream',
    phase: 'extract',
    status: 'completed',
    startedAt: now,
    leaseExpiresAt: now,
  });
  await db.insert(s.memoryDreamDecisionsPostgres).values({
    appId,
    agentId,
    id: 'dream-decision',
    runId: 'dream',
    action: 'keep',
    rationale: 'fact',
    createdAt: now,
  });
  await db.insert(s.memoryReviewRequestsPostgres).values({
    ...subject,
    id: 'review',
    runId: 'dream',
    phase: 'extract',
    proposalJson: '{}',
    validationSummary: '',
    reviewSnapshotJson: '{}',
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(s.memoryEmbeddingBackfillRunsPostgres).values({
    id: '415e81db-4ba3-44b0-a139-247e526d72a2',
    appId,
    agentId,
    provider: 'openai',
    model: 'fixture',
    dimensions: 3,
    trigger: 'manual',
    mode: 'inline',
    status: 'completed',
    startedAt: now,
    updatedAt: now,
  });
  await db.insert(s.pendingAccessRequestsPostgres).values({
    id: 'access',
    appId,
    agentId,
    requestedBy: 'owner',
    targetJson: '{}',
    expiresAt: now,
  });
  await db
    .insert(s.proactiveSurfacingOptInsPostgres)
    .values({ ...subject, id: 'opt-in', createdAt: now, updatedAt: now });
  await db.insert(s.patternCandidatesPostgres).values({
    ...subject,
    id: 'pattern',
    folder: 'sales',
    signature: 'signature',
    outcomeLabel: 'report',
    shortAsk: 'report',
    occurrences: 1,
    windowStart: now,
    windowEnd: now,
    lastDetectedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(s.liveAdmissionWorkItemsPostgres).values({
    id: 'work',
    appId,
    agentId,
    conversationId: 'room',
    queueJid: 'slack:room',
    messageId: 'message',
    messageCursor: 'cursor',
    idempotencyKey: 'work',
    updatedAt: now,
  });
}
