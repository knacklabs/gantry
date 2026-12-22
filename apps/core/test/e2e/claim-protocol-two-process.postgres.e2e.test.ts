import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import * as pgSchema from '@core/adapters/storage/postgres/schema/index.js';
import { _setRuntimeStorageForTest as setHarnessRuntimeStorage } from '@core/adapters/storage/postgres/runtime-store.js';
import type { AgentExecutionAdapter } from '@core/application/agent-execution/agent-execution-adapter.js';
import { resolveSelectedSkillProjection } from '@core/application/skills/selected-skill-projection.js';
import { RUNTIME_EVENT_TYPES } from '@core/domain/events/runtime-event-types.js';
import type { JobUpsertInput } from '@core/domain/repositories/ops-repo.js';
import type { AppId } from '@core/domain/app/app.js';
import type { ConversationRoute } from '@core/domain/types.js';
import { processBrowserIpcRequest } from '@core/runtime/ipc-browser-handler.js';
import { validateAgentToolRuntimeRules } from '@core/application/agents/agent-tool-runtime-rules.js';
import { nowIso } from '@core/shared/time/datetime.js';
import { quotePostgresIdentifier } from '@core/adapters/storage/postgres/storage-service.js';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import {
  buildLiveAdmissionProcessor,
  startLiveExecutionServices,
} from '@core/app/bootstrap/live-execution.js';
import { routeScopeActiveLiveTurnAdmissionFromInput } from '@core/app/bootstrap/live-recovery-coordinator.js';
import {
  isSessionMessageReceived,
  parseSessionSseEvent,
} from '../../../../packages/sdk/src/session-events.js';
import type { RunnerControlContinuationInput } from '@core/runtime/runner-control-port.js';
import { GroupQueue } from '@core/runtime/group-queue.js';
import { LiveTurnAuthority } from '@core/runtime/live-turn-authority.js';
import type { MessageLoopDeps } from '@core/runtime/message-loop.js';
import type { ChildProcess } from 'node:child_process';
import { agentIdForFolder } from '@core/domain/agent/agent-folder-id.js';
import { createChannelPersistenceHandlers } from '@core/app/bootstrap/channel-persistence-handlers.js';
import type { ChannelWiringDeps } from '@core/app/bootstrap/channel-wiring-types.js';
import {
  PostgresLiveAdmissionNotifier,
  PostgresLiveAdmissionWakeupSource,
} from '@core/adapters/storage/postgres/live-admission-notify.postgres.js';
import { PostgresRuntimeRepositoryBundle } from '@core/adapters/storage/postgres/schema/canonical-ops-repo.postgres.js';
import { _setRuntimeStorageForTest as setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { TeamsChannel } from '@core/channels/teams/index.js';
import { getTriggerPattern } from '@core/config/index.js';
import { createFakeChannelRuntime } from '../harness/fake-channel.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// The quiet-window test's sender may use session commands.
vi.mock('@core/platform/sender-allowlist.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@core/platform/sender-allowlist.js')>();
  return {
    ...actual,
    loadSenderAllowlist: (
      settingsPathOverride?: string,
    ): ReturnType<typeof actual.loadSenderAllowlist> => {
      if (settingsPathOverride !== undefined)
        return actual.loadSenderAllowlist(settingsPathOverride);
      // importOriginal retains the early config graph across resetModules.
      const runtimeHome = process.env.GANTRY_HOME;
      if (!runtimeHome) throw new Error('Expected a temporary GANTRY_HOME');
      return actual.loadSenderAllowlist(
        path.join(runtimeHome, 'settings.yaml'),
      );
    },
    isSenderControlAllowed: (
      ...args: Parameters<typeof actual.isSenderControlAllowed>
    ) => args[1] === 'quiet-admin' || actual.isSenderControlAllowed(...args),
  };
});

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../../..');
const tsxBin = path.join(repoRoot, 'node_modules/.bin/tsx');
const workerScript = path.join(here, 'fixtures', 'worker-claim-process.ts');

interface WorkerOutcome {
  marker: 'CHAOS_WORKER';
  workerInstanceId?: string;
  claimed?: boolean;
  fencingVersion?: number;
  completed?: boolean;
  error?: string;
}

/**
 * Spawn the worker fixture as a real, separate OS process. Returns the parsed
 * single-line JSON outcome (plus raw output for diagnostics).
 */
function spawnWorker(env: Record<string, string>): Promise<{
  outcome: WorkerOutcome | null;
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(tsxBin, [workerScript], {
      cwd: repoRoot,
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      const line = stdout
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .reverse()
        .find((l) => l.includes('"marker":"CHAOS_WORKER"'));
      let outcome: WorkerOutcome | null = null;
      if (line) {
        try {
          outcome = JSON.parse(line) as WorkerOutcome;
        } catch {
          outcome = null;
        }
      }
      resolve({ outcome, code, stdout, stderr });
    });
  });
}

function makeJob(id: string): JobUpsertInput {
  const now = nowIso();
  return {
    id,
    name: `Job ${id}`,
    prompt: 'Two-process claim e2e',
    schedule_type: 'manual',
    schedule_value: '',
    status: 'active',
    session_id: null,
    thread_id: null,
    execution_context: {
      conversationJid: 'tg:two-process-claim',
      threadId: null,
      workspaceKey: 'scheduler_agent',
      sessionId: null,
    },
    workspace_key: 'scheduler_agent',
    created_by: 'human',
    created_at: now,
    updated_at: now,
    next_run: null,
    silent: true,
    timeout_ms: 30_000,
    max_retries: 1,
    retry_backoff_ms: 1,
  } satisfies JobUpsertInput;
}

maybeDescribe('two-process worker claim protocol (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  const jobId = 'job-two-process-claim';
  const runId = 'run-two-process-claim';

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'two_proc_claim',
    });
    // Two separate worker instances compete for one run.
    await runtime.repositories.workerCoordination.registerWorker({
      id: 'proc-worker-a',
      bootNonce: 'nonce-a',
    });
    await runtime.repositories.workerCoordination.registerWorker({
      id: 'proc-worker-b',
      bootNonce: 'nonce-b',
    });
    // Seed only the runnable job. The run row itself is created transactionally
    // by the winning worker's claimDueJobRunStart (the production scheduler claim
    // path), so the run never exists without a confirmed claim.
    await runtime.ops.upsertJob(makeJob(jobId));
  }, 60_000);

  afterAll(async () => {
    await runtime?.cleanup();
  });

  it(
    'two separate OS worker processes race the claim; exactly one wins and ' +
      'durably completes the run',
    async () => {
      const databaseUrl = process.env.GANTRY_TEST_DATABASE_URL ?? '';
      const schema = runtime.schemaName;
      // Shared wall-clock barrier so both processes attempt the claim in the same
      // window when timing permits — giving genuine concurrent-claim coverage on
      // top of the protocol's own guarantee. Correctness does NOT depend on the
      // barrier: claimDueJobRunStart refuses the loser whether it arrives while
      // the winner's lease is active (claimed-elsewhere) or after the winner
      // finished (terminal run row), so the assertions hold at any interleaving.
      const startAtMs = String(Date.now() + 1_500);

      const baseEnv = {
        GANTRY_TEST_DATABASE_URL: databaseUrl,
        CHAOS_SCHEMA: schema,
        CHAOS_RUN_ID: runId,
        CHAOS_JOB_ID: jobId,
        CHAOS_START_AT_MS: startAtMs,
      };

      const [a, b] = await Promise.all([
        spawnWorker({ ...baseEnv, CHAOS_WORKER_INSTANCE_ID: 'proc-worker-a' }),
        spawnWorker({ ...baseEnv, CHAOS_WORKER_INSTANCE_ID: 'proc-worker-b' }),
      ]);

      // Both processes exited cleanly with a parseable outcome.
      expect(a.code, `worker A stderr:\n${a.stderr}`).toBe(0);
      expect(b.code, `worker B stderr:\n${b.stderr}`).toBe(0);
      expect(a.outcome, `worker A stdout:\n${a.stdout}`).not.toBeNull();
      expect(b.outcome, `worker B stdout:\n${b.stdout}`).not.toBeNull();
      expect(a.outcome?.error).toBeUndefined();
      expect(b.outcome?.error).toBeUndefined();

      // Exactly one process claimed the run; the other was refused.
      const claims = [a.outcome, b.outcome].filter((o) => o?.claimed === true);
      const refusals = [a.outcome, b.outcome].filter(
        (o) => o?.claimed === false,
      );
      expect(claims).toHaveLength(1);
      expect(refusals).toHaveLength(1);

      // The winner held fencing version 1 (first claim on a fresh run) and the
      // lease-fenced terminal write succeeded.
      expect(claims[0]?.fencingVersion).toBe(1);
      expect(claims[0]?.completed).toBe(true);

      // Terminal state is DURABLY visible from the parent process: the run row is
      // `completed` and stamped by the winning worker.
      const finalRun = await runtime.ops.getJobRunById(runId);
      expect(finalRun?.status).toBe('completed');
      expect(finalRun?.result_summary).toBe(
        `completed by ${claims[0]?.workerInstanceId}`,
      );

      // The active lease is settled — no live lease lingers after completion.
      const activeLease =
        await runtime.repositories.workerCoordination.getActiveRunLease({
          runId,
        });
      expect(activeLease).toBeNull();
    },
    60_000,
  );
});

