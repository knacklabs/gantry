import fs from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { vi } from 'vitest';

import type { ChannelOpts } from '@core/channels/channel-provider.js';
import { AsyncTaskQueue } from '@core/app/bootstrap/async-task-queue.js';
import { createChannelPersistenceHandlers } from '@core/app/bootstrap/channel-persistence-handlers.js';
import type { ChannelWiringDeps } from '@core/app/bootstrap/channel-wiring-types.js';
import { buildLiveAdmissionProcessor } from '@core/app/bootstrap/live-execution.js';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import { quotePostgresIdentifier } from '@core/adapters/storage/postgres/storage-service.js';
import { ingestSlackMessage } from '@core/channels/slack/channel-message-ingest.js';
import {
  getTriggerPattern,
  RUNTIME_SETTINGS_PATH,
} from '@core/config/index.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import { settingsFromRevisionDocument } from '@core/config/settings/settings-revision-document.js';
import { renderRuntimeSettingsYaml } from '@core/config/settings/runtime-settings-renderer.js';
import { invalidateSenderAllowlistCache } from '@core/platform/sender-allowlist.js';
import { GroupQueue } from '@core/runtime/group-queue.js';
import { LiveTurnAuthority } from '@core/runtime/live-turn-authority.js';
import { createFakeChannelRuntime } from '../../harness/fake-channel.js';
import type { PostgresIntegrationRuntime } from '../../harness/postgres-integration-runtime.js';

