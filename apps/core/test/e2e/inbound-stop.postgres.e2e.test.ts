import '@core/channels/register-builtins.js';
import { describe, expect, it, vi } from 'vitest';
import { PostgresInboundEventRepository } from '@core/adapters/storage/postgres/repositories/inbound-event-repository.postgres.js';
import {
  PostgresLiveTurnCommandNotifier,
  PostgresLiveTurnCommandWakeupSource,
} from '@core/adapters/storage/postgres/live-admission-notify.postgres.js';
import {
  DEFAULT_AGENT_ID,
  DEFAULT_AGENT_CONFIG_VERSION_ID,
  DEFAULT_LLM_PROFILE_ID,
} from '@core/adapters/storage/postgres/seeds.js';
import { createChannelInboundUnpackWiring } from '@core/app/bootstrap/inbound-unpack-wiring.js';
import {
  getTriggerPattern,
  jidForProviderExternalId,
} from '@core/config/index.js';
import type {
  AgentId,
  AgentConfigVersionId,
  LlmProfileId,
} from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import type {
  ProviderAccountId,
  ProviderId,
} from '@core/domain/provider/provider.js';
import type {
  InboundEventCodec,
  InboundEventInput,
} from '@core/domain/ports/inbound-events.js';
import { logger } from '@core/infrastructure/logging/logger.js';
import { createRuntimeInboundWorker } from '@core/app/bootstrap/runtime-live-stop-message-action.js';
import type { AgentRunId } from '@core/domain/events/events.js';
import type { ExecutionProviderId } from '@core/domain/sessions/sessions.js';
import { createInboundPersistence } from '@core/runtime/inbound-persistence.js';
import { LiveTurnAuthority } from '@core/runtime/live-turn-authority.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