maybeDescribe(
  'no message is lost or given twice across two workers (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    const chatJid = 'tg:two-process-input';
    const appId = 'default';

    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'two_proc_input',
      });
    }, 60_000);

    afterAll(async () => {
      await runtime?.cleanup();
    });

    it('delivers each saved message once in receive order, including one saved after the first take', async () => {
      // Real admission supplies the canonical message ID and provider account used by the reader.
      const save = async (id: string, conversationId = chatJid) => {
        const result = await runtime.ops.storeMessageWithLiveAdmission(
          {
            id,
            chat_jid: conversationId,
            provider: 'telegram',
            sender: 'user-two-process',
            sender_name: 'User',
            content: id,
            timestamp: nowIso(),
            is_from_me: false,
            is_bot_message: false,
            external_message_id: id,
          },
          { appId },
        );
        expect(result?.outcome).toBe('enqueued');
        if (!result || result.outcome === 'overloaded')
          throw new Error('Expected a saved admission item');
        return result.item;
      };
      const firstSaved = await save('message:first');
      const secondSaved = await save('message:second');
      const scope = {
        appId: firstSaved.appId,
        conversationId: firstSaved.conversationId,
        threadId: firstSaved.threadId,
        agentId: firstSaved.agentId,
        providerAccountId: firstSaved.providerAccountId,
      };

      const script = `
      (async () => {
        const { PostgresStorageService } = await import(${JSON.stringify(path.join(repoRoot, 'apps/core/src/adapters/storage/postgres/storage-service.ts'))});
        const { PostgresLiveTurnRepository } = await import(${JSON.stringify(path.join(repoRoot, 'apps/core/src/adapters/storage/postgres/repositories/live-turn-repository.postgres.ts'))});
        const { PostgresCanonicalMessageRepository } = await import(${JSON.stringify(path.join(repoRoot, 'apps/core/src/adapters/storage/postgres/repositories/canonical-message-repository.postgres.ts'))});
        const service = new PostgresStorageService(process.env.GANTRY_TEST_DATABASE_URL, process.env.INPUT_SCHEMA);
        try {
          const scope = ${JSON.stringify(scope)};
          const items = await new PostgresLiveTurnRepository(service.db).takeInput({ scope, limit: 2, consumedBy: process.env.INPUT_CONSUMER });
          const messages = await new PostgresCanonicalMessageRepository(service.db).getMessagesByIds(scope, items.map(item => item.messageId));
          process.stdout.write(JSON.stringify({ items: items.map(item => item.id), messages: messages.map(message => message.id) }) + '\\n');
        } finally {
          await service.close();
        }
      })().catch(error => { process.stderr.write(String(error)); process.exitCode = 1; });
    `;
      const runWorker = (
        consumer: string,
      ): Promise<{ items: string[]; messages: string[] }> =>
        new Promise((resolve, reject) => {
          const child = spawn(tsxBin, ['-e', script], {
            cwd: repoRoot,
            env: {
              ...process.env,
              INPUT_SCHEMA: runtime.schemaName,
              INPUT_CONSUMER: consumer,
            },
          });
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (chunk) => {
            stdout += String(chunk);
          });
          child.stderr.on('data', (chunk) => {
            stderr += String(chunk);
          });
          child.on('error', reject);
          child.on('close', (code) => {
            if (code !== 0) return reject(new Error(stderr));
            try {
              resolve(
                JSON.parse(stdout.trim()) as {
                  items: string[];
                  messages: string[];
                },
              );
            } catch {
              reject(new Error(`Invalid worker result: ${stdout} ${stderr}`));
            }
          });
        });

      const [first, second] = await Promise.all([
        runWorker('turn:first-worker'),
        runWorker('turn:second-worker'),
      ]);
      expect([...first.items, ...second.items].sort()).toEqual(
        [firstSaved.id, secondSaved.id].sort(),
      );
      expect([...first.messages, ...second.messages].sort()).toEqual(
        [firstSaved.messageId, secondSaved.messageId].sort(),
      );

      const lateSaved = await save('message:late');
      expect(await runWorker('turn:late-worker')).toEqual({
        items: [lateSaved.id],
        messages: [lateSaved.messageId],
      });
      expect(await runWorker('turn:empty-worker')).toEqual({
        items: [],
        messages: [],
      });
      expect(
        (
          await runtime.ops.getMessagesByIds(scope, [
            secondSaved.messageId,
            firstSaved.messageId,
          ])
        ).map(({ id }) => id),
      ).toEqual(['message:second', 'message:first']);
      const foreignSaved = await save(
        'message:foreign',
        'tg:another-conversation',
      );
      expect(
        await runtime.ops.getMessagesByIds(scope, [foreignSaved.messageId]),
      ).toEqual([]);
      await runtime.repositories.liveTurns.consumeInputItem({
        id: foreignSaved.id,
        consumedBy: 'history',
      });
    }, 60_000);

    it('Acknowledges only the accepted follow-up and retries unread input once after a crash', async () => {
      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const { createAppChannel } = await import('@core/channels/app.js');
      const { liveUx } = await createAppChannel({
        onMessage: vi.fn(),
        onChatMetadata: vi.fn(),
        conversationRoutes: () => ({}),
      });
      const messageReceived = liveUx?.messageReceived;
      const appId = 'two-worker-follow-up';
      const jid = `app:${appId}:conversation`;
      const folder = 'two_worker_follow_up';
      const providerAccountId = `control:${appId}`;
      await runtime.control.ensureAppSession({
        appId,
        conversationId: 'conversation',
        chatJid: jid,
        workspaceFolder: folder,
      });
      const scope = {
        appId,
        conversationId: jid,
        threadId: null,
        agentId: agentIdForFolder(folder),
        providerAccountId,
      };
      const route: ConversationRoute = {
        name: 'Two worker follow-up',
        folder,
        providerAccountId,
        trigger: 'Andy',
        added_at: nowIso(),
        requiresTrigger: false,
        conversationKind: 'dm',
        agentConfig: { model: 'opus' },
      };
      let startedFirst: () => void = () => undefined;
      let releaseFirst: () => void = () => undefined;
      const firstStarted = new Promise<void>((resolve) => {
        startedFirst = resolve;
      });
      const firstCanFinish = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const presented: string[] = [];
      const continued: RunnerControlContinuationInput[] = [];
      const channel = createFakeChannelRuntime(
        (candidate) => candidate === jid,
      );
      const workers = await Promise.all(
        ['a', 'b'].map(async (label) => {
          const workerInstanceId = `runtime-worker-${label}`;
          await runtime.repositories.workerCoordination.registerWorker({
            id: workerInstanceId,
            bootNonce: workerInstanceId,
          });
          const queue = new GroupQueue({
            maxMessageRuns: 1,
            maxJobRuns: 1,
            maxRetries: 1,
            baseRetryMs: 25,
            runnerControlPort: {
              writeContinuationInput: (input) => {
                // The runner exits with its inbox unread. Only a fresh prompt
                // counts as presenting this input to the model.
                continued.push(input);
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
              if (presented.length === 1) {
                startedFirst();
                await firstCanFinish;
                return { status: 'error', error: 'runner failed before reply' };
              }
              const result = {
                status: 'success' as const,
                result: 'The turn completed.',
              };
              await onOutput?.(result);
              return result;
            },
          });
          app.setChannelRuntime(channel.runtime);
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
            messageReceived,
            getTriggerPattern,
            inputRepository: runtime.repositories.liveTurns,
            liveTurnAuthority: authority,
            app,
            opsRepository: runtime.ops,
            executionAdapter: { id: 'anthropic:claude-agent-sdk' },
            messageFetchPageSize: 50,
            timezone: 'UTC',
            enqueueMessageCheck: (queueJid) => {
              queue.enqueueMessageCheck(queueJid);
            },
            warn: () => undefined,
          });
          queue.setProcessMessagesFn((queueJid) => processor(queueJid));
          const messageLoopDeps: MessageLoopDeps = {
            appId,
            inputRepository: runtime.repositories.liveTurns,
            getConversationRoutes: app.getConversationRoutes,
            hasChannel: channel.runtime.hasChannel,
            setTyping: channel.runtime.setTyping,
            sendProgressUpdate: channel.runtime.sendProgressUpdate,
            queue,
            opsRepository: runtime.ops,
          };
          return { app, queue, authority, leaseDeps, messageLoopDeps };
        }),
      );
      const handles: Array<ReturnType<typeof startLiveExecutionServices>> = [];
      const start = (worker: (typeof workers)[number]) => {
        handles.push(
          startLiveExecutionServices({
            appId,
            app: worker.app,
            liveTurnAuthority: worker.authority,
            liveTurnLeaseDeps: worker.leaseDeps,
            messageLoopDeps: worker.messageLoopDeps,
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
          }),
        );
      };
      try {
        await workers[0]!.app.registerGroup(jid, route);
        await workers[1]!.app.registerGroup(jid, route);
        start(workers[0]!);
        const save = async (id: string, content: string) => {
          const admitted = await runtime.ops.storeMessageWithLiveAdmission(
            {
              id,
              external_message_id: 'native-' + id,
              chat_jid: jid,
              provider: 'app',
              providerAccountId,
              sender: 'person',
              content,
              timestamp: nowIso(),
              is_from_me: false,
              is_bot_message: false,
            },
            { appId, agentId: scope.agentId },
          );
          expect(admitted?.outcome).toBe('enqueued');
          if (!admitted || admitted.outcome === 'overloaded')
            throw new Error('Admission failed');
          return admitted.item;
        };
        const first = await save(
          'message:worker-active-first',
          'first request',
        );
        await waitForLiveE2e(
          () => presented.length === 1,
          'first runner input',
        );
        await firstStarted;
        handles[0]!.stopAdmission();
        await handles[0]!.admissionLoop?.done;
        const followUp = await save(
          'message:worker-active-follow-up',
          'follow-up request',
        );
        const ownerRunId = workers[0]!.authority.ownedRunId(first.queueJid);
        if (!ownerRunId) throw new Error('Missing running agent');
        const turn =
          await runtime.repositories.liveTurns.findActiveLiveTurnByRunId({
            runId: ownerRunId,
          });
        if (!turn) throw new Error('Missing live turn');
        const receipts = async () =>
          (
            await runtime.repositories.runtimeEvents.listRuntimeEvents({
              appId: appId as AppId,
            })
          ).filter((event) => event.eventType === 'session.message.received');
        // A worker with a stale owner must leave the message for the next poll.
        const addReaction = vi.fn();
        expect(
          await routeScopeActiveLiveTurnAdmissionFromInput({
            scope: turn,
            queueJid: followUp.queueJid,
            liveRunId: '',
            ownerTurnId: 'expired',
            ownerRunId,
            chatJid: jid,
            threadId: null,
            messageFetchPageSize: 50,
            timezone: 'UTC',
            inputRepository: runtime.repositories.liveTurns,
            getMessagesByIds: runtime.ops.getMessagesByIds.bind(runtime.ops),
            routeMessage: workers[1]!.authority.routeMessage.bind(
              workers[1]!.authority,
            ),
            messageReceived,
            addReaction,
          }),
        ).toBe('queued_capacity');
        expect(addReaction).not.toHaveBeenCalled();
        expect(await receipts()).toEqual([]);
        start(workers[1]!);
        await waitForLiveE2e(
          () => continued.length >= 1,
          'follow-up runner input',
        );
        await waitForLiveE2e(
          async () => (await receipts()).length > 0,
          'App receipt',
        );
        const received = await receipts();
        expect(received).toHaveLength(1);
        const saved = received[0]!;
        const event = parseSessionSseEvent({
          eventId: saved.eventId,
          eventType: saved.eventType,
          data: saved,
        });
        expect(isSessionMessageReceived(event)).toBe(true);
        expect(event.payload).toMatchObject({
          messageId: 'message:worker-active-follow-up',
          turnId: turn.id,
        });
        releaseFirst();
        const table = `${quotePostgresIdentifier(runtime.schemaName)}.${quotePostgresIdentifier('live_admission_work_items')}`;
        // The durable queue must resume without a manual wake-up.
        // Both workers race for the next turn. It may take both messages, or the
        // other worker may route one to it as a follow-up; a follow-up still
        // pending when that turn ends is left for the turn after.
        const retried = () => presented.slice(1);
        const takenByTurns = async () => {
          const { rows } = await runtime.service.pool.query<{
            consumed_by: string | null;
          }>(
            `SELECT consumed_by FROM ${table} WHERE committed_at IS NOT NULL AND id = ANY($1)`,
            [[first.id, followUp.id]],
          );
          return (
            rows.length === 2 &&
            rows.every((row) => row.consumed_by?.startsWith('turn:'))
          );
        };
        await waitForLiveE2e(
          async () =>
            retried().some((text) => text.includes('follow-up request')) &&
            channel.outbound.length === presented.length - 1 &&
            (await takenByTurns()),
          'reply after follow-up',
        );
        expect(presented[0]).toContain('first request');
        expect(
          retried().filter((prompt) => prompt.includes('first request')),
        ).toHaveLength(1);
        expect(
          retried().filter((text) => text.includes('follow-up request')),
        ).toHaveLength(1);
        expect(continued[0].text).toContain('follow-up request');
        expect(continued[0]).toMatchObject({
          renderedText: continued[0].text,
          messages: [
            {
              messageId: followUp.messageId,
              providerRef: 'native-message:worker-active-follow-up',
            },
          ],
        });
      } finally {
        releaseFirst();
        for (const handle of handles) {
          handle.stopAdmission();
          handle.stopRecovery();
        }
        await Promise.all(
          workers.map(async (worker) => {
            await worker.queue.shutdown(500);
            await worker.authority.shutdown();
          }),
        );
      }
    }, 60_000);

    it('only the main agent takes a mid-work correction and keeps one visible reply until idle', async () => {
      setRuntimeStorageForTest(runtime.storageRuntime);
      const jid = 'tg:visible-reply';
      const folder = 'visible_reply';
      const admission = await runtime.ops.storeMessageWithLiveAdmission(
        {
          id: 'message:visible-reply',
          chat_jid: jid,
          provider: 'telegram',
          sender: 'person',
          content: 'Check the build',
          timestamp: nowIso(),
          is_from_me: false,
          is_bot_message: false,
        },
        { appId, agentId: agentIdForFolder(folder) },
      );
      if (!admission || admission.outcome === 'overloaded')
        throw new Error('Expected a saved admission item');
      const { queueJid, providerAccountId, id } = admission.item;
      await runtime.service.pool.query(
        `UPDATE ${quotePostgresIdentifier(runtime.schemaName)}.live_admission_work_items
         SET defer_until = clock_timestamp() WHERE id = $1`,
        [id],
      );
      const inputs: string[] = [];
      const queue = new GroupQueue({
        maxMessageRuns: 1,
        maxJobRuns: 1,
        maxRetries: 0,
        baseRetryMs: 25,
        runnerControlPort: {
          writeContinuationInput: ({ text }) => inputs.push(text),
          writeCloseSignal: () => undefined,
        },
      });
      const channel = createFakeChannelRuntime(
        (candidate) => candidate === jid,
        {
          supportsStreaming: true,
        },
      );
      let typingBeforeSecondReply: boolean | undefined;
      // Replies are sent only when a turn completes, so the test waits on
      // what the runner emitted rather than on live chunks.
      let emittedFirstPart = false;
      let emittedSecondAnswer = false;
      const proc = { pid: 0, kill: () => true } as unknown as ChildProcess;
      const app = createRuntimeApp({
        queue,
        opsRepository: runtime.ops,
        ensureCredentialBinding: async () => ({ created: false }),
        runAgent: async (_group, _input, onProcess, onOutput) => {
          onProcess(proc, 'interactive');
          await onOutput?.({ status: 'success', result: 'Checked build.' });
          emittedFirstPart = true;
          await waitForLiveE2e(() => inputs.length === 1, 'mid-work input');
          await onOutput?.({
            status: 'success',
            result: inputs[0] ?? null,
            newTextSegment: true,
          });
          await onOutput?.({ status: 'success', result: null });
          await waitForLiveE2e(() => inputs.length === 2, 'idle input');
          typingBeforeSecondReply = channel.typing.at(-1)?.isTyping;
          await onOutput?.({ status: 'success', result: inputs[1] ?? null });
          emittedSecondAnswer = true;
          await waitForLiveE2e(() => inputs.length === 3, 'late correction');
          await onOutput?.({
            status: 'success',
            result: null,
            continuedByFollowup: true,
            followupReplyTarget: { messageId: 'late', providerRef: '312' },
          });
          await onOutput?.({ status: 'success', result: 'Corrected logs.' });
          return { status: 'success', result: null };
        },
      });
      app.setChannelRuntime(channel.runtime);
      await app.registerGroup(jid, {
        name: 'Visible reply',
        folder,
        providerAccountId: providerAccountId ?? undefined,
        trigger: 'Andy',
        added_at: nowIso(),
        requiresTrigger: false,
        conversationKind: 'dm',
        agentConfig: { model: 'opus' },
      });
      queue.setProcessMessagesFn((key) => app.processGroupMessages(key));
      try {
        let accepted: boolean | undefined;
        queue.enqueueTask(queueJid, 'scheduled', async () => {
          queue.registerProcess(queueJid, proc, 'scheduled', folder);
          accepted = queue.sendMessage(queueJid, 'Private correction');
        });
        await waitForLiveE2e(() => accepted !== undefined, 'scheduled run');
        expect(accepted).toBe(false);
        expect(queue.enqueueMessageCheck(queueJid)).toBe(true);
        await waitForLiveE2e(
          () => emittedFirstPart,
          'the first part of the answer',
        );
        expect(queue.sendMessage(queueJid, 'Check staging too.')).toBe(true);
        await waitForLiveE2e(
          () => channel.progress.some((p) => p.text === 'Done.'),
          'the first completed reply',
        );
        expect(channel.typing.at(-1)?.isTyping).toBe(false);
        expect(queue.sendMessage(queueJid, 'Show the logs.')).toBe(true);
        await waitForLiveE2e(
          () => emittedSecondAnswer,
          'second answer in progress',
        );
        expect(queue.sendMessage(queueJid, 'Use staging logs.')).toBe(true);
        await waitForLiveE2e(
          () => !queue.isGroupActive(queueJid),
          'the corrected reply and the next reply',
        );
        expect(inputs).toEqual([
          'Check staging too.',
          'Show the logs.',
          'Use staging logs.',
        ]);
        expect(
          channel.streaming.filter((c) => c.options?.replyTo),
        ).toMatchObject([
          {
            text: 'Corrected logs.',
            options: { replyTo: { messageId: 'late', providerRef: '312' } },
          },
        ]);
        const [first, second, third] = channel.streaming
          .filter((c) => c.options?.done)
          .map((c) => c.options?.generation);
        expect(first).toEqual(expect.any(Number));
        expect(second).toBeGreaterThan(first!);
        expect(third).toBeGreaterThan(second!);
        expect(typingBeforeSecondReply).toBe(true);
        expect(
          channel.progress
            .filter((p) => p.text === 'Done.')
            .map((p) => p.options?.generation),
        ).toEqual([first, second, third]);
        // One whole chunk per turn; the mid-work answer joins the first part.
        expect(
          channel.streaming.map((c) => [
            c.text,
            c.options?.generation,
            c.options?.done,
          ]),
        ).toEqual([
          ['Checked build.Check staging too.', first, true],
          ['Show the logs.', second, true],
          ['Corrected logs.', third, true],
        ]);
      } finally {
        await queue.shutdown(500);
      }
    }, 60_000);

    it('delivers complete replies to two threads of one chat answering at once', async () => {
      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const jid = 'teams:19:two-threads@thread.v2';
      const folder = 'two_thread_replies';
      await runtime.control.ensureAppSession({
        appId,
        conversationId: 'two-threads',
        chatJid: jid,
        workspaceFolder: folder,
      });
      // A real channel streaming path: its stream guard decides what reaches the chat.
      const cards = new Map<string, string>();
      const cardText = (card: unknown) =>
        (card as { body: Array<{ text: string }> }).body[0]!.text;
      const teams = new TeamsChannel(
        { clientId: 'client', clientSecret: 'secret', tenantId: 'tenant' },
        {} as never,
        {
          start: async () => undefined,
          stop: async () => undefined,
          sendMessage: async () => ({ externalMessageId: 'unused' }),
          sendAdaptiveCard: async ({ card }) => {
            const id = `card-${cards.size + 1}`;
            cards.set(id, cardText(card));
            return { externalMessageId: id };
          },
          updateAdaptiveCard: async ({ messageId, card }) => {
            cards.set(messageId, cardText(card));
            return {};
          },
        },
      );
      await teams.connect();
      let alphaStreamed: () => void = () => undefined;
      let betaStreamed: () => void = () => undefined;
      const alphaStarted = new Promise<void>((resolve) => {
        alphaStreamed = resolve;
      });
      const betaFinished = new Promise<void>((resolve) => {
        betaStreamed = resolve;
      });
      const app = createRuntimeApp({
        opsRepository: runtime.ops,
        ensureCredentialBinding: async () => ({ created: false }),
        runAgent: async (_group, input, _onProcess, onOutput) => {
          if (input.prompt.includes('beta question')) {
            await onOutput?.({ status: 'success', result: 'Beta reply.' });
            betaStreamed();
            return { status: 'success', result: null };
          }
          await onOutput?.({ status: 'success', result: 'Alpha part one.' });
          alphaStreamed();
          await betaFinished;
          await onOutput?.({ status: 'success', result: ' Alpha part two.' });
          return { status: 'success', result: null };
        },
      });
      app.setChannelRuntime({
        ...createFakeChannelRuntime((candidate) => candidate === jid).runtime,
        supportsStreaming: () => true,
        sendStreamingChunk: (chatJid, text, options) =>
          teams.sendStreamingChunk(chatJid, text, options),
        resetStreaming: (chatJid, options) =>
          teams.resetStreaming(chatJid, options),
      });
      await app.registerGroup(jid, {
        name: 'Two thread replies',
        folder,
        providerAccountId: 'channel-providerAccount:default:teams',
        trigger: 'Andy',
        added_at: nowIso(),
        requiresTrigger: false,
        conversationKind: 'group',
        agentConfig: { model: 'opus' },
      });
      const save = async (threadId: string, content: string) => {
        const result = await runtime.ops.storeMessageWithLiveAdmission(
          {
            id: `message:${threadId}`,
            chat_jid: jid,
            provider: 'teams',
            sender: 'user-two-threads',
            sender_name: 'User',
            content,
            thread_id: threadId,
            timestamp: nowIso(),
            is_from_me: false,
            is_bot_message: false,
          },
          { appId, agentId: agentIdForFolder(folder) },
        );
        if (!result || result.outcome === 'overloaded')
          throw new Error('Expected a saved admission item');
        return result.item;
      };
      const alpha = await save('thread-alpha', 'alpha question');
      const beta = await save('thread-beta', 'beta question');
      // End both quiet windows through the database clock, so each thread's
      // turn takes its message now.
      await runtime.service.pool.query(
        `UPDATE ${quotePostgresIdentifier(runtime.schemaName)}.live_admission_work_items
         SET defer_until = clock_timestamp() WHERE id = ANY($1)`,
        [[alpha.id, beta.id]],
      );

      const alphaTurn = app.processGroupMessages(alpha.queueJid, {
        existingRunId: 'run:thread-alpha',
      });
      await alphaStarted;
      await expect(
        app.processGroupMessages(beta.queueJid, {
          existingRunId: 'run:thread-beta',
        }),
      ).resolves.toBe(true);
      await expect(alphaTurn).resolves.toBe(true);

      expect([...cards.values()].sort()).toEqual([
        'Alpha part one. Alpha part two.',
        'Beta reply.',
      ]);
    }, 60_000);
  },
);

