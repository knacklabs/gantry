import fs from 'node:fs';
import type { ChildProcess } from 'node:child_process';

import { like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EnvRuntimeSecretProvider } from '@core/adapters/credentials/env-runtime-secret-provider.js';
import { liveAdmissionWorkItemsPostgres } from '@core/adapters/storage/postgres/schema/index.js';
import { AsyncTaskQueue } from '@core/app/bootstrap/async-task-queue.js';
import { createChannelPersistenceHandlers } from '@core/app/bootstrap/channel-persistence-handlers.js';
import { createChannelInboundUnpackWiring } from '@core/app/bootstrap/inbound-unpack-wiring.js';
import {
  buildLiveAdmissionProcessor,
  startLiveExecutionServices,
} from '@core/app/bootstrap/live-execution.js';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import { listChannelProviders } from '@core/channels/provider-registry.js';
import { GANTRY_HOME, getTriggerPattern } from '@core/config/index.js';
import { settingsFilePath } from '@core/config/settings/runtime-home.js';
import {
  ensureConfiguredConversationBinding,
  loadRuntimeSettingsFromPath,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { agentIdForFolder } from '@core/domain/agent/agent-folder-id.js';
import type { AppId } from '@core/domain/app/app.js';
import { logger } from '@core/infrastructure/logging/logger.js';
import { deliverPendingCallableAgentFollowUp } from '@core/jobs/async-delegated-agent-follow-up.js';
import {
  invalidateSenderAllowlistCache,
  isSenderAllowed,
  isSenderControlAllowed,
  loadSenderAllowlist,
  loadSenderControlAllowlist,
  shouldLogDenied,
} from '@core/platform/sender-allowlist.js';
import { GroupQueue } from '@core/runtime/group-queue.js';
import { LiveTurnAuthority } from '@core/runtime/live-turn-authority.js';
import { nowIso } from '@core/shared/time/datetime.js';
import { createFakeChannelRuntime } from '../harness/fake-channel.js';
import { createInboundWireFixture } from '../harness/fake-inbound-provider.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 10_000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

maybeDescribe('thread follow-up sender allowlist (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  const settingsPath = settingsFilePath(GANTRY_HOME);
  let originalSettings: string | undefined;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'thread_sender_allowlist',
    });
    originalSettings = fs.readFileSync(settingsPath, 'utf-8');
  }, 60_000);

  afterAll(async () => {
    if (originalSettings !== undefined)
      fs.writeFileSync(settingsPath, originalSettings, 'utf-8');
    invalidateSenderAllowlistCache();
    await runtime?.cleanup();
  });

  it('saves every sender but starts unmentioned turns only for the reply list, or everyone when unrestricted', async () => {
    const { _setRuntimeStorageForTest } =
      await import('@core/adapters/storage/postgres/runtime-store.js');
    _setRuntimeStorageForTest(runtime.storageRuntime);
    const appId = 'default';
    const chatJid = 'tg:-4201';
    const folder = 'unmentioned_sender_agent';
    const providerAccountId = 'channel-providerAccount:default:telegram';
    await runtime.control.ensureAppSession({
      appId,
      conversationId: 'unmentioned-sender-group',
      chatJid,
      workspaceFolder: folder,
    });
    const settings = loadRuntimeSettingsFromPath(settingsPath);
    const { conversationId } = ensureConfiguredConversationBinding(settings, {
      agentId: folder,
      agentName: 'Unmentioned sender agent',
      agentFolder: folder,
      jid: chatJid,
      displayName: 'Unmentioned sender group',
      trigger: 'Andy',
      requiresTrigger: false,
    });
    settings.conversations[conversationId]!.senderPolicy = {
      allow: ['alice'],
      mode: 'trigger',
    };
    saveRuntimeSettings(GANTRY_HOME, settings);
    invalidateSenderAllowlistCache();

    const prompts: string[] = [];
    const channel = createFakeChannelRuntime((jid) => jid === chatJid);
    const app = createRuntimeApp({
      opsRepository: runtime.ops,
      ensureCredentialBinding: async () => ({ created: false }),
      runAgent: async (_group, input, _onProcess, onOutput) => {
        prompts.push(input.prompt);
        const result = { status: 'success' as const, result: 'Answered.' };
        await onOutput?.(result);
        return result;
      },
    });
    app.setChannelRuntime(channel.runtime);
    await app.registerGroup(chatJid, {
      name: 'Unmentioned sender group',
      folder,
      providerAccountId,
      trigger: 'Andy',
      added_at: nowIso(),
      requiresTrigger: false,
      conversationKind: 'group',
      agentConfig: { model: 'opus' },
    });
    const deliver = async (id: string, sender: string) => {
      const saved = await runtime.ops.storeMessageWithLiveAdmission(
        {
          id,
          chat_jid: chatJid,
          provider: 'telegram',
          providerAccountId,
          sender,
          sender_name: sender,
          content: `Unmentioned request ${id}`,
          timestamp: nowIso(),
          is_from_me: false,
          is_bot_message: false,
        },
        { appId, agentId: agentIdForFolder(folder) },
      );
      if (saved?.outcome !== 'enqueued') throw new Error('Admission failed');
      const claimed =
        await runtime.repositories.liveTurns.claimLiveAdmissionWorkItems({
          appId,
          workerInstanceId: 'unmentioned-worker',
          claimToken: id,
          claimExpiresAt: new Date(Date.now() + 60_000).toISOString(),
          limit: 10,
          now: new Date(Date.now() + 10_000).toISOString(),
        });
      expect(claimed.map((item) => item.id)).toContain(saved.item.id);
      await app.processGroupMessages(saved.item.queueJid, {
        existingRunId: `run:${id}`,
      });
      expect(
        await runtime.ops.getMessagesSince(chatJid, '', 30, {
          providerAccountId,
        }),
      ).toEqual(
        expect.arrayContaining([expect.objectContaining({ id, sender })]),
      );
    };

    await deliver('unmentioned-denied', 'bob');
    expect(prompts).toHaveLength(0);
    expect(channel.outbound).toHaveLength(0);
    await deliver('unmentioned-listed', 'alice');
    expect(prompts).toHaveLength(1);
    expect(channel.outbound).toHaveLength(1);
    expect(prompts[0]).toContain('Unmentioned request unmentioned-listed');

    settings.conversations[conversationId]!.senderPolicy.allow = '*';
    saveRuntimeSettings(GANTRY_HOME, settings);
    invalidateSenderAllowlistCache();
    await deliver('unmentioned-everyone', 'bob');
    expect(prompts).toHaveLength(2);
    expect(channel.outbound).toHaveLength(2);
    expect(prompts[1]).toContain('Unmentioned request unmentioned-everyone');
  });

  it('answers a thread follow-up only when its sender may trigger the agent', async () => {
    const { _setRuntimeStorageForTest } =
      await import('@core/adapters/storage/postgres/runtime-store.js');
    _setRuntimeStorageForTest(runtime.storageRuntime);
    const appId = 'default';
    const chatJid = 'tg:-4200';
    const folder = 'thread_sender_agent';
    const providerAccountId = 'channel-providerAccount:default:telegram';
    const threadId = '4242';
    const alice = 101;
    const bob = 102;
    await runtime.control.ensureAppSession({
      appId,
      conversationId: 'thread-sender-group',
      chatJid,
      workspaceFolder: folder,
    });

    // Real settings in the runtime home: only alice may trigger this agent.
    const settings = loadRuntimeSettingsFromPath(settingsPath);
    const { conversationId } = ensureConfiguredConversationBinding(settings, {
      agentId: folder,
      agentName: 'Thread sender agent',
      agentFolder: folder,
      jid: chatJid,
      displayName: 'Thread sender group',
      trigger: 'Andy',
      requiresTrigger: true,
    });
    settings.conversations[conversationId]!.senderPolicy = {
      allow: [String(alice)],
      mode: 'trigger',
    };
    saveRuntimeSettings(GANTRY_HOME, settings);
    invalidateSenderAllowlistCache();

    const presented: string[] = [];
    const continued: string[] = [];
    // The second turn's runner stays alive after its answer, as a real one
    // does while it waits for follow-ups.
    let releaseRunner: () => void = () => undefined;
    const runnerReleased = new Promise<void>((resolve) => {
      releaseRunner = resolve;
    });
    let deliveredReplies = 0;
    const channel = createFakeChannelRuntime((jid) => jid === chatJid, {
      supportsStreaming: true,
      sendStreamingChunk: (_jid, _text, options) => {
        if (!options?.done) return true;
        deliveredReplies += 1;
        return { externalMessageIds: [`thread-reply-${deliveredReplies}`] };
      },
    });
    const route = {
      name: 'Thread sender group',
      folder,
      providerAccountId,
      trigger: 'Andy',
      added_at: nowIso(),
      requiresTrigger: true,
      conversationKind: 'group' as const,
      agentConfig: { model: 'opus' },
    };
    // Two workers: a follow-up claimed by the worker that does not hold the
    // running turn is routed to that turn's owner.
    const startWorker = async (workerInstanceId: string) => {
      await runtime.repositories.workerCoordination.registerWorker({
        id: workerInstanceId,
        bootNonce: workerInstanceId,
      });
      const queue = new GroupQueue({
        maxMessageRuns: 1,
        maxJobRuns: 1,
        maxRetries: 0,
        baseRetryMs: 25,
        runnerControlPort: {
          writeContinuationInput: ({ text }) => {
            continued.push(text);
          },
          writeCloseSignal: () => undefined,
        },
      });
      const app = createRuntimeApp({
        queue,
        opsRepository: runtime.ops,
        ensureCredentialBinding: async () => ({ created: false }),
        runAgent: async (_group, input, onProcess, onOutput) => {
          presented.push(input.prompt);
          onProcess(
            {
              pid: 0,
              kill: () => true,
              stdin: { end: () => undefined },
            } as unknown as ChildProcess,
            'run',
          );
          const result = {
            status: 'success' as const,
            result: 'Thread reply.',
          };
          await onOutput?.(result);
          if (presented.length === 2) {
            // Turn done; the runner stays up waiting for follow-ups.
            await onOutput?.({ status: 'success', result: null });
            await runnerReleased;
          }
          return result;
        },
      });
      app.setChannelRuntime(channel.runtime);
      await app.registerGroup(chatJid, route);
      const leaseDeps = {
        liveTurns: runtime.repositories.liveTurns,
        coordination: runtime.repositories.workerCoordination,
        workerInstanceId,
      };
      const authority = new LiveTurnAuthority({
        leaseDeps,
        slotCapacity: () => 1,
        ownerPollMs: 25,
      });
      queue.setLiveTurnRunnerRegistrar((queueJid, hooks, routing) =>
        authority.registerLocalRunner(queueJid, hooks, routing),
      );
      const processor = buildLiveAdmissionProcessor({
        inputRepository: runtime.repositories.liveTurns,
        liveTurnAuthority: authority,
        app,
        opsRepository: runtime.ops,
        executionAdapter: { id: 'anthropic:claude-agent-sdk' },
        messageFetchPageSize: 50,
        timezone: 'UTC',
        getTriggerPattern,
        enqueueMessageCheck: (queueJid) => {
          queue.enqueueMessageCheck(queueJid);
        },
        warn: () => undefined,
      });
      queue.setProcessMessagesFn((queueJid, context) =>
        processor(queueJid, context),
      );
      const handle = startLiveExecutionServices({
        appId,
        app,
        liveTurnAuthority: authority,
        liveTurnLeaseDeps: leaseDeps,
        messageLoopDeps: {
          appId,
          inputRepository: runtime.repositories.liveTurns,
          getConversationRoutes: app.getConversationRoutes,
          hasChannel: channel.runtime.hasChannel,
          setTyping: channel.runtime.setTyping,
          sendProgressUpdate: channel.runtime.sendProgressUpdate,
          queue,
          opsRepository: runtime.ops,
        },
        recoveryCoordinator: undefined,
        isEligibleToRecoverLiveTurn: () => true,
        alertNoEligibleLiveTurnRecoverer: undefined,
        registerActiveAdmissionLoop: () => undefined,
        registerActiveRecoveryLoop: () => undefined,
        onPollingCrash: (error) => {
          throw error;
        },
        info: () => undefined,
        warn: () => undefined,
      });
      return { app, queue, authority, handle };
    };
    const workers = [await startWorker('runtime-worker-thread-sender-a')];
    const app = workers[0]!.app;
    const inbound = createChannelPersistenceHandlers({
      app,
      resolved: {
        appId: appId as AppId,
        getTriggerPattern,
        providerIds: listChannelProviders(),
        loadSenderAllowlist,
        loadSenderControlAllowlist,
        isSenderAllowed,
        isSenderControlAllowed,
        shouldLogDenied,
        logger,
        runtimeSecrets: new EnvRuntimeSecretProvider(),
      },
      ops: () => runtime.ops,
      persistenceQueue: new AsyncTaskQueue(4, 5_000),
      runtimeSettings: () => settings,
    });
    const inbox = runtime.createInboundControlRepository();
    const unexpected = async (): Promise<never> => {
      throw new Error('Expected an ordinary inbound message');
    };
    const wiring = createChannelInboundUnpackWiring(
      {
        repository: () => inbox,
        worker: () => ({
          controlRepository: inbox,
          handoff: unexpected,
          control: unexpected,
          reclaim: async () => {},
          warn: (message) => logger.warn(message),
        }),
      },
      inbound.inboundPersistence,
    );
    const scope = {
      appId,
      providerId: 'telegram',
      connectionId: 'thread-sender-telegram',
    };
    const connection = wiring.bind(scope, [providerAccountId]);
    const { codec } = await createInboundWireFixture('telegram', {
      appId,
      providerAccountId,
      onMessage: unexpected,
      onChatMetadata: inbound.onChatMetadata,
    });
    // Save provider updates before the shared worker decodes and admits them.
    const deliver = async (
      id: number,
      sender: number,
      content: string,
      replyTo?: number,
    ) => {
      const classified = codec.classify(
        {
          update_id: id,
          message: {
            message_id: id,
            chat: { id: -4200, type: 'supergroup', title: route.name },
            date: Math.floor(Date.now() / 1000),
            message_thread_id: Number(threadId),
            from: {
              id: sender,
              is_bot: false,
              first_name: sender === alice ? 'Alice' : 'Bob',
            },
            text: content,
            ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}),
          },
        },
        scope,
      );
      if (classified.outcome !== 'supported')
        throw new Error('Expected a supported Telegram message');
      return (await connection.save(classified.event)).outcome;
    };
    const replies = () =>
      channel.streaming.filter(({ options }) => options?.done).length;
    // How the runtime finished with a saved message: what consumed its input.
    const consumedBy = async (id: number) => {
      const [item] = await runtime.service.db
        .select({ consumedBy: liveAdmissionWorkItemsPostgres.consumedBy })
        .from(liveAdmissionWorkItemsPostgres)
        .where(like(liveAdmissionWorkItemsPostgres.messageId, `%:${id}`));
      return item?.consumedBy ?? null;
    };

    connection.start(codec);
    try {
      expect(await deliver(1, alice, 'Andy start a plan')).toBe('saved');
      await waitFor(() => replies() === 1, 'reply to the thread root');
      expect(presented).toHaveLength(1);

      // No runner is alive: the other sender's follow-up starts nothing.
      expect(await deliver(2, bob, 'yes, continue with that', 1)).toBe('saved');
      await waitFor(
        async () => (await consumedBy(2)) !== null,
        'the follow-up from the other sender handled',
      );
      expect(presented).toHaveLength(1);
      expect(replies()).toBe(1);

      expect(await deliver(3, alice, 'and add a summary', 1)).toBe('saved');
      await waitFor(() => replies() === 2, 'reply to the allowed follow-up');
      expect(presented).toHaveLength(2);
      expect(presented[1]).toContain('and add a summary');

      // That runner is still alive. Follow-ups now land on the other worker,
      // which routes them to the running turn: the other sender's must not
      // reach it, and the allowed sender's does.
      workers[0]!.handle.stopAdmission();
      await workers[0]!.handle.admissionLoop?.done;
      workers.push(await startWorker('runtime-worker-thread-sender-b'));
      expect(await deliver(4, bob, 'also do the other thing', 1)).toBe('saved');
      await waitFor(
        async () => (await consumedBy(4)) === 'history',
        'the follow-up from the other sender handled while the runner is alive',
      );
      expect(await deliver(5, alice, 'and send it to me', 1)).toBe('saved');
      await waitFor(
        () => continued.length > 0,
        'the allowed follow-up delivered to the running turn',
      );
      expect(continued).toHaveLength(1);
      expect(continued[0]).toContain('and send it to me');
      expect(continued[0]).not.toContain('also do the other thing');

      // Internal completions carry a trusted admission decision, even though
      // their sender is not a person on the channel's allowlist.
      const task = await runtime.repositories.asyncTasks.createTask({
        id: 'thread-delegated-completion',
        appId,
        agentId: `agent:${folder}`,
        conversationId: chatJid,
        threadId,
        kind: 'delegated_agent',
        status: 'completed',
        admissionClass: 'task',
        authoritySnapshotJson: { toolName: 'AgentDelegation' },
        privateCorrelationJson: {
          providerAccountId,
          callableAgentFollowUp: { pendingAt: nowIso() },
        },
        leaseToken: 'thread-delegated-completion-lease',
        fencingVersion: 1,
        now: nowIso(),
      });
      expect(
        await deliverPendingCallableAgentFollowUp({
          task,
          repository: runtime.repositories.asyncTasks,
          messageRepository: runtime.ops,
        }),
      ).toBe(true);
      await waitFor(
        () => continued.length === 2,
        'the delegated completion delivered to the running turn',
      );
      expect(continued[1]).toContain('Task ID: thread-delegated-completion');
      expect(continued[1]).toContain('Delegated task completed.');
      expect(presented).toHaveLength(2);
      expect(replies()).toBe(2);
    } finally {
      await wiring.shutdown();
      releaseRunner();
      for (const worker of workers) {
        worker.handle.stopAdmission();
        worker.handle.stopRecovery();
        await worker.queue.shutdown(500);
        await worker.authority.shutdown();
      }
    }
  }, 60_000);
});