// The receipt integration test cannot catch blocked dispatch, cross-account
// cancellation or a replay that routes to a successor. Only Discord and the
// running model are held at their external boundaries.
// reason: The nightly runtime supplies a disposable Postgres database.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'saved session commands',
  () => {
    it('/stop keeps an unread follow-up as history with all unpack slots occupied', async () => {
      const runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'raw_stop',
      });
      const inbox = new PostgresInboundEventRepository(runtime.service.db);
      const controlRepository = runtime.createInboundControlRepository();
      const notifier = new PostgresLiveTurnCommandNotifier(
        runtime.service.pool,
      );
      const source = new PostgresLiveTurnCommandWakeupSource(
        runtime.service.pool,
      );
      const { workerCoordination: coordination, liveTurns } =
        runtime.repositories;
      const workerInstanceId = 'owner';
      const authority = new LiveTurnAuthority({
        leaseDeps: { coordination, liveTurns, workerInstanceId },
        slotCapacity: () => 6,
        commandWakeupSource: source,
        ownerPollMs: 60000,
      });
      const scope = {
        appId: 'default',
        providerId: 'discord',
        connectionId: 'shared',
      };
      const accounts = ['first', 'second'];
      const jid = 'dc:parent';
      const key = (account: string, thread: string | null) =>
        makeAgentThreadQueueKey(jid, DEFAULT_AGENT_ID, thread, account);
      const now = new Date().toISOString();
      const getConversationRoutes = () =>
        Object.fromEntries(
          accounts.map((providerAccountId) => [
            key(providerAccountId, null),
            {
              name: 'Main',
              folder: 'main_agent',
              agentId: DEFAULT_AGENT_ID,
              providerAccountId,
              trigger: '@Main',
              added_at: now,
              requiresTrigger: false,
            },
          ]),
        );
      const persistence = createInboundPersistence({
        appId: 'default' as AppId,
        getConversationRoutes,
        getTriggerPattern,
        logger,
        repository: () => runtime.ops,
      });
      const deliveredToRunner: string[] = [];
      const stopped: string[] = [];
      async function start(account: string, thread: string, turnId: string) {
        const executionProviderId =
          'anthropic:claude-agent-sdk' as ExecutionProviderId;
        const runId = ('run-' + turnId) as AgentRunId;
        await runtime.repositories.agentRuns.saveAgentRun({
          id: runId,
          appId: 'default' as AppId,
          agentId: DEFAULT_AGENT_ID as AgentId,
          configVersionId:
            DEFAULT_AGENT_CONFIG_VERSION_ID as AgentConfigVersionId,
          llmProfileId: DEFAULT_LLM_PROFILE_ID as LlmProfileId,
          executionProviderId,
          permissionDecisionIds: [],
          cause: 'message',
          status: 'running',
          createdAt: now,
        });
        const ctx = await runtime.ops.getAgentTurnContext({
          agentFolder: 'main_agent',
          executionProviderId,
          conversationJid: jid,
          providerAccountId: account,
          threadId: thread,
          hydrateMemory: false,
        });
        if (!ctx) throw new Error('Missing session');
        const queueJid = key(account, thread);
        expect(
          (
            await authority.admit({
              queueJid,
              scope: {
                appId: 'default',
                conversationId: jid,
                threadId: thread,
                agentSessionId: ctx.agentSessionId,
              },
              turnId,
              runId,
              stopAliasJids: ['dc:' + thread],
            })
          ).outcome,
        ).toBe('claimed');
        await authority.registerLocalRunner(queueJid, {
          applyContinuation: ({ text }) => {
            deliveredToRunner.push(text);
            return true;
          },
          applyCloseStdin() {},
          applyStop: () => {
            stopped.push(turnId);
          },
        });
        return queueJid;
      }
      const lookups = new Set<string>();
      const parent = Promise.withResolvers<void>();
      let blocked = false;
      const codec: InboundEventCodec = {
        boundAccountIds: accounts,
        classify: () => ({ outcome: 'unsupported' }),
        readControl: (event) => event.control,
        async unpack(event) {
          lookups.add(event.eventKey);
          if (blocked) await parent.promise;
          return {
            outcome: 'message',
            value: {
              chatJid: jid,
              destinations: [],
              message: {
                id: event.eventKey,
                provider: 'discord',
                chat_jid: jid,
                thread_id: event.rawChannelId,
                sender: 'reader',
                sender_name: 'Reader',
                content: event.eventKey,
                timestamp: event.receivedAt,
              },
            },
          };
        },
      };
      const responses: string[] = [];
      const addresses: string[] = [];
      let send = Promise.withResolvers<void>();
      const worker = createRuntimeInboundWorker(
        getConversationRoutes,
        async (address, text) => {
          responses.push(text);
          addresses.push(address);
          await send.promise;
        },
        {
          jidForProviderExternalId,
          getTriggerPattern,
          bindings: () =>
            accounts.map((providerAccountId) => ({
              providerAccountId,
              jid,
              agentFolder: 'main_agent',
              approvers: providerAccountId === 'first' ? ['owner'] : [],
            })),
        },
        () => ({
          repository: inbox,
          controlRepository,
          notifier,
          async reclaim() {},
          async close() {},
        }),
      );
      const wiring = createChannelInboundUnpackWiring(
        worker.inboundUnpack,
        persistence,
      )!;
      let connection = wiring.bind(scope, accounts);
      async function save(
        eventKey: string,
        rawChannelId: string,
        actorId?: string,
      ) {
        const event: InboundEventInput = {
          ...scope,
          eventKey,
          rawChannelId,
          rawMessageId: eventKey,
          rawThreadId: null,
          kind: 'message',
          payload: { eventKey },
          control: actorId
            ? {
                text: rawChannelId === 'idle' ? '@Main !stop' : '/stop',
                actorId,
                entities: null,
                routeSelector: rawChannelId === 'idle' ? 'first' : null,
              }
            : null,
        };
        const result = await connection.save(event);
        if (!('event' in result)) throw new Error('Save failed');
        return result.event.id;
      }
      const wait = (check: () => unknown) =>
        vi.waitFor(check, { timeout: 5000 });
      async function completed(id: string) {
        await wait(async () =>
          expect((await inbox.get(id, 'default'))?.state).toBe('completed'),
        );
        return (await inbox.get(id, 'default'))!.routeReceipts;
      }
      try {
        await coordination.registerWorker({
          id: workerInstanceId,
          bootNonce: 'boot',
        });
        for (const id of accounts)
          await runtime.repositories.providerAccounts.saveProviderAccount({
            id: id as ProviderAccountId,
            appId: 'default' as AppId,
            agentId: DEFAULT_AGENT_ID as AgentId,
            providerId: 'discord' as ProviderId,
            externalIdentityRef: { kind: 'provider_account', value: id },
            label: id,
            status: 'active',
            config: {},
            runtimeSecretRefs: {},
            createdAt: now,
            updatedAt: now,
          });
        const original = await start('first', 'target', 'original');
        const otherAccount = await start('second', 'target', 'other-account');
        const otherThread = await start('first', 'sibling', 'other-thread');
        const aside = await save('unreadable', 'target');
        const [head] = await inbox.claimHeads({ scope, limit: 1 });
        await inbox.setAside({
          appId: 'default',
          eventId: aside,
          claimToken: head.claimToken,
          deadlineAt: head.deadlineAt,
          failedOperation: 'unpack',
        });
        connection.start(codec);
        expect(await completed(await save('waiting', 'idle'))).toContainEqual(
          expect.objectContaining({
            providerAccountId: 'first',
            outcome: 'admitted',
          }),
        );
        await completed(await save('unread', 'target'));
        const [unread] = await liveTurns.takeInput({
          scope: {
            appId: 'default',
            agentId: DEFAULT_AGENT_ID,
            providerAccountId: 'first',
            conversationId: jid,
            threadId: 'target',
          },
          limit: 1,
          consumedBy: 'peek',
          peek: true,
        });
        const turn = await liveTurns.getLiveTurnById('original');
        if (!turn || !unread) throw new Error('Missing turn or follow-up');
        expect(
          await authority.routeMessage({
            scope: turn,
            queueJid: original,
            admissionItemId: unread.id,
            text: 'unread',
            idempotencyKey: unread.id,
          }),
        ).toBe('queued_to_owner');
        await authority.drainQueue(original);
        await wait(() => expect(deliveredToRunner).toContain('unread'));
        blocked = true;
        const slow = await save('slow', 'target');
        const idle = await save('idle', 'idle');
        const sibling = await save('sibling', 'sibling');
        const fourth = await save('fourth', 'fourth');
        const held = [slow, idle, sibling, fourth];
        await wait(() =>
          expect(lookups).toEqual(
            new Set(['waiting', 'unread', 'slow', 'idle', 'sibling', 'fourth']),
          ),
        );
        const refused = await save('denied', 'sibling', 'stranger');
        await wait(() =>
          expect(responses).toContain('Session commands require admin access.'),
        );
        send.resolve();
        expect(await completed(refused)).toContainEqual(
          expect.objectContaining({
            providerAccountId: 'first',
            outcome: 'refused',
            commandId: null,
          }),
        );
        expect(stopped).toEqual([]);
        for (const [thread, turnId, response] of [
          ['target', 'original', 'Stopping current run.'],
          ['idle', null, 'No active run to stop.'],
        ] as const) {
          send = Promise.withResolvers<void>();
          const id = await save('stop-' + thread, thread, 'owner');
          await wait(() => expect(responses).toContain(response));
          await wait(() => expect(stopped).toEqual(['original']));
          expect((await inbox.get(id, 'default'))?.state).toBe('claimed');
          // Lose the worker after cancellation, while Discord holds the reply.
          await connection.shutdown();
          send.resolve();
          for (const pending of [id, ...held])
            await wait(async () =>
              expect((await inbox.get(pending, 'default'))?.state).toBe(
                'pending',
              ),
            );
          if (turnId)
            await wait(async () =>
              expect(
                await liveTurns.listPendingLiveTurnCommands({
                  liveTurnId: turnId,
                  limit: 1,
                }),
              ).toEqual([]),
            );
          if (turnId)
            expect(await authority.finalize(original, 'completed')).toBe(true);
          await start('first', thread, 'successor-' + thread);
          connection = wiring.bind(scope, accounts);
          connection.start(codec);
          for (const headId of held)
            await wait(async () =>
              expect((await inbox.get(headId, 'default'))?.state).toBe(
                'claimed',
              ),
            );
          expect(await completed(id)).toContainEqual(
            expect.objectContaining({
              providerAccountId: 'first',
              threadId: thread,
              outcome: 'control',
              targetTurnId: turnId,
            }),
          );
        }
        expect(addresses).toEqual(['dc:sibling', 'dc:target', 'dc:idle']);
        blocked = false;
        parent.resolve();
        expect(await completed(slow)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              providerAccountId: 'first',
              outcome: 'stopped',
            }),
            expect.objectContaining({
              providerAccountId: 'second',
              outcome: 'admitted',
            }),
          ]),
        );
        expect(await completed(idle)).toContainEqual(
          expect.objectContaining({
            providerAccountId: 'first',
            outcome: 'stopped',
          }),
        );
        expect(await completed(sibling)).toContainEqual(
          expect.objectContaining({
            providerAccountId: 'first',
            outcome: 'admitted',
          }),
        );
        await completed(fourth);
        const take = (threadId: string) =>
          liveTurns.takeInput({
            scope: {
              appId: 'default',
              agentId: DEFAULT_AGENT_ID,
              providerAccountId: 'first',
              conversationId: jid,
              threadId,
            },
            consumedBy: 'next-turn',
            limit: 10,
          });
        expect(await take('idle')).toEqual([]);
        expect(await take('target')).toEqual([]);
        expect(
          await runtime.ops.getMessagesByIds(unread, [unread.messageId]),
        ).toMatchObject([{ content: 'unread' }]);
        expect((await inbox.get(aside, 'default'))?.state).toBe('set_aside');
        expect(await completed(await save('later', 'target'))).toContainEqual(
          expect.objectContaining({
            providerAccountId: 'first',
            outcome: 'admitted',
          }),
        );
        expect(await take('target')).toHaveLength(1);
        expect(
          [...lookups].filter((k) => k.startsWith('stop-') || k === 'denied'),
        ).toEqual([]);
        for (const queue of [
          original,
          key('first', 'idle'),
          otherAccount,
          otherThread,
        ])
          expect(await authority.finalize(queue, 'completed')).toBe(true);
        expect(stopped).toEqual(['original']);
      } finally {
        send.resolve();
        parent.resolve();
        await wiring.shutdown();
        await authority.shutdown();
        await source.close();
        await runtime.cleanup();
      }
    }, 30000);
  },
);