interface LiveTempRuntime {
  root: string;
  runtimeHome: string;
  dataDir: string;
  agentRoot: string;
  groupDir: string;
  workspaceIpcDir: string;
  runnerDistDir: string;
  runnerPath: string;
  recordPath: string;
}

const liveTempRuntimes: LiveTempRuntime[] = [];

function makeLiveTempRuntime(folder: string): LiveTempRuntime {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gantry-live-e2e-'));
  const runtimeHome = path.join(root, 'home');
  const dataDir = path.join(root, 'data');
  const agentRoot = path.join(runtimeHome, 'agents');
  const groupDir = path.join(agentRoot, folder);
  const workspaceIpcDir = path.join(dataDir, 'ipc', folder);
  const runnerDistDir = path.join(root, 'dist', 'runner');
  const runnerPath = path.join(runnerDistDir, 'live-e2e-runner.cjs');
  const recordPath = path.join(root, 'child-record.json');
  fs.mkdirSync(path.join(runnerDistDir, 'mcp'), { recursive: true });
  fs.writeFileSync(path.join(runnerDistDir, 'mcp', 'stdio.js'), '');
  const temp = {
    root,
    runtimeHome,
    dataDir,
    agentRoot,
    groupDir,
    workspaceIpcDir,
    runnerDistDir,
    runnerPath,
    recordPath,
  };
  liveTempRuntimes.push(temp);
  return temp;
}

