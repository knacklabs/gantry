import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ensureConfiguredAgent } from '@core/config/settings/runtime-settings.js';
import type { Job } from '@core/domain/types.js';
import { signIpcRequestPayload } from '@core/infrastructure/ipc/request-signing.js';
import { verifyIpcResponsePayload } from '@core/infrastructure/ipc/response-signing.js';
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

maybeDescribe('scheduler job notification routes (Postgres)', () => {
  let home: ReturnType<typeof createRuntimeHomeFixture>;
  let runtime: PostgresIntegrationRuntime;
  let deps: IpcDeps;
  const channel = createFakeChannelRuntime((jid) => jid === CHAT);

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
    vi.resetModules();
    const { createPostgresIntegrationRuntime } =
      await import('../harness/postgres-integration-runtime.js');
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'job_route',
    });
    const { _setRuntimeStorageForTest } =
      await import('@core/adapters/storage/postgres/runtime-store.js');
    _setRuntimeStorageForTest(runtime.storageRuntime);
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
      requestPermissionApproval: async (request) => ({
        kind: 'decision',
        decision: await channel.runtime.requestPermissionApproval(
          request.targetJid ?? CHAT,
          request,
        ),
      }),
      requestUserAnswer: (request) =>
        channel.runtime.requestUserAnswer(CHAT, request),
    };
  }, 60_000);

  afterAll(async () => {
    try {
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

  async function schedulerRequest(
    type: string,
    fields: Record<string, unknown>,
  ) {
    const { createIpcAuthEnvelope, revokeIpcResponseSigningKey } =
      await import('@core/runtime/ipc-auth.js');
    const {
      registerPermissionRunRestriction,
      unregisterPermissionRunRestriction,
    } = await import('@core/runtime/permission-decision-coordinator.js');
    const { parseTaskIpcData } =
      await import('@core/runtime/ipc-task-parsing.js');
    const { processTaskIpc } = await import('@core/jobs/ipc-handler.js');
    const scope = { appId: 'default', agentId: AGENT };
    const envelope = createIpcAuthEnvelope(FOLDER, TOPIC, scope);
    const restriction = {
      sourceAgentFolder: FOLDER,
      responseKeyId: envelope.responseKeyId,
    };
    registerPermissionRunRestriction({
      ...restriction,
      runKind: 'interactive',
      hideAuthorityTools: false,
    });
    const taskId = randomUUID();
    const raw = {
      ...fields,
      type,
      taskId,
      requestId: taskId,
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      chatJid: CHAT,
      context: {
        ...scope,
        threadId: TOPIC,
        providerAccountId: ACCOUNT,
        responseKeyId: envelope.responseKeyId,
        sourceRunKind: 'interactive',
      },
    };
    try {
      const request = parseTaskIpcData(
        { ...raw, signature: signIpcRequestPayload(envelope.authToken, raw) },
        FOLDER,
      );
      await processTaskIpc(request, FOLDER, deps);
      const { signature, ...response } = JSON.parse(
        await readFile(
          path.join(
            home.runtimeHome,
            'data',
            'ipc',
            FOLDER,
            'task-responses',
            `task-${taskId}.json`,
          ),
          'utf8',
        ),
      );
      expect(
        verifyIpcResponsePayload(
          envelope.responseVerifyKey,
          response,
          signature,
        ),
      ).toBe(true);
      return response as {
        ok: boolean;
        code?: string;
        data?: { confirmationToken?: string; job?: Job };
      };
    } finally {
      unregisterPermissionRunRestriction(restriction);
      revokeIpcResponseSigningKey(envelope.responseKeyId, FOLDER, TOPIC);
    }
  }

  it('saves a same-conversation notification route without approval', async () => {
    const jobId = 'project-reminder';
    const createRoute = {
      conversationJid: CHAT,
      threadId: 'planning-topic',
      label: 'Planning',
    };
    const create = {
      jobId,
      name: 'Project reminder',
      prompt: 'Post the project reminder.',
      scheduleType: 'interval',
      scheduleValue: '3600000',
      notificationRoutes: [createRoute],
    };
    const plan = await schedulerRequest('scheduler_upsert_job', create);
    expect(plan).toMatchObject({ ok: true, code: 'confirmation_required' });
    expect(
      await schedulerRequest('scheduler_upsert_job', {
        ...create,
        confirm: true,
        confirmationToken: plan.data?.confirmationToken,
      }),
    ).toMatchObject({ ok: true });
    expect(await runtime.ops.getJobById(jobId)).toMatchObject({
      notification_routes: [{ ...createRoute, providerAccountId: ACCOUNT }],
    });

    const updateRoute = {
      conversationJid: CHAT,
      threadId: 'updates-topic',
      label: 'Updates',
    };
    expect(
      await schedulerRequest('scheduler_update_job', {
        jobId,
        executionContext: {
          conversationJid: CHAT,
          threadId: TOPIC,
          workspaceKey: FOLDER,
        },
        notificationRoutes: [{ ...updateRoute, providerAccountId: null }],
      }),
    ).toMatchObject({ ok: true });
    const loaded = await schedulerRequest('scheduler_get_job', { jobId });
    expect(loaded).toMatchObject({
      ok: true,
      data: {
        job: {
          id: jobId,
          execution_context: {
            conversationJid: CHAT,
            threadId: TOPIC,
            providerAccountId: ACCOUNT,
          },
          notification_routes: [{ ...updateRoute, providerAccountId: ACCOUNT }],
        },
      },
    });
    expect(channel.permissionRequests).toEqual([]);

    const { runJob } = await import('@core/jobs/scheduler.js');
    const { registerWorkerInstance, stopWorkerHeartbeat } =
      await import('@core/jobs/worker-identity.js');
    const { GroupQueue } = await import('@core/runtime/group-queue.js');
    const notice = 'The project reminder is ready.';
    const harness = createRuntimeFlowHarness({
      runnerResult: { status: 'success', result: notice },
    });
    await registerWorkerInstance(runtime.repositories.workerCoordination);
    try {
      await runJob(
        loaded.data!.job!,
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
        text: expect.stringContaining(notice),
        options: expect.objectContaining({
          threadId: updateRoute.threadId,
          providerAccountId: ACCOUNT,
        }),
      }),
    );
  }, 30_000);
});