/** Real Slack ingestion and runtime; only the provider and model are replaced. */
export async function createVerificationRuntimeProof(
  runtime: PostgresIntegrationRuntime,
  input: { appId: string; providerAccountId: string },
) {
  const originalSettings = fs.readFileSync(RUNTIME_SETTINGS_PATH, 'utf8');
  const prompts: string[] = [];
  let replyGate = Promise.resolve();
  const channel = createFakeChannelRuntime((jid) => jid.startsWith('sl:'), {
    supportsStreaming: true,
    sendStreamingChunk: async (_jid, _text, options) => ({
      externalMessageIds: [`verification-reply-${options?.generation ?? 1}`],
    }),
  });
  const queue = new GroupQueue({ maxMessageRuns: 1, maxRetries: 0 });
  const app = createRuntimeApp({
    queue,
    opsRepository: runtime.ops,
    ensureCredentialBinding: async () => ({ created: false }),
    runAgent: async (_group, message, onProcess, onOutput) => {
      prompts.push(message.prompt);
      await replyGate;
      onProcess(
        {
          pid: 0,
          kill: () => true,
          stdin: { end: () => undefined },
        } as unknown as ChildProcess,
        `verification-model-${prompts.length}`,
      );
      const result = {
        status: 'success' as const,
        result: `Verification answer ${prompts.length}.`,
      };
      await onOutput?.(result);
      return result;
    },
  });
  app.setChannelRuntime(channel.runtime);
  const workerId = `verification-proof-${runtime.schemaName}`;
  await runtime.repositories.workerCoordination.registerWorker({
    id: workerId,
    bootNonce: workerId,
  });
  const authority = new LiveTurnAuthority({
    leaseDeps: {
      liveTurns: runtime.repositories.liveTurns,
      coordination: runtime.repositories.workerCoordination,
      workerInstanceId: workerId,
    },
    slotCapacity: () => 1,
  });
  const processor = buildLiveAdmissionProcessor({
    appId: input.appId,
    inputRepository: runtime.repositories.liveTurns,
    liveTurnAuthority: authority,
    app,
    opsRepository: runtime.ops,
    executionAdapter: { id: 'anthropic:claude-agent-sdk' },
    messageFetchPageSize: 50,
    timezone: 'UTC',
    getTriggerPattern,
    enqueueMessageCheck: (jid) => queue.enqueueMessageCheck(jid),
    warn: () => undefined,
  });
  queue.setLiveTurnRunnerRegistrar((jid, hooks, routing) =>
    authority.registerLocalRunner(jid, hooks, routing),
  );
  queue.setProcessMessagesFn((jid, context) => processor(jid, context));
  const persistenceQueue = new AsyncTaskQueue(1, 16);
  const handlers = createChannelPersistenceHandlers({
    app,
    resolved: {
      appId: input.appId,
      getTriggerPattern,
      logger: { info() {}, warn() {}, debug() {}, error() {} },
    } as unknown as ChannelWiringDeps,
    ops: () => runtime.ops,
    persistenceQueue,
    runtimeSettings: () => ({}) as never,
  });
  let sequence = 0;
  return {
    replies: channel.streaming,
    pauseReply: () => {
      let release!: () => void;
      replyGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    prompts,
    refresh: async () => {
      const revision =
        await runtime.repositories.settingsRevisions.getLatestSettingsRevision(
          input.appId,
        );
      if (!revision) throw new Error('Verification settings are missing.');
      const settings = settingsFromRevisionDocument(revision.settingsDocument);
      const reconciled = await new SettingsDesiredStateService({
        appId: input.appId as never,
        ops: runtime.ops,
        repositories: runtime.repositories,
      }).reconcile(settings);
      if (reconciled.invalidReferences.length)
        throw new Error('Verification settings contain invalid references.');
      fs.writeFileSync(
        RUNTIME_SETTINGS_PATH,
        renderRuntimeSettingsYaml(settings),
      );
      invalidateSenderAllowlistCache();
      app.setConversationRoutesForTest(
        await runtime.ops.getAllConversationRoutes(),
      );
    },
    send: async (message: {
      channelId: string;
      sender: string;
      text: string;
    }) => {
      sequence += 1;
      // Preserve sub-second time so the event follows the newly issued code.
      const now = Date.now();
      await ingestSlackMessage({
        event: {
          channel: message.channelId,
          user: message.sender,
          text: message.text,
          ts: `${Math.floor(now / 1000)}.${String(now % 1000).padStart(3, '0')}${String(sequence).padStart(3, '0')}`,
        },
        opts: {
          providerAccountId: input.providerAccountId,
          onMessage: async (...args: Parameters<ChannelOpts['onMessage']>) => {
            await handlers.inboundPersistence.onMessage(...args);
          },
          onChatMetadata: handlers.onChatMetadata,
          conversationRoutes: () => app.getConversationRoutes(),
        },
        botUserId: 'UBOT',
        resolveChannelName: async () => 'verification',
        resolveUserName: async (id) => id ?? 'Unknown member',
        isLikelyGroupConversation: () => true,
        enrichMessage: async (_jid, event) => ({
          text: event.text ?? '',
          attachments: [],
        }),
      });
      // End the tested input's batching window without waiting for wall time.
      await runtime.service.pool.query(
        `UPDATE ${quotePostgresIdentifier(runtime.schemaName)}.live_admission_work_items
         SET defer_until = clock_timestamp()
         WHERE state = 'deferred' AND deferred_reason = 'quiet_window'`,
      );
      const waiting =
        await runtime.repositories.liveTurns.listUnconsumedLiveAdmissionQueueJids(
          {
            appId: input.appId,
          },
        );
      for (const jid of waiting) queue.enqueueMessageCheck(jid);
      await replyGate;
      await vi.waitFor(
        async () => {
          const pending =
            await runtime.repositories.liveTurns.listUnconsumedLiveAdmissionQueueJids(
              {
                appId: input.appId,
              },
            );
          if (pending.length || waiting.some((jid) => queue.isGroupActive(jid)))
            throw new Error(
              'Verification message has not finished processing.',
            );
        },
        { timeout: 15_000, interval: 50 },
      );
    },
    close: async () => {
      try {
        await authority.shutdown();
      } finally {
        try {
          await queue.shutdown(500);
        } finally {
          fs.writeFileSync(RUNTIME_SETTINGS_PATH, originalSettings);
          invalidateSenderAllowlistCache();
        }
      }
    },
  };
}