/**
 * With `stayAlive`, the child behaves like a real live runner after its first
 * answer: it reports the turn idle, answers each follow-up the host writes to
 * its IPC input directory (logging the follow-up text to
 * `continuationsPath(temp)`), and exits on the host's close signal.
 */
function writeLiveDeterministicRunner(
  temp: LiveTempRuntime,
  options: {
    stayAlive?: boolean;
    pauseAfterFirstFollowup?: boolean;
  } = {},
): void {
  fs.writeFileSync(
    temp.runnerPath,
    `
const fs = require('node:fs');
const path = require('node:path');

const emit = (output) => {
  console.log('---GANTRY_OUTPUT_START---');
  console.log(JSON.stringify({ ...output, newSessionId: 'live-e2e-session' }));
  console.log('---GANTRY_OUTPUT_END---');
};

let stdin = '';
process.stdin.on('data', (chunk) => {
  stdin += chunk.toString();
});
process.stdin.on('end', () => {
  const input = JSON.parse(stdin);
  const priorSpawns = fs.existsSync(${JSON.stringify(spawnsPath(temp))})
    ? fs.readFileSync(${JSON.stringify(spawnsPath(temp))}, 'utf-8').split('\\n').filter(Boolean).length
    : 0;
  fs.appendFileSync(${JSON.stringify(spawnsPath(temp))}, 'spawn\\n');
  fs.writeFileSync(
    ${JSON.stringify(temp.recordPath)},
    JSON.stringify({
      input,
      env: {
        groupDir: process.env.GANTRY_WORKSPACE_GROUP_DIR,
        ipcDir: process.env.GANTRY_IPC_DIR,
        inputDir: process.env.GANTRY_IPC_INPUT_DIR,
        authTokenPresent: Boolean(process.env.GANTRY_IPC_AUTH_TOKEN),
      },
    }, null, 2),
  );
  emit({ status: 'success', result: 'live e2e child saw: ' + input.prompt });
  if (!${JSON.stringify(options.stayAlive === true)}) return;
  emit({ status: 'success', result: null });
  const inputDir = process.env.GANTRY_IPC_INPUT_DIR;
  fs.mkdirSync(inputDir, { recursive: true });
  let followupsRead = 0;
  const poll = setInterval(() => {
    const pauseAfterFirstFollowup = ${JSON.stringify(options.pauseAfterFirstFollowup === true)} && priorSpawns === 0;
    if (!pauseAfterFirstFollowup || followupsRead === 0) {
      const files = fs.readdirSync(inputDir).filter((f) => f.endsWith('.json')).sort();
      for (const file of files) {
        const filePath = path.join(inputDir, file);
        const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        fs.unlinkSync(filePath);
        fs.appendFileSync(
          ${JSON.stringify(continuationsPath(temp))},
          JSON.stringify(data.text) + '\\n',
        );
        if (typeof data.commandId === 'string') {
          emit({
            status: 'success',
            result: null,
            deliveredCommandIds: [data.commandId],
          });
        }
        emit({ status: 'success', result: 'live e2e child saw: ' + data.text });
        followupsRead += 1;
        emit({ status: 'success', result: null });
      }
    }
    const closePath = path.join(inputDir, '_close');
    if (fs.existsSync(closePath)) {
      fs.unlinkSync(closePath);
      clearInterval(poll);
    }
  }, 25);
});
`,
  );
}

function spawnsPath(temp: LiveTempRuntime): string {
  return path.join(temp.root, 'child-spawns.log');
}

function continuationsPath(temp: LiveTempRuntime): string {
  return path.join(temp.root, 'child-continuations.jsonl');
}

function readLines(filePath: string): string[] {
  return fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf-8').split('\n').filter(Boolean)
    : [];
}

/** Fakes only the host edges (credentials, prompt compile, model config) around the spawned child runner. */
function mockLiveRunnerHost(
  temp: LiveTempRuntime,
  schemaName: string,
  idleTimeoutMs = 5_000,
): void {
  vi.doMock('@core/config/index.js', async () => {
    const actual = await vi.importActual<
      typeof import('@core/config/index.js')
    >('@core/config/index.js');
    const settings = actual.createDefaultRuntimeSettings();
    const liveE2eHarness = ['anthropic', 'sdk'].join(
      '_',
    ) as typeof settings.agent.agentHarness;
    settings.storage.postgres.urlEnv = 'GANTRY_TEST_DATABASE_URL';
    settings.storage.postgres.schema = schemaName;
    settings.credentialBroker.mode = 'none';
    settings.agent.defaultModel = 'opus';
    settings.agent.agentHarness = liveE2eHarness;
    settings.runtime.queue.maxMessageRuns = 1;
    settings.runtime.queue.maxRetries = 0;
    settings.runtime.queue.baseRetryMs = 25;
    settings.runtime.sandbox.provider = 'direct';
    return {
      ...actual,
      AGENT_MAX_OUTPUT_SIZE: 1024 * 1024,
      AGENT_TIMEOUT: 5_000,
      DATA_DIR: temp.dataDir,
      AGENTS_DIR: temp.agentRoot,
      GANTRY_HOME: temp.runtimeHome,
      IDLE_TIMEOUT: idleTimeoutMs,
      PERMISSION_APPROVAL_TIMEOUT_MS: 5_000,
      STORAGE_POSTGRES_SCHEMA: schemaName,
      STORAGE_POSTGRES_URL: process.env.GANTRY_TEST_DATABASE_URL ?? '',
      STORAGE_POSTGRES_URL_ENV: 'GANTRY_TEST_DATABASE_URL',
      getEffectiveModelConfig: () => ({
        model: 'opus',
        source: 'test runtime default',
      }),
      getRuntimeSettingsForConfig: () => settings,
      getSelectedAgentHarness: () => liveE2eHarness,
    };
  });
  vi.doMock('@core/runtime/agent-spawn-host.js', () => ({
    getHostRuntimeCredentialEnv: async () => ({
      env: {},
      credentialProviders: {},
      brokerApplied: false,
      brokerProfile: 'none',
    }),
    prepareHostRuntimeContext: () => ({
      groupDir: temp.groupDir,
      workspaceIpcDir: temp.workspaceIpcDir,
      runnerDistDir: temp.runnerDistDir,
    }),
    withControls: (input: unknown) => input,
    createConfiguredRunTokenBudget: () => ({
      exceeded: false,
      enforce: (output: unknown) => output,
    }),
    getConfiguredProviderSessionMaxInputTokens: () => 150_000,
  }));
  vi.doMock('@core/application/agents/prompt-profile-service.js', () => {
    class MockPromptProfileService {
      async ensureAgentDefaults(): Promise<void> {}
      async compileSystemPrompt(): Promise<string> {
        return 'compiled live e2e prompt';
      }
    }
    return {
      PromptProfileService: MockPromptProfileService,
      promptProfileAgentIdForFolder: (agentFolder: string) =>
        `agent:${agentFolder}`,
      registerChannelPromptPresentationRenderer: vi.fn(),
      renderChannelPromptPresentationLine: vi.fn(() => undefined),
    };
  });
}

function liveRunnerExecutionAdapter(
  temp: LiveTempRuntime,
): AgentExecutionAdapter {
  return {
    id: 'anthropic:claude-agent-sdk',
    async prepare(input) {
      return {
        providerId: 'anthropic:claude-agent-sdk',
        runnerPath: temp.runnerPath,
        runnerArgs: [temp.runnerPath],
        runnerInputPatch: {
          modelCredentialEnv: { ...input.modelCredentialProjection.env },
        },
        env: {},
        protectedFilesystemPaths: [],
        runtimeDetails: ['executionProvider=anthropic:claude-agent-sdk'],
        cleanup: () => {},
      };
    },
  };
}

