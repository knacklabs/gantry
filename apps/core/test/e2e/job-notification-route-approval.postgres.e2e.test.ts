import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ensureConfiguredAgent } from '@core/config/settings/runtime-settings.js';
import type {
  PermissionApprovalDecision,
  PermissionApprovalDecisionMode,
  PermissionApprovalRequest,
} from '@core/domain/types.js';
import type { RuntimeJobRepository } from '@core/domain/repositories/ops-repo.js';
import type { IpcDeps } from '@core/runtime/ipc-domain-types.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';
import { createFakeChannelRuntime } from '../harness/fake-channel.js';
import {
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import { createRuntimeHomeFixture } from '../harness/runtime-home-fixture.js';
import { createRuntimeFlowHarness } from '../harness/runtime-flow-harness.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const FOLDER = 'main_agent';
const AGENT = 'agent:main_agent';
const CHAT = 'tg:job-route-origin';
const TOPIC = 'origin-topic';
const ACCOUNT = 'work-bot';
const NOTICE = 'The project reminder is ready.';

function destination(
  conversation_jid: string,
  thread_id: string,
  label: string,
) {
  return { conversation_jid, thread_id, label };
}

function savedRoute(route: ReturnType<typeof destination>) {
  return {
    conversationJid: route.conversation_jid,
    threadId: route.thread_id,
    label: route.label,
  };
}

maybeDescribe('scheduler job notification routes (Postgres)', () => {
  let home: ReturnType<typeof createRuntimeHomeFixture>;
  let runtime: PostgresIntegrationRuntime;
  let deps: IpcDeps;
  let client: Client;
  let stopWatcher: (() => void) | undefined;
  let stopScheduler: (() => Promise<void>) | undefined;
  let releaseToolContext: (() => void) | undefined;
  let failedDelivery: PermissionApprovalRequest | undefined;
  let deliveryFails = false;
  let answer: Promise<PermissionApprovalDecision> | undefined;
  const channel = createFakeChannelRuntime(() => true, {
    permissionDecision: () => {
      if (!answer) throw new Error('Unexpected permission request');
      return answer;
    },
  });

  beforeAll(async () => {
    home = createRuntimeHomeFixture({
      mutateSettings(settings) {
        settings.credentialBroker.mode = 'none';
        ensureConfiguredAgent(settings, {
          agentId: FOLDER,
          agentName: 'Main',
          agentFolder: FOLDER,
        });
        settings.agents[FOLDER]!.defaultModel = 'haiku';
      },
    });
    vi.stubEnv('GANTRY_HOME', home.runtimeHome);
    vi.stubEnv('HOME', home.runtimeHome);
    vi.stubEnv('XDG_CONFIG_HOME', home.runtimeHome);
    vi.stubEnv(
      'SECRET_ENCRYPTION_KEY',
      Buffer.alloc(32, 29).toString('base64'),
    );
    vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL);
    vi.resetModules();
    const { createPostgresIntegrationRuntime } =
      await import('../harness/postgres-integration-runtime.js');
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'job_route',
    });
    const { _setRuntimeStorageForTest } =
      await import('@core/adapters/storage/postgres/runtime-store.js');
    _setRuntimeStorageForTest(runtime.storageRuntime);
    const {
      bindPendingPermissionInteractionMessage,
      configurePendingInteractionDurability,
    } =
      await import('@core/application/interactions/pending-interaction-durability.js');
    configurePendingInteractionDurability({
      repository: runtime.repositories.workerCoordination,
    });
    const { createPermissionApprovalRequester } =
      await import('@core/channels/permission-approval-requester.js');
    deps = {
      opsRepository: runtime.ops,
      conversationRoutes: () => ({
        [makeAgentThreadQueueKey(CHAT, AGENT, undefined, ACCOUNT)]: {
          jid: CHAT,
          conversationId: CHAT,
          agentId: AGENT,
          providerAccountId: ACCOUNT,
          name: 'Project chat',
          folder: FOLDER,
          trigger: '',
          added_at: new Date().toISOString(),
        },
      }),
      sendMessage: channel.runtime.sendMessage,
      registerGroup: async () => {},
      syncGroups: async () => {},
      getAvailableGroups: () => [],
      writeGroupsSnapshot: () => {},
      onSchedulerChanged: () => {},
      requestPermissionApproval: createPermissionApprovalRequester({
        findBoundChannel: (jid, account) =>
          channel.runtime.hasChannel(jid) && account === ACCOUNT
            ? channel.runtime
            : undefined,
        asPermissionApprovalSurface: () => ({
          async requestPermissionApproval(jid, request) {
            if (deliveryFails) {
              failedDelivery = request;
              return {
                kind: 'delivery_failure',
                code: 'provider_failed',
                delivered: 'no',
                retryable: true,
                userMessage: 'The chat is disconnected',
              };
            }
            expect(
              await bindPendingPermissionInteractionMessage({
                request,
                decisionOptions: request.decisionOptions ?? [],
                externalMessageId: request.requestId,
                conversationId: jid,
                provider: 'telegram',
              }),
            ).toBe(true);
            return {
              kind: 'decision',
              decision: await channel.runtime.requestPermissionApproval(
                jid,
                request,
              ),
            };
          },
        }),
        interactionLifecycle: { logger: console },
      }),
      requestUserAnswer: (request) =>
        channel.runtime.requestUserAnswer(CHAT, request),
    };

    const { createIpcAuthEnvelope, revokeIpcResponseSigningKey } =
      await import('@core/runtime/ipc-auth.js');
    const {
      registerPermissionRunRestriction,
      unregisterPermissionRunRestriction,
    } = await import('@core/runtime/permission-decision-coordinator.js');
    const envelope = createIpcAuthEnvelope(FOLDER, TOPIC, {
      appId: 'default',
      agentId: AGENT,
    });
    const restriction = {
      sourceAgentFolder: FOLDER,
      responseKeyId: envelope.responseKeyId,
    };
    registerPermissionRunRestriction({
      ...restriction,
      runKind: 'interactive',
      hideAuthorityTools: false,
    });
    releaseToolContext = () => {
      unregisterPermissionRunRestriction(restriction);
      revokeIpcResponseSigningKey(envelope.responseKeyId, FOLDER, TOPIC);
    };
    vi.stubEnv(
      'GANTRY_IPC_DIR',
      path.join(home.runtimeHome, 'data', 'ipc', FOLDER),
    );
    vi.stubEnv('GANTRY_IPC_AUTH_TOKEN', envelope.authToken);
    vi.stubEnv('GANTRY_IPC_RESPONSE_KEY_ID', envelope.responseKeyId);
    vi.stubEnv('GANTRY_IPC_RESPONSE_VERIFY_KEY', envelope.responseVerifyKey);
    vi.stubEnv('GANTRY_CHAT_JID', CHAT);
    vi.stubEnv('GANTRY_THREAD_ID', TOPIC);
    vi.stubEnv('GANTRY_WORKSPACE_KEY', FOLDER);
    vi.stubEnv('GANTRY_PROVIDER_ACCOUNT_ID', ACCOUNT);
    vi.stubEnv('GANTRY_APP_ID', 'default');
    vi.stubEnv('GANTRY_AGENT_ID', AGENT);
    vi.stubEnv('GANTRY_PERMISSION_LANE', 'interactive');
    const { startIpcWatcher, stopIpcWatcher } =
      await import('@core/runtime/ipc.js');
    startIpcWatcher(deps);
    stopWatcher = stopIpcWatcher;

    const { registerSchedulerTools } =
      await import('@core/runner/mcp/tools/scheduler.js');
    const server = new McpServer({ name: 'scheduler', version: '1' });
    registerSchedulerTools(server);
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'scheduler-route-test', version: '1' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  }, 60_000);

  afterAll(async () => {
    try {
      await client?.close();
      stopWatcher?.();
      releaseToolContext?.();
      await stopScheduler?.();
      const { configurePendingInteractionDurability } =
        await import('@core/application/interactions/pending-interaction-durability.js');
      configurePendingInteractionDurability(null);
      const { clearConsumedIpcRequestIds } =
        await import('@core/runtime/ipc-auth-validation.js');
      clearConsumedIpcRequestIds();
      await runtime?.cleanup();
    } finally {
      home?.cleanup();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('saves a same-conversation notification route without approval', async () => {
    const jobId = 'project-reminder';
    const planning = destination(CHAT, 'planning-topic', 'Planning');
    const updates = destination(CHAT, 'updates-topic', 'Updates');

    expect(
      (
        await callTool(
          'scheduler_upsert_job',
          await planCreate(jobId, planning),
        )
      ).isError,
    ).toBe(false);
    expect(await runtime.ops.getJobById(jobId)).toMatchObject({
      notification_routes: [
        { ...savedRoute(planning), providerAccountId: ACCOUNT },
      ],
    });
    expect(
      (
        await callTool('scheduler_update_job', {
          job_id: jobId,
          execution_context: {
            conversation_jid: CHAT,
            thread_id: TOPIC,
            workspace_key: FOLDER,
          },
          notification_routes: [updates],
        })
      ).isError,
    ).toBe(false);
    expect(
      (await callTool('scheduler_get_job', { job_id: jobId })).text,
    ).toContain('Job: Project reminder');
    const job = await runtime.ops.getJobById(jobId);
    expect(job).toMatchObject({
      execution_context: {
        conversationJid: CHAT,
        threadId: TOPIC,
        providerAccountId: ACCOUNT,
      },
      notification_routes: [
        { ...savedRoute(updates), providerAccountId: ACCOUNT },
      ],
    });
    expect(channel.permissionRequests).toEqual([]);

    const { runJob } = await import('@core/jobs/scheduler.js');
    const { registerWorkerInstance, stopWorkerHeartbeat } =
      await import('@core/jobs/worker-identity.js');
    const { GroupQueue } = await import('@core/runtime/group-queue.js');
    const harness = createRuntimeFlowHarness({
      runnerResult: { status: 'success', result: NOTICE },
    });
    await registerWorkerInstance(runtime.repositories.workerCoordination);
    try {
      await runJob(
        job!,
        {
          conversationRoutes: deps.conversationRoutes,
          opsRepository: runtime.ops,
          queue: new GroupQueue(),
          onProcess: () => {},
          sendMessage: channel.runtime.sendMessage,
          runAgent: async (group, input, _onProcess, onOutput) =>
            harness.runner.runAgent(group, { ...input }, () => {}, onOutput),
        },
        makeAgentThreadQueueKey(CHAT, AGENT, undefined, ACCOUNT),
      );
    } finally {
      stopWorkerHeartbeat();
    }
    expect(channel.outbound).toContainEqual(
      expect.objectContaining({
        chatJid: CHAT,
        text: expect.stringContaining(NOTICE),
        options: expect.objectContaining({
          threadId: updates.thread_id,
          providerAccountId: ACCOUNT,
        }),
      }),
    );
  }, 30_000);

  async function callTool(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text?: string }>;
    return {
      isError: result.isError === true,
      text: content.map((part) => part.text ?? '').join('\n'),
    };
  }

  async function planCreate(
    jobId: string,
    ...routes: ReturnType<typeof destination>[]
  ) {
    const args = {
      job_id: jobId,
      name: 'Project reminder',
      prompt: 'Post the project reminder.',
      schedule_type: 'interval',
      schedule_value: '3600000',
      notification_routes: routes,
    };
    const before = channel.permissionRequests.length;
    const preview = await callTool('scheduler_upsert_job', args);
    expect(preview.isError).toBe(false);
    const token = preview.text.match(/Confirmation token: (\S+)/)?.[1];
    expect(token).toBeTruthy();
    expect(channel.permissionRequests).toHaveLength(before);
    expect(await runtime.ops.getJobById(jobId)).toBeUndefined();
    return { ...args, confirm: true, confirmation_token: token };
  }

  async function withPrompt(
    name: string,
    args: Record<string, unknown>,
    mode: PermissionApprovalDecisionMode,
    routes: ReturnType<typeof destination>[],
    whilePending?: () => Promise<void>,
  ) {
    const decision = Promise.withResolvers<PermissionApprovalDecision>();
    answer = decision.promise;
    const index = channel.permissionRequests.length;
    const result = callTool(name, args);
    try {
      const { jid, request } = await vi.waitFor(
        () => {
          const prompt = channel.permissionRequests[index];
          expect(prompt).toBeDefined();
          return prompt!;
        },
        { timeout: 4_000 },
      );
      expect({ jid, ...request }).toMatchObject({
        jid: CHAT,
        targetJid: CHAT,
        providerAccountId: ACCOUNT,
        threadId: TOPIC,
        decisionPolicy: 'same_channel',
        decisionOptions: ['allow_once', 'cancel'],
      });
      const { formatPermissionPromptText } =
        await import('@core/channels/permission-interaction.js');
      const text = formatPermissionPromptText(request, 60_000);
      for (const route of routes) {
        expect(text).toContain(route.label);
        expect(text).toContain(route.conversation_jid);
        expect(text).toContain(`thread ${route.thread_id}`);
      }
      await whilePending?.();
      decision.resolve(await answerPrompt(request, mode));
      return await result;
    } finally {
      decision.resolve({ approved: false, mode: 'cancel' });
      answer = undefined;
      await result;
    }
  }

  async function answerPrompt(
    request: PermissionApprovalRequest,
    mode: PermissionApprovalDecisionMode,
  ) {
    const { claimPermissionInteractionCallback } =
      await import('@core/application/interactions/pending-interaction-durability.js');
    const { decisionForMode } =
      await import('@core/domain/permission-decision.js');
    const approver = 'telegram:user:42';
    const claim = await claimPermissionInteractionCallback({
      scope: {
        appId: 'default',
        sourceAgentFolder: FOLDER,
        interactionId: request.requestId,
      },
      mode,
      matchKind: 'individual',
      approverRef: approver,
    });
    if (claim.status !== 'claimed')
      throw new Error('The permission card could not be answered');
    return {
      ...decisionForMode(request, mode, approver),
      permissionCallbackClaim: claim.claim,
    };
  }

  it('approves notification destinations from the originating conversation', async () => {
    const jobId = 'approved-reminder';
    const origin = destination(CHAT, TOPIC, 'Project chat');
    const first = destination('sl:CPLANNING', 'planning', 'Planning');
    const replacement = destination(
      'tg:replacement-destination',
      'updates',
      'Updates',
    );

    const create = await withPrompt(
      'scheduler_upsert_job',
      await planCreate(jobId, first, origin),
      'allow_once',
      [first, origin],
      async () => {
        expect(await runtime.ops.getJobById(jobId)).toBeUndefined();
      },
    );
    expect(create.isError).toBe(false);
    expect(create.text).toContain('Scheduler job created');
    expect(create.text).toContain(
      'Notifications will go to the selected destinations.',
    );
    expect(await runtime.ops.getJobById(jobId)).toMatchObject({
      notification_routes: [
        savedRoute(first),
        { ...savedRoute(origin), providerAccountId: ACCOUNT },
      ],
    });

    const update = await withPrompt(
      'scheduler_update_job',
      { job_id: jobId, notification_routes: [replacement] },
      'allow_once',
      [replacement],
      async () => {
        const before = await callTool('scheduler_get_job', { job_id: jobId });
        expect(before.isError).toBe(false);
        expect(before.text).toContain('Delivers to: Slack thread');
        expect(before.text).toContain('Notification routes: 2');
        expect(await runtime.ops.getJobById(jobId)).toMatchObject({
          notification_routes: [savedRoute(first), savedRoute(origin)],
        });
      },
    );
    expect(update.isError).toBe(false);
    expect(update.text).toContain('Scheduler job updated');
    expect(await runtime.ops.getJobById(jobId)).toMatchObject({
      execution_context: {
        conversationJid: CHAT,
        threadId: TOPIC,
        providerAccountId: ACCOUNT,
      },
      notification_routes: [savedRoute(replacement)],
    });
    const after = await callTool('scheduler_get_job', { job_id: jobId });
    expect(after.isError).toBe(false);
    expect(after.text).toContain('Delivers to: Telegram topic');
    expect(after.text).toContain('Notification routes: 1');

    const { startSchedulerLoop, stopSchedulerLoop } =
      await import('@core/jobs/scheduler.js');
    const { GroupQueue } = await import('@core/runtime/group-queue.js');
    const harness = createRuntimeFlowHarness({
      runnerResult: { status: 'success', result: NOTICE },
    });
    const outboundBeforeRun = channel.outbound.length;
    await startSchedulerLoop({
      conversationRoutes: deps.conversationRoutes,
      opsRepository: runtime.ops,
      queue: new GroupQueue(),
      onProcess: () => {},
      sendMessage: channel.runtime.sendMessage,
      runAgent: (group, input, _onProcess, onOutput) =>
        harness.runner.runAgent(group, { ...input }, () => {}, onOutput),
    });
    stopScheduler = stopSchedulerLoop;
    expect(await callTool('scheduler_run_now', { job_id: jobId })).toEqual({
      isError: false,
      text: 'Queued an immediate run of this job.',
    });
    await vi.waitFor(
      () => {
        const terminal = channel.outbound
          .slice(outboundBeforeRun)
          .filter(({ text }) => text.includes(NOTICE));
        expect(terminal).toEqual([
          expect.objectContaining({
            chatJid: replacement.conversation_jid,
            options: expect.objectContaining({
              threadId: replacement.thread_id,
            }),
          }),
        ]);
      },
      { timeout: 10_000 },
    );
  }, 30_000);

  it.each([
    { timing: 'before approval', holdCommit: false },
    { timing: 'while the approved save is writing', holdCommit: true },
  ])(
    'keeps a job created in another conversation $timing',
    async ({ holdCommit }) => {
      const jobId = holdCommit ? 'competing-uncommitted' : 'competing-reminder';
      const other = destination('tg:other-origin', 'other-topic', 'Other chat');
      const routes = [destination('sl:CPLANNING', 'planning', 'Planning')];
      async function createCompetingJob(ops: RuntimeJobRepository) {
        const { JobManagementService } =
          await import('@core/application/jobs/job-management-service.js');
        const { runtimeJobSchedulePlanner } =
          await import('@core/jobs/job-schedule-planner.js');
        const jobs = new JobManagementService({
          ops,
          scheduler: { requestSchedulerSync: deps.onSchedulerChanged },
          schedulePlanner: runtimeJobSchedulePlanner,
        });
        await expect(
          jobs.upsertJobFromIpc({
            access: {
              sourceAgentFolder: FOLDER,
              originConversationJid: other.conversation_jid,
              authThreadId: other.thread_id,
              sourceAgentFolderJids: [other.conversation_jid],
              conversationBindings: {
                [other.conversation_jid]: { folder: FOLDER },
              },
            },
            jobId,
            name: 'Other reminder',
            prompt: 'Post the other reminder.',
            scheduleType: 'interval',
            scheduleValue: '3600000',
            notificationRoutes: [savedRoute(other)],
          }),
        ).resolves.toMatchObject({ created: true });
      }
      let competingWrite: Promise<void> | undefined;
      const result = await withPrompt(
        'scheduler_upsert_job',
        await planCreate(jobId, ...routes),
        'allow_once',
        routes,
        async () => {
          if (!holdCommit) return createCompetingJob(runtime.ops);

          const { PostgresRuntimeRepositoryBundle } =
            await import('@core/adapters/storage/postgres/schema/canonical-ops-repo.postgres.js');
          const { db, pool } = runtime.service;
          const inserted = Promise.withResolvers<void>();
          competingWrite = db.transaction(async (tx) => {
            const {
              rows: [writer],
            } = await tx.execute<{ pid: number }>(
              sql`select pg_backend_pid() as pid`,
            );
            await createCompetingJob(
              new PostgresRuntimeRepositoryBundle(pool, tx, {
                runtimeEvents: runtime.storageRuntime.runtimeEvents,
              }),
            );
            inserted.resolve();
            // Keep the competing row invisible until the approved call tries to insert.
            await vi.waitFor(
              async () => {
                const { rows } = await pool.query<{ blocked: boolean }>(
                  `select exists (select 1 from pg_stat_activity
                where $1 = any(pg_blocking_pids(pid)) and pid <> $1) as blocked`,
                  [writer!.pid],
                );
                expect(rows[0]?.blocked).toBe(true);
              },
              { timeout: 4_000 },
            );
          });
          void competingWrite.catch(inserted.reject);
          await inserted.promise;
        },
      ).finally(async () => {
        await competingWrite;
      });
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/does not belong|request the change again/i);
      expect(await runtime.ops.getJobById(jobId)).toMatchObject({
        name: 'Other reminder',
        execution_context: { conversationJid: other.conversation_jid },
        notification_routes: [savedRoute(other)],
      });
    },
    30_000,
  );

  it('leaves notification routes unsaved when approval is denied or undeliverable', async () => {
    const jobId = 'denied-reminder';
    const origin = destination(CHAT, TOPIC, 'Project chat');
    const other = destination('tg:unapproved', 'elsewhere', 'Elsewhere');
    expect(
      (await callTool('scheduler_upsert_job', await planCreate(jobId, origin)))
        .isError,
    ).toBe(false);

    const denied = await withPrompt(
      'scheduler_update_job',
      { job_id: jobId, notification_routes: [other] },
      'cancel',
      [other],
    );
    expect(denied.isError).toBe(true);
    expect(denied.text).toMatch(/not approved|approval denied/i);
    expect(await runtime.ops.getJobById(jobId)).toMatchObject({
      notification_routes: [savedRoute(origin)],
    });

    const newJobId = 'undeliverable-reminder';
    const create = await planCreate(newJobId, other);
    deliveryFails = true;
    try {
      const undeliverable = await callTool('scheduler_upsert_job', create);
      expect(undeliverable.isError).toBe(true);
      expect(failedDelivery).toMatchObject({
        targetJid: CHAT,
        threadId: TOPIC,
        providerAccountId: ACCOUNT,
      });
      expect(undeliverable.text).toMatch(/could not send.*approval/i);
      expect(await runtime.ops.getJobById(newJobId)).toBeUndefined();
    } finally {
      deliveryFails = false;
    }
  }, 30_000);
});