async function waitForLiveE2e(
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

async function removeLiveTempRuntime(temp: LiveTempRuntime): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(temp.root, { recursive: true, force: true });
      return;
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: string }).code)
          : '';
      if (code !== 'ENOTEMPTY' || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

async function seedBoundaryAgent(
  runtime: PostgresIntegrationRuntime,
  agentId: string,
): Promise<{
  appId: 'default';
  agentId: string;
  configVersionId: string;
  llmProfileId: string;
}> {
  const now = nowIso();
  const llmProfileId = `llm-profile:${agentId}`;
  const configVersionId = `agent-config:${agentId}:1`;
  await runtime.repositories.agents.saveAgent({
    id: agentId as never,
    appId: 'default' as never,
    name: agentId,
    status: 'active',
    currentConfigVersionId: configVersionId as never,
    createdAt: now as never,
    updatedAt: now as never,
  });
  await runtime.service.db
    .insert(pgSchema.llmProfilesPostgres)
    .values({
      id: llmProfileId,
      appId: 'default',
      purpose: 'chat',
      modelAlias: 'opus',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  await runtime.service.db
    .insert(pgSchema.agentConfigVersionsPostgres)
    .values({
      id: configVersionId,
      appId: 'default',
      agentId,
      version: 1,
      promptProfileRef: `prompt:${agentId}`,
      llmProfileId,
      toolIdsJson: '[]',
      skillIdsJson: '[]',
      permissionPolicyIdsJson: '[]',
      runtimeLimitsJson: '{}',
      createdAt: now,
    })
    .onConflictDoNothing();
  return { appId: 'default', agentId, configVersionId, llmProfileId };
}

async function seedBoundaryRun(
  runtime: PostgresIntegrationRuntime,
  input: { runId: string; agentId: string },
): Promise<void> {
  const seeded = await seedBoundaryAgent(runtime, input.agentId);
  const now = nowIso();
  await runtime.service.db
    .insert(pgSchema.agentRunsPostgres)
    .values({
      id: input.runId,
      appId: seeded.appId,
      agentId: seeded.agentId,
      configVersionId: seeded.configVersionId,
      llmProfileId: seeded.llmProfileId,
      executionProviderId: 'test:e2e',
      cause: 'e2e',
      status: 'running',
      permissionDecisionIdsJson: '[]',
      createdAt: now,
      startedAt: now,
    })
    .onConflictDoNothing();
}

maybeDescribe('live turn real runner (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  let queue:
    | {
        enqueueMessageCheck(groupJid: string): boolean;
        shutdown(ms: number): Promise<void>;
      }
    | undefined;
  let previousGantryHome: string | undefined;
  let previousDatabaseUrl: string | undefined;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'live_turn_real_runner',
    });
    const { _setRuntimeStorageForTest } =
      await import('@core/adapters/storage/postgres/runtime-store.js');
    _setRuntimeStorageForTest(runtime.storageRuntime);
  }, 60_000);

  afterAll(async () => {
    await queue?.shutdown(500);
    vi.doUnmock('@core/config/index.js');
    vi.doUnmock('@core/runtime/agent-spawn-host.js');
    vi.doUnmock('@core/application/agents/prompt-profile-service.js');
    vi.resetModules();
    if (previousGantryHome === undefined) delete process.env.GANTRY_HOME;
    else process.env.GANTRY_HOME = previousGantryHome;
    if (previousDatabaseUrl === undefined)
      delete process.env.GANTRY_DATABASE_URL;
    else process.env.GANTRY_DATABASE_URL = previousDatabaseUrl;
    await runtime?.cleanup();
    for (const temp of liveTempRuntimes.splice(0)) {
      await removeLiveTempRuntime(temp);
    }
  });

  it('processes one inbound message through the app queue and a spawned child runner', async () => {
    vi.resetModules();
    previousGantryHome = process.env.GANTRY_HOME;
    previousDatabaseUrl = process.env.GANTRY_DATABASE_URL;

    const folder = 'live_e2e_agent';
    const chatJid = 'tg:live-e2e-real-runner';
    const inboundText = 'please run the live e2e';
    const temp = makeLiveTempRuntime(folder);
    writeLiveDeterministicRunner(temp);
    process.env.GANTRY_HOME = temp.runtimeHome;
    process.env.GANTRY_DATABASE_URL = process.env.GANTRY_TEST_DATABASE_URL;

    mockLiveRunnerHost(temp, runtime.schemaName);

    const { _setRuntimeStorageForTest } =
      await import('@core/adapters/storage/postgres/runtime-store.js');
    _setRuntimeStorageForTest(runtime.storageRuntime);

    const { createRuntimeApp } =
      await import('@core/app/bootstrap/runtime-app.js');
    const { GroupQueue } = await import('@core/runtime/group-queue.js');
    const { createAgentExecutionAdapterRegistry } =
      await import('@core/application/agent-execution/agent-execution-adapter-registry.js');
    const { DirectRunnerSandboxProvider } =
      await import('@core/adapters/sandbox/runner-sandbox-provider.js');

    const executionAdapter = liveRunnerExecutionAdapter(temp);

    const messageQueue = new GroupQueue({
      maxMessageRuns: 1,
      maxJobRuns: 1,
      maxRetries: 0,
      baseRetryMs: 25,
    });
    queue = messageQueue;
    const fakeChannel = createFakeChannelRuntime((jid) => jid === chatJid);
    const app = createRuntimeApp({
      queue: messageQueue,
      opsRepository: runtime.ops,
      ensureCredentialBinding: async () => ({ created: false }),
      executionAdapter,
      executionAdapters: createAgentExecutionAdapterRegistry([
        executionAdapter,
      ]),
      runnerSandboxProvider: new DirectRunnerSandboxProvider(),
      publishRuntimeEvent: (event) =>
        runtime.storageRuntime.runtimeEvents.publish(event as never),
    });
    messageQueue.setProcessMessagesFn((groupJid) =>
      app.processGroupMessages(groupJid),
    );
    app.setChannelRuntime(fakeChannel.runtime);

    const route: ConversationRoute = {
      name: 'Live E2E Agent',
      folder,
      trigger: 'Andy',
      added_at: nowIso(),
      requiresTrigger: false,
      conversationKind: 'dm',
      agentConfig: { model: 'opus', timeout: 5_000 },
    };
    const inbound = {
      id: 'msg-live-e2e-real-runner',
      chat_jid: chatJid,
      provider: 'telegram',
      sender: 'user-live-e2e',
      sender_name: 'Live E2E User',
      content: inboundText,
      timestamp: nowIso(),
      is_from_me: false,
      is_bot_message: false,
      external_message_id: 'telegram-live-e2e-real-runner-1',
    };
    // End a saved message's quiet window through the database clock.
    const endQuietWindow = (id: string) =>
      runtime.service.pool.query(
        `UPDATE ${quotePostgresIdentifier(runtime.schemaName)}.live_admission_work_items
         SET defer_until = clock_timestamp() WHERE id = $1`,
        [id],
      );
    const admitted = await runtime.ops.storeMessageWithLiveAdmission(inbound, {
      appId: 'default',
      agentId: agentIdForFolder(folder),
    });
    expect(admitted?.outcome).toBe('enqueued');
    if (!admitted || admitted.outcome === 'overloaded')
      throw new Error('Admission failed');
    await app.registerGroup(chatJid, {
      ...route,
      providerAccountId: admitted.item.providerAccountId ?? undefined,
    });
    await endQuietWindow(admitted.item.id);

    expect(messageQueue.enqueueMessageCheck(admitted.item.queueJid)).toBe(true);

    await waitForLiveE2e(
      () =>
        fakeChannel.outbound.some((message) =>
          message.text.includes('live e2e child saw:'),
        ),
      'final outbound message',
    );

    const finalText = fakeChannel.outbound
      .map((message) => message.text)
      .join('\n');
    expect(finalText).toContain('live e2e child saw:');
    expect(finalText).toContain(inboundText);
    expect(
      await runtime.repositories.liveTurns.takeInput({
        scope: admitted.item,
        limit: 10,
        consumedBy: 'history',
      }),
    ).toEqual([]);

    const childRecord = JSON.parse(
      fs.readFileSync(temp.recordPath, 'utf-8'),
    ) as {
      input: Record<string, unknown>;
      env: Record<string, unknown>;
    };
    expect(childRecord.input).toEqual(
      expect.objectContaining({
        chatJid,
        compiledSystemPrompt: expect.stringMatching(
          /^compiled live e2e prompt\n\n## Gantry tools in this run\nAvailable: \S/,
        ),
        workspaceFolder: folder,
      }),
    );
    expect(childRecord.input.prompt).toEqual(
      expect.stringContaining(inboundText),
    );
    expect(childRecord.env).toEqual(
      expect.objectContaining({
        groupDir: temp.groupDir,
        ipcDir: temp.workspaceIpcDir,
        authTokenPresent: true,
      }),
    );
    expect(childRecord.input.modelCredentialEnv).toEqual({});

    const routes = await runtime.ops.getAllConversationRoutes();
    expect(routes[chatJid]).toEqual(
      expect.objectContaining({
        agentConfig: route.agentConfig,
        conversationKind: route.conversationKind,
        folder: route.folder,
        name: route.name,
        requiresTrigger: route.requiresTrigger,
        trigger: route.trigger,
      }),
    );
    const runs = await runtime.service.db
      .select({
        id: pgSchema.agentRunsPostgres.id,
        status: pgSchema.agentRunsPostgres.status,
        providerSessionId: pgSchema.agentRunsPostgres.providerSessionId,
        resultSummary: pgSchema.agentRunsPostgres.resultSummary,
      })
      .from(pgSchema.agentRunsPostgres);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toEqual(
      expect.objectContaining({
        status: 'completed',
        providerSessionId: 'live-e2e-session',
      }),
    );
    expect(runs[0]?.resultSummary).toContain('live e2e child saw:');

    const providerSessions = await runtime.service.db
      .select({
        externalSessionId: pgSchema.providerSessionsPostgres.externalSessionId,
        status: pgSchema.providerSessionsPostgres.status,
      })
      .from(pgSchema.providerSessionsPostgres)
      .where(
        eq(
          pgSchema.providerSessionsPostgres.externalSessionId,
          'live-e2e-session',
        ),
      );
    expect(providerSessions).toEqual([
      { externalSessionId: 'live-e2e-session', status: 'active' },
    ]);

    const events = await runtime.repositories.runtimeEvents.listRuntimeEvents({
      appId: 'default' as never,
      runId: runs[0]?.id as never,
    });
    expect(events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        RUNTIME_EVENT_TYPES.RUN_STARTED,
        RUNTIME_EVENT_TYPES.RUN_COMPLETED,
      ]),
    );

    // After a settings reload, a later saved item still reaches the same user
    // once.
    const {
      createDefaultRuntimeSettings,
      ensureConfiguredConversationBinding,
      saveRuntimeSettings,
    } = await import('@core/config/settings/runtime-settings.js');
    const { startSettingsReloadWatcher } =
      await import('@core/runtime/settings-reload-watcher.js');
    const providerAccountId = admitted.item.providerAccountId;
    if (!providerAccountId) throw new Error('Missing provider account');
    const reloadSettings = createDefaultRuntimeSettings();
    reloadSettings.storage.postgres.urlEnv = 'GANTRY_TEST_DATABASE_URL';
    reloadSettings.storage.postgres.schema = runtime.schemaName;
    reloadSettings.credentialBroker.mode = 'none';
    reloadSettings.agent.defaultModel = 'opus';
    reloadSettings.providerAccounts[providerAccountId] = {
      agentId: folder,
      provider: 'telegram',
      label: 'Telegram',
      runtimeSecretRefs: { bot_token: 'env:TELEGRAM_BOT_TOKEN' },
    };
    ensureConfiguredConversationBinding(reloadSettings, {
      agentId: folder,
      agentName: route.name,
      agentFolder: folder,
      jid: chatJid,
      displayName: route.name,
      trigger: route.trigger,
      requiresTrigger: route.requiresTrigger,
    });
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'live-e2e-token');
    saveRuntimeSettings(temp.runtimeHome, reloadSettings);
    const loadState = vi.spyOn(app, 'loadState');
    const watcher = startSettingsReloadWatcher({
      runtimeHome: temp.runtimeHome,
      app,
      ops: runtime.ops,
      repositories: runtime.repositories,
      pollIntervalMs: 20,
    });
    try {
      const changedSettings = structuredClone(reloadSettings);
      changedSettings.agent.defaultModel = 'sonnet';
      saveRuntimeSettings(temp.runtimeHome, changedSettings);
      await waitForLiveE2e(
        () => loadState.mock.calls.length === 1,
        'settings reload applied',
      );
      await loadState.mock.results[0]?.value;
    } finally {
      watcher.close();
      loadState.mockRestore();
      vi.unstubAllEnvs();
    }
    const lateMessage = {
      ...inbound,
      id: 'msg-live-e2e-after-reload',
      content: 'after settings reload',
      timestamp: nowIso(),
      external_message_id: 'telegram-live-e2e-after-reload',
    };
    const lateAdmitted = await runtime.ops.storeMessageWithLiveAdmission(
      lateMessage,
      {
        appId: 'default',
        agentId: agentIdForFolder(folder),
      },
    );
    expect(lateAdmitted?.outcome).toBe('enqueued');
    if (!lateAdmitted || lateAdmitted.outcome === 'overloaded')
      throw new Error('Admission failed');
    await endQuietWindow(lateAdmitted.item.id);
    expect(messageQueue.enqueueMessageCheck(lateAdmitted.item.queueJid)).toBe(
      true,
    );
    await waitForLiveE2e(
      () =>
        fakeChannel.outbound.some((message) =>
          message.text.includes('after settings reload'),
        ),
      'reply after settings reload',
    );
    expect(
      fakeChannel.outbound.filter((message) =>
        message.text.includes('after settings reload'),
      ),
    ).toHaveLength(1);
    messageQueue.enqueueMessageCheck(lateAdmitted.item.queueJid);
    const itemTable = `${quotePostgresIdentifier(runtime.schemaName)}.${quotePostgresIdentifier('live_admission_work_items')}`;
    await waitForLiveE2e(async () => {
      const { rows } = await runtime.service.pool.query<{
        consumed_at: Date | null;
        consumed_by: string | null;
      }>(`SELECT consumed_at, consumed_by FROM ${itemTable} WHERE id = $1`, [
        lateAdmitted.item.id,
      ]);
      return (
        rows[0]?.consumed_at !== null &&
        rows[0]?.consumed_by?.startsWith('turn:') === true
      );
    }, 'reloaded input consumed by runtime');
    expect(
      fakeChannel.outbound.filter((message) =>
        message.text.includes('after settings reload'),
      ),
    ).toHaveLength(1);
    // The child echoes its prompt, and later prompts quote the first message
    // as recent context; count only replies to it as the current message.
    expect(
      fakeChannel.outbound.filter((message) =>
        message.text.split('<current_message')[1]?.includes(inboundText),
      ),
    ).toHaveLength(1);
  }, 60_000);
});

maybeDescribe(
  'thread follow-up sender allowlist, real runner (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let previousGantryHome: string | undefined;
    let previousDatabaseUrl: string | undefined;

    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'thread_sender_real_runner',
      });
      // The harness repositories read storage through the module graph loaded
      // with this file, not the one re-imported under the host mocks.
      setHarnessRuntimeStorage(runtime.storageRuntime);
    }, 60_000);

    afterAll(async () => {
      vi.doUnmock('@core/config/index.js');
      vi.doUnmock('@core/runtime/agent-spawn-host.js');
      vi.doUnmock('@core/application/agents/prompt-profile-service.js');
      vi.resetModules();
      if (previousGantryHome === undefined) delete process.env.GANTRY_HOME;
      else process.env.GANTRY_HOME = previousGantryHome;
      if (previousDatabaseUrl === undefined)
        delete process.env.GANTRY_DATABASE_URL;
      else process.env.GANTRY_DATABASE_URL = previousDatabaseUrl;
      await runtime?.cleanup();
      for (const temp of liveTempRuntimes.splice(0)) {
        await removeLiveTempRuntime(temp);
      }
    });

    it('preserves authorized follow-ups when a live runner closes (real runner)', async () => {
      vi.resetModules();
      previousGantryHome = process.env.GANTRY_HOME;
      previousDatabaseUrl = process.env.GANTRY_DATABASE_URL;

      const appId = 'default';
      const folder = 'thread_sender_real_agent';
      const chatJid = 'tg:-4300';
      const threadId = '4343';
      const providerAccountId = 'channel-providerAccount:default:telegram';
      const temp = makeLiveTempRuntime(folder);
      writeLiveDeterministicRunner(temp, {
        stayAlive: true,
        pauseAfterFirstFollowup: true,
      });
      process.env.GANTRY_HOME = temp.runtimeHome;
      process.env.GANTRY_DATABASE_URL = process.env.GANTRY_TEST_DATABASE_URL;
      // The runner stays up until the test closes it, not until an idle timer.
      mockLiveRunnerHost(temp, runtime.schemaName, 60_000);

      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const { createRuntimeApp } =
        await import('@core/app/bootstrap/runtime-app.js');
      const { buildLiveAdmissionProcessor, startLiveExecutionServices } =
        await import('@core/app/bootstrap/live-execution.js');
      const { createChannelPersistenceHandlers } =
        await import('@core/app/bootstrap/channel-persistence-handlers.js');
      const { GroupQueue } = await import('@core/runtime/group-queue.js');
      const { LiveTurnAuthority } =
        await import('@core/runtime/live-turn-authority.js');
      const { createAgentExecutionAdapterRegistry } =
        await import('@core/application/agent-execution/agent-execution-adapter-registry.js');
      const { DirectRunnerSandboxProvider } =
        await import('@core/adapters/sandbox/runner-sandbox-provider.js');
      const { listChannelProviders } =
        await import('@core/channels/provider-registry.js');
      const { EnvRuntimeSecretProvider } =
        await import('@core/adapters/credentials/env-runtime-secret-provider.js');
      const { logger } = await import('@core/infrastructure/logging/logger.js');
      const allowlist = await import('@core/platform/sender-allowlist.js');
      const {
        createDefaultRuntimeSettings,
        ensureConfiguredConversationBinding,
        saveRuntimeSettings,
      } = await import('@core/config/settings/runtime-settings.js');

      await runtime.control.ensureAppSession({
        appId,
        conversationId: 'thread-sender-real-group',
        chatJid,
        workspaceFolder: folder,
      });
      // Real settings in the runtime home: a mention-required Telegram group
      // where only alice may trigger the agent.
      const settings = createDefaultRuntimeSettings();
      settings.storage.postgres.urlEnv = 'GANTRY_TEST_DATABASE_URL';
      settings.storage.postgres.schema = runtime.schemaName;
      settings.credentialBroker.mode = 'none';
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
        allow: ['alice'],
        mode: 'trigger',
      };
      saveRuntimeSettings(temp.runtimeHome, settings);
      allowlist.invalidateSenderAllowlistCache();

      const executionAdapter = liveRunnerExecutionAdapter(temp);
      const channel = createFakeChannelRuntime((jid) => jid === chatJid);
      const route: ConversationRoute = {
        name: 'Thread sender group',
        folder,
        providerAccountId,
        trigger: 'Andy',
        added_at: nowIso(),
        requiresTrigger: true,
        conversationKind: 'group',
        agentConfig: { model: 'opus' },
      };
      const ownerQueueJids = new Set<string>();
      // Two workers: a follow-up claimed by the worker that does not hold the
      // running turn is routed to that turn's owner, which writes it to its
      // live child runner.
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
        });
        const app = createRuntimeApp({
          queue,
          opsRepository: runtime.ops,
          ensureCredentialBinding: async () => ({ created: false }),
          executionAdapter,
          executionAdapters: createAgentExecutionAdapterRegistry([
            executionAdapter,
          ]),
          runnerSandboxProvider: new DirectRunnerSandboxProvider(),
          publishRuntimeEvent: (event) =>
            runtime.storageRuntime.runtimeEvents.publish(event as never),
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
          executionAdapter,
          messageFetchPageSize: 50,
          timezone: 'UTC',
          getTriggerPattern,
          enqueueMessageCheck: (queueJid) => {
            queue.enqueueMessageCheck(queueJid);
          },
          warn: () => undefined,
        });
        queue.setProcessMessagesFn((queueJid) => {
          ownerQueueJids.add(queueJid);
          return processor(queueJid);
        });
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
      const workers = [await startWorker('runtime-worker-thread-real-a')];
      const owner = workers[0]!;
      // The shared persistence entry admits each normalized message.
      const inbound = createChannelPersistenceHandlers({
        app: owner.app,
        resolved: {
          appId: appId as AppId,
          getTriggerPattern,
          providerIds: listChannelProviders(),
          loadSenderAllowlist: allowlist.loadSenderAllowlist,
          loadSenderControlAllowlist: allowlist.loadSenderControlAllowlist,
          isSenderAllowed: allowlist.isSenderAllowed,
          isSenderControlAllowed: allowlist.isSenderControlAllowed,
          shouldLogDenied: allowlist.shouldLogDenied,
          logger,
          runtimeSecrets: new EnvRuntimeSecretProvider(),
        },
        ops: () => runtime.ops,
        runtimeSettings: () => settings,
      });
      const deliver = async (id: string, sender: string, content: string) =>
        inbound.inboundPersistence.onMessage(chatJid, {
          id,
          chat_jid: chatJid,
          provider: 'telegram',
          providerAccountId,
          sender,
          sender_name: sender,
          content,
          timestamp: nowIso(),
          is_from_me: false,
          is_bot_message: false,
          thread_id: threadId,
          ...(id === 'thread-root'
            ? {}
            : { reply_to_message_id: 'thread-root' }),
        });
      const replies = () =>
        channel.outbound
          .map((message) => message.text)
          .filter((text) => text.includes('live e2e child saw:'));
      const continued = () =>
        readLines(continuationsPath(temp)).map(
          (line) => JSON.parse(line) as string,
        );
      const spawns = () => readLines(spawnsPath(temp)).length;
      // How the runtime finished with a saved message: what consumed its input.
      const workItem = async (id: string) => {
        const [item] = await runtime.service.db
          .select({
            consumedBy: pgSchema.liveAdmissionWorkItemsPostgres.consumedBy,
            committedAt: pgSchema.liveAdmissionWorkItemsPostgres.committedAt,
          })
          .from(pgSchema.liveAdmissionWorkItemsPostgres)
          .where(
            like(pgSchema.liveAdmissionWorkItemsPostgres.messageId, `%:${id}`),
          );
        return item ?? null;
      };
      const consumedBy = async (id: string) =>
        (await workItem(id))?.consumedBy ?? null;

      try {
        // 1. Alice's mention starts the thread and gets one reply.
        expect(await deliver('thread-root', 'alice', 'Andy start a plan')).toBe(
          'stored',
        );
        await waitForLiveE2e(
          () => replies().length === 1,
          'reply to the thread root',
          20_000,
        );
        expect(replies()[0]).toContain('Andy start a plan');
        expect(ownerQueueJids.size).toBe(1);
        const queueJid = [...ownerQueueJids][0]!;
        expect(owner.queue.isGroupActive(queueJid)).toBe(true);

        // Follow-ups now land on the other worker, which routes them to the
        // owner's still-running child.
        owner.handle.stopAdmission();
        await owner.handle.admissionLoop?.done;
        workers.push(await startWorker('runtime-worker-thread-real-b'));

        // 2. Bob's unmentioned follow-up never reaches the live runner.
        expect(
          await deliver(
            'thread-bob-while-alive',
            'bob',
            'also do the other thing',
          ),
        ).toBe('stored');
        await waitForLiveE2e(
          async () =>
            (await consumedBy('thread-bob-while-alive')) === 'history',
          'the follow-up from bob handled while the runner is alive',
        );

        // 3. Alice's follow-up is delivered to that runner and answered.
        expect(
          await deliver(
            'thread-alice-while-alive',
            'alice',
            'and add a summary',
          ),
        ).toBe('stored');
        await waitForLiveE2e(
          () => replies().length >= 2,
          'reply to the allowed follow-up',
          20_000,
        );
        await waitForLiveE2e(
          async () =>
            Boolean((await workItem('thread-alice-while-alive'))?.committedAt),
          'the runner confirming the delivered follow-up',
        );
        const confirmedFollowupConsumer = (
          await workItem('thread-alice-while-alive')
        )?.consumedBy;
        expect(confirmedFollowupConsumer).toEqual(expect.any(String));
        expect(continued()).toHaveLength(1);
        expect(continued()[0]).toContain('and add a summary');
        expect(continued()[0]).not.toContain('also do the other thing');
        expect(replies()).toHaveLength(2);
        expect(replies()[1]).toContain('and add a summary');
        expect(
          replies().some((text) => text.includes('also do the other thing')),
        ).toBe(false);
        expect(owner.queue.isGroupActive(queueJid)).toBe(true);

        // 4. An allowed follow-up written just before the running child exits
        // remains available to the next turn because that child never confirms it.
        expect(
          await deliver(
            'thread-alice-at-close',
            'alice',
            'Andy include a short timeline',
          ),
        ).toBe('stored');
        const firstRunnerInputDir = (
          JSON.parse(fs.readFileSync(temp.recordPath, 'utf-8')) as {
            env: { inputDir: string };
          }
        ).env.inputDir;
        await waitForLiveE2e(
          () =>
            fs
              .readdirSync(firstRunnerInputDir)
              .some((file) => file.endsWith('.json')),
          'the follow-up waiting in the active runner input directory',
          20_000,
        );
        const waitingFile = fs
          .readdirSync(firstRunnerInputDir)
          .find((file) => file.endsWith('.json'))!;
        const waitingInput = JSON.parse(
          fs.readFileSync(path.join(firstRunnerInputDir, waitingFile), 'utf-8'),
        ) as { text: string; commandId?: string };
        expect(waitingInput.text).toContain('Andy include a short timeline');
        expect(waitingInput.commandId).toEqual(expect.any(String));
        expect(
          (await workItem('thread-alice-at-close'))?.committedAt,
        ).toBeNull();

        owner.queue.closeStdin(queueJid);
        await waitForLiveE2e(
          () => !owner.queue.isGroupActive(queueJid),
          'the child runner exited',
          20_000,
        );
        await waitForLiveE2e(
          () => spawns() === 2 && replies().length === 3,
          'the released follow-up answered in the next turn',
          20_000,
        );
        const nextInput = replies()[2]!.split('<current_message')[1];
        expect(nextInput).toContain('Andy include a short timeline');
        expect(nextInput).not.toContain('and add a summary');
        expect(continued()).toHaveLength(1);
        await waitForLiveE2e(
          async () =>
            Boolean((await workItem('thread-alice-at-close'))?.committedAt),
          'the next turn consuming the previously unconfirmed follow-up',
        );
        expect((await workItem('thread-alice-while-alive'))?.consumedBy).toBe(
          confirmedFollowupConsumer,
        );

        // 5. Once the next turn's runner exits, Bob's follow-up still starts nothing.
        for (const worker of workers) {
          if (worker.queue.isGroupActive(queueJid))
            worker.queue.closeStdin(queueJid);
        }
        await waitForLiveE2e(
          () =>
            workers.every((worker) => !worker.queue.isGroupActive(queueJid)),
          'the next-turn child runner exited',
          20_000,
        );
        expect(
          await deliver(
            'thread-bob-after-exit',
            'bob',
            'yes, continue with that',
          ),
        ).toBe('stored');
        await waitForLiveE2e(
          async () => (await consumedBy('thread-bob-after-exit')) !== null,
          'the follow-up from bob handled after the runner exited',
          20_000,
        );
        expect(spawns()).toBe(2);
        expect(continued()).toHaveLength(1);
        expect(replies()).toHaveLength(3);
      } finally {
        for (const worker of workers) {
          worker.handle.stopAdmission();
          worker.handle.stopRecovery();
          await worker.queue.shutdown(500);
          await worker.authority.shutdown();
        }
      }
    }, 120_000);
  },
);

maybeDescribe('agent capability boundary slices (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'capability_boundary',
    });
  }, 60_000);

  afterAll(async () => {
    await runtime?.cleanup();
  });

  it('persists permission prompts before channel approval and keeps transient grants lease-scoped', async () => {
    const appId = 'default' as never;
    const runId = 'run-permission-e2e';
    const workerId = 'worker-permission-e2e';
    await seedBoundaryRun(runtime, {
      runId,
      agentId: 'agent:permission-e2e',
    });
    await runtime.repositories.workerCoordination.registerWorker({
      id: workerId,
      bootNonce: 'permission-e2e',
    });
    const lease = await runtime.repositories.workerCoordination.claimRunLease({
      runId,
      workerInstanceId: workerId,
      ttlMs: 30_000,
    });
    expect(lease).not.toBeNull();

    const idempotencyKey = 'permission:capability-e2e:req-1';
    await runtime.repositories.workerCoordination.createPendingInteraction({
      id: 'pending-permission-e2e',
      appId,
      runId,
      kind: 'permission',
      payload: {
        requestId: 'req-1',
        toolName: 'RunCommand(npm test)',
      },
      callbackRoute: { chatJid: 'tg:permission-e2e' },
      idempotencyKey,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    let pendingWasVisibleDuringPrompt = false;
    const fakeChannel = createFakeChannelRuntime(
      (jid) => jid === 'tg:permission-e2e',
      {
        permissionDecision: async () => {
          const pending =
            await runtime.repositories.workerCoordination.listPendingInteractions(
              { appId, runId },
            );
          pendingWasVisibleDuringPrompt = pending.some(
            (row) =>
              row.idempotencyKey === idempotencyKey && row.status === 'pending',
          );
          return {
            approved: true,
            mode: 'allow_once',
            decidedBy: 'test-approver',
          };
        },
      },
    );

    const decision = await fakeChannel.runtime.requestPermissionApproval(
      'tg:permission-e2e',
      {
        requestId: 'req-1',
        permissionKind: 'tool',
        toolName: 'RunCommand(npm test)',
        reason: 'exercise permission e2e',
      },
    );
    expect(decision.approved).toBe(true);
    expect(pendingWasVisibleDuringPrompt).toBe(true);

    await expect(
      runtime.repositories.workerCoordination.resolvePendingInteraction({
        idempotencyKey,
        status: 'resolved',
        approverRef: 'test-approver',
        resolution: { approved: true, mode: 'allow_once' },
      }),
    ).resolves.toBe(true);

    await expect(
      runtime.repositories.workerCoordination.createTransientGrant({
        id: 'transient-grant-permission-e2e',
        appId,
        runId,
        leaseToken: lease?.leaseToken ?? '',
        grant: { toolName: 'RunCommand(npm test)' },
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    ).resolves.toBe(true);
    await expect(
      runtime.repositories.workerCoordination.listActiveTransientGrants({
        runId,
      }),
    ).resolves.toHaveLength(1);

    await runtime.repositories.workerCoordination.settleRunLease({
      runId,
      leaseToken: lease?.leaseToken ?? '',
      workerInstanceId: workerId,
      fencingVersion: lease?.fencingVersion,
      outcome: 'completed',
    });
    await expect(
      runtime.repositories.workerCoordination.listActiveTransientGrants({
        runId,
      }),
    ).resolves.toEqual([]);
  });

  it('materializes reviewed MCP bindings and records durable MCP evidence', async () => {
    const now = nowIso();
    const appId = 'default' as never;
    const agentId = 'agent:mcp-e2e' as never;
    const serverId = 'mcp:e2e-linear' as never;
    await seedBoundaryAgent(runtime, agentId);
    await runtime.repositories.mcpServers.saveServer({
      id: serverId,
      appId,
      name: 'e2e-linear',
      displayName: 'E2E Linear',
      status: 'active',
      createdSource: 'admin',
      riskClass: 'medium',
      transport: 'stdio_template',
      config: { transport: 'stdio_template', templateId: 'fake-linear' },
      allowedToolPatterns: ['search_issues', 'create_issue'],
      autoApproveToolPatterns: [],
      credentialRefs: [],
      networkHosts: [],
      sandboxProfileId: 'sandbox:e2e-linear' as never,
      createdAt: now as never,
      updatedAt: now as never,
    });
    await runtime.repositories.mcpServers.saveAgentBinding({
      id: 'agent-mcp-binding:e2e' as never,
      appId,
      agentId,
      serverId,
      status: 'active',
      required: true,
      permissionPolicyIds: [],
      allowedToolPatterns: ['search_issues'],
      createdAt: now as never,
      updatedAt: now as never,
    });

    const materialized =
      await runtime.repositories.mcpServers.listMaterializedServersForAgent({
        appId,
        agentId,
      });
    expect(materialized).toHaveLength(1);
    expect(materialized[0]?.definition).toEqual(
      expect.objectContaining({
        id: serverId,
        name: 'e2e-linear',
        transport: 'stdio_template',
      }),
    );
    expect(materialized[0]?.binding.allowedToolPatterns).toEqual([
      'search_issues',
    ]);

    await runtime.repositories.mcpServers.appendAuditEvent({
      id: 'mcp-audit:e2e-tool-activity' as never,
      appId,
      agentId,
      serverId,
      bindingId: 'agent-mcp-binding:e2e' as never,
      eventType: 'tool_activity',
      actorId: 'mcp-e2e',
      metadata: {
        requestedToolRule: 'mcp__e2e-linear__search_issues',
        resultClass: 'success',
      },
      createdAt: now as never,
    });
    await expect(
      runtime.repositories.mcpServers.listAuditEvents({ appId, serverId }),
    ).resolves.toEqual([
      expect.objectContaining({
        eventType: 'tool_activity',
        metadata: expect.objectContaining({
          requestedToolRule: 'mcp__e2e-linear__search_issues',
        }),
      }),
    ]);
  });

  it('projects only installed and bound skill artifacts for a selected agent skill', async () => {
    const now = nowIso();
    const appId = 'default' as never;
    const agentId = 'agent:skill-e2e' as never;
    const skillId = 'skill:e2e-release-notes' as never;
    await seedBoundaryAgent(runtime, agentId);
    const storage =
      await runtime.storageRuntime.skillArtifacts.putSkillArtifact({
        appId,
        skillId,
        skillName: 'Release Notes',
        bundle: {
          assets: [
            {
              path: 'SKILL.md',
              content: new TextEncoder().encode(
                '---\nname: release-notes\ndescription: Test skill\n---\n',
              ),
            },
            {
              path: 'prompts/main.md',
              content: new TextEncoder().encode('Draft concise release notes.'),
            },
          ],
        },
      });
    await runtime.repositories.skills.saveSkill({
      id: skillId,
      appId,
      agentId,
      name: 'Release Notes',
      description: 'Test skill',
      source: 'admin_uploaded',
      status: 'installed',
      promptRefs: [],
      toolIds: [],
      workflowRefs: [],
      storage,
      createdAt: now as never,
      updatedAt: now as never,
    });
    await runtime.repositories.skills.saveAgentSkillBinding({
      id: 'agent-skill-binding:e2e-release-notes' as never,
      appId,
      agentId,
      skillId,
      status: 'active',
      createdAt: now as never,
      updatedAt: now as never,
    });

    const projection = await resolveSelectedSkillProjection({
      selectedSkillIds: [skillId],
      skillRepository: runtime.repositories.skills,
      skillArtifactStore: runtime.storageRuntime.skillArtifacts,
      skillContext: { appId, agentId },
    });
    expect(projection).toEqual(
      expect.objectContaining({
        selectedSkillIds: [skillId],
        skillCount: 1,
        fileCount: 2,
      }),
    );
    expect(projection?.skills[0]).toEqual(
      expect.objectContaining({
        id: skillId,
        name: 'Release Notes',
        contentHash: storage.contentHash,
      }),
    );
    expect(projection?.skills[0]?.assets.map((asset) => asset.path)).toEqual([
      'prompts/main.md',
      'SKILL.md',
    ]);
  });

  it('keeps Browser as the durable capability and fails closed without Browser IPC authorization', async () => {
    const now = nowIso();
    const appId = 'default' as never;
    const agentId = 'agent:browser-e2e' as never;
    await seedBoundaryAgent(runtime, agentId);
    await runtime.repositories.tools.saveTool({
      id: 'tool:Browser' as never,
      appId,
      name: 'Browser',
      kind: 'browser',
      provider: 'gantry',
      displayName: 'Browser',
      category: 'web',
      risk: 'medium',
      selectable: true,
      status: 'active',
      adapterRef: 'gantry-browser',
      createdAt: now as never,
      updatedAt: now as never,
    });
    await runtime.repositories.tools.saveAgentToolBinding({
      id: 'agent-tool-binding:browser-e2e' as never,
      appId,
      agentId,
      toolId: 'tool:Browser' as never,
      status: 'active',
      createdAt: now as never,
      updatedAt: now as never,
    });

    await expect(
      runtime.repositories.tools.listAgentToolBindings({ appId, agentId }),
    ).resolves.toEqual([
      expect.objectContaining({ toolId: 'tool:Browser', status: 'active' }),
    ]);
    expect(() =>
      validateAgentToolRuntimeRules({
        rules: ['Browser'],
        errorSubject: 'browser e2e rule',
      }),
    ).not.toThrow();
    expect(() =>
      validateAgentToolRuntimeRules({
        rules: ['mcp__gantry__browser_act'],
        errorSubject: 'browser e2e rule',
      }),
    ).toThrow('Gantry browser tools are runtime projections');

    await expect(
      processBrowserIpcRequest(
        {
          requestId: 'browser-e2e-click',
          action: 'click',
          payload: { selector: '#submit' },
          appId,
          agentId,
          publicToolName: 'browser_act',
        },
        {
          sourceAgentFolder: 'browser_e2e',
          browserIpcAuthorized: false,
        },
      ),
    ).resolves.toEqual({
      ok: false,
      error:
        'Browser IPC is not authorized for this run. Select the canonical Browser capability before using browser actions.',
    });
  });

  it('recovers an expired live-run lease under a higher fencing version', async () => {
    const runId = 'run-recovery-e2e';
    await seedBoundaryRun(runtime, {
      runId,
      agentId: 'agent:recovery-e2e',
    });
    await runtime.repositories.workerCoordination.registerWorker({
      id: 'worker-recovery-a',
      bootNonce: 'recovery-a',
    });
    await runtime.repositories.workerCoordination.registerWorker({
      id: 'worker-recovery-b',
      bootNonce: 'recovery-b',
    });
    const first = await runtime.repositories.workerCoordination.claimRunLease({
      runId,
      workerInstanceId: 'worker-recovery-a',
      ttlMs: 1,
      now: '2026-06-26T00:00:00.000Z',
    });
    expect(first?.fencingVersion).toBe(1);

    const recovered =
      await runtime.repositories.workerCoordination.recoverExpiredRunLeases({
        now: '2026-06-26T00:00:10.000Z',
      });
    expect(recovered).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          runId,
          fencingVersion: 1,
          workerInstanceId: 'worker-recovery-a',
        }),
      ]),
    );

    const second = await runtime.repositories.workerCoordination.claimRunLease({
      runId,
      workerInstanceId: 'worker-recovery-b',
      ttlMs: 120_000,
    });
    expect(second?.fencingVersion).toBe(2);
    await expect(
      runtime.repositories.workerCoordination.getActiveRunLease({ runId }),
    ).resolves.toEqual(
      expect.objectContaining({
        leaseToken: second?.leaseToken,
        workerInstanceId: 'worker-recovery-b',
        fencingVersion: 2,
      }),
    );
    await expect(
      runtime.repositories.workerCoordination.settleRunLease({
        runId,
        leaseToken: first?.leaseToken ?? '',
        workerInstanceId: 'worker-recovery-a',
        fencingVersion: first?.fencingVersion,
        outcome: 'completed',
      }),
    ).resolves.toBe(false);
    await expect(
      runtime.repositories.workerCoordination.settleRunLease({
        runId,
        leaseToken: second?.leaseToken ?? '',
        workerInstanceId: 'worker-recovery-b',
        fencingVersion: second?.fencingVersion,
        outcome: 'failed',
      }),
    ).resolves.toBe(true);
  });
});

maybeDescribe('quiet window before a turn starts (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'quiet_window_e2e',
    });
  }, 60_000);

  afterAll(async () => {
    await runtime?.cleanup();
  });

  it('answers three quick messages with one turn after the window, and answers /stop at once', async () => {
    // The statically imported runtime reads this module, which an earlier
    // test's module reset would otherwise leave pointing at a closed pool.
    setRuntimeStorageForTest(runtime.storageRuntime);
    const appId = 'quiet-window-e2e';
    const jid = `app:${appId}:conversation`;
    const folder = 'quiet_window_e2e';
    const providerAccountId = `control:${appId}`;
    await runtime.control.ensureAppSession({
      appId,
      conversationId: 'conversation',
      chatJid: jid,
      workspaceFolder: folder,
    });
    const route: ConversationRoute = {
      name: 'Quiet window',
      folder,
      providerAccountId,
      trigger: 'Andy',
      added_at: nowIso(),
      requiresTrigger: false,
      conversationKind: 'dm',
      agentConfig: { model: 'opus' },
    };
    const turns: Array<{ prompt: string; at: number }> = [];
    const replies: Array<{ text: string; at: number }> = [];
    const channel = createFakeChannelRuntime((candidate) => candidate === jid, {
      sendMessage: (_jid, text) => {
        replies.push({ text, at: Date.now() });
      },
    });
    const workerInstanceId = 'quiet-window-worker';
    await runtime.repositories.workerCoordination.registerWorker({
      id: workerInstanceId,
      bootNonce: workerInstanceId,
    });
    const queue = new GroupQueue({
      maxMessageRuns: 1,
      maxJobRuns: 1,
      maxRetries: 1,
      baseRetryMs: 25,
    });
    const app = createRuntimeApp({
      queue,
      opsRepository: runtime.ops,
      ensureCredentialBinding: async () => ({ created: false }),
      runAgent: async (_group, input, onProcess, onOutput) => {
        turns.push({ prompt: input.prompt, at: Date.now() });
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
          result: `Answered turn ${turns.length}.`,
        };
        await onOutput?.(result);
        return result;
      },
    });
    app.setChannelRuntime(channel.runtime);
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
      getTriggerPattern,
      inputRepository: runtime.repositories.liveTurns,
      liveTurnAuthority: authority,
      app,
      opsRepository: runtime.ops,
      executionAdapter: { id: 'anthropic:claude-agent-sdk' },
      messageFetchPageSize: 50,
      timezone: 'UTC',
      enqueueMessageCheck: (queueJid) => {
        queue.enqueueMessageCheck(queueJid);
      },
      warn: () => undefined,
    });
    queue.setProcessMessagesFn((queueJid) => processor(queueJid));
    const wakeups = new PostgresLiveAdmissionWakeupSource(runtime.service.pool);
    const handle = startLiveExecutionServices({
      appId,
      app,
      liveTurnAuthority: authority,
      liveTurnLeaseDeps: leaseDeps,
      liveAdmissionWakeupSource: wakeups,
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
    // The real inbound handler decides session commands from the route, and
    // saving wakes the admission worker as in production.
    const inboundOps = new PostgresRuntimeRepositoryBundle(
      runtime.service.pool,
      runtime.service.db,
      {
        runtimeEvents: runtime.storageRuntime.runtimeEvents,
        liveAdmissionNotifier: new PostgresLiveAdmissionNotifier(
          runtime.service.pool,
        ),
      },
    );
    const inbound = createChannelPersistenceHandlers({
      app,
      resolved: {
        appId,
        logger: { info: () => undefined, warn: () => undefined },
        getTriggerPattern,
      } as unknown as ChannelWiringDeps,
      ops: () => inboundOps,
      runtimeSettings: () => ({}) as never,
    });
    let sent = 0;
    const send = async (content: string): Promise<number> => {
      sent += 1;
      await inbound.inboundPersistence.onMessage(jid, {
        id: `quiet-e2e-${sent}`,
        chat_jid: jid,
        provider: 'app',
        providerAccountId,
        sender: 'quiet-admin',
        sender_name: 'Admin',
        content,
        timestamp: nowIso(),
        is_from_me: false,
        is_bot_message: false,
      });
      return Date.now();
    };
    try {
      await app.registerGroup(jid, route);

      await send('book the room');
      await send('for Tuesday');
      const lastQuickMessageAt = await send('at 3pm');
      await waitForLiveE2e(
        () => replies.some(({ text }) => text === 'Answered turn 1.'),
        'one reply to the quick messages',
      );
      expect(turns).toHaveLength(1);
      for (const part of ['book the room', 'for Tuesday', 'at 3pm']) {
        expect(turns[0]!.prompt).toContain(part);
      }
      // The turn waited out the quiet window after the newest message.
      expect(turns[0]!.at - lastQuickMessageAt).toBeGreaterThanOrEqual(1_000);

      await send('cancel my 4pm');
      await send('and email Sam');
      const stopAt = await send('/stop');
      await send('what is on today?');
      await waitForLiveE2e(
        () => replies.some(({ text }) => text === 'No active run to stop.'),
        '/stop reply',
      );
      const stopReply = replies.find(
        ({ text }) => text === 'No active run to stop.',
      )!;
      // /stop skips the window that the messages around it wait out.
      expect(stopReply.at - stopAt).toBeLessThan(1_000);
      await waitForLiveE2e(() => turns.length === 2, 'turn after /stop');
      // The cancelled batch is history: context, never the turn's input.
      const current = turns[1]!.prompt.split('<current_message')[1];
      expect(current).toContain('what is on today?');
      expect(current).not.toContain('cancel my 4pm');
      expect(current).not.toContain('and email Sam');
      // The batch /stop cancelled never starts a turn of its own.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(turns).toHaveLength(2);
    } finally {
      handle.stopAdmission();
      handle.stopRecovery();
      await handle.admissionLoop?.done;
      await queue.shutdown(500);
      await authority.shutdown();
      await wakeups.close();
    }
  }, 60_000);
});
