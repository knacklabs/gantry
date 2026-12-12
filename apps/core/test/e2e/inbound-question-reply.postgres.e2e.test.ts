import type { AppId } from '@core/domain/app/app.js';
import type { AgentRunId } from '@core/domain/events/events.js';
import type {
  AgentId,
  AgentConfigVersionId,
  LlmProfileId,
} from '@core/domain/agent/agent.js';
import type { ExecutionProviderId } from '@core/domain/sessions/sessions.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInboundUnpackWiring } from '@core/app/bootstrap/inbound-unpack-wiring.js';
import { DEFAULT_LLM_PROFILE_ID } from '@core/adapters/storage/postgres/seeds.js';
import { liveTurnCommandsPostgres as commands } from '@core/adapters/storage/postgres/schema/live-turns.js';
import { LiveTurnAuthority } from '@core/runtime/live-turn-authority.js';
import {
  createIpcResponseSigningKeyPair,
  verifyIpcResponsePayload,
} from '@core/infrastructure/ipc/response-signing.js';
import {
  responseSigningKeyId,
  sealIpcResponseSigningPrivateKey,
} from '@core/runtime/ipc-auth.js';
import { Response } from 'node-fetch';
import { appsPostgres } from '@core/adapters/storage/postgres/schema/apps.js';
import { eq } from 'drizzle-orm';
import type { Bot } from 'grammy';
import { expect, it, vi } from 'vitest';

import { PostgresInboundEventRepository } from '@core/adapters/storage/postgres/repositories/inbound-event-repository.postgres.js';
import { pendingInteractionsPostgres as questions } from '@core/adapters/storage/postgres/schema/worker-coordination.js';
import {
  finishDurableQuestionInteraction,
  beginDurableQuestionInteraction,
} from '@core/application/interactions/durable-interaction-handler.js';
import { configurePendingInteractionDurability } from '@core/application/interactions/pending-interaction-durability.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { TelegramChannel } from '@core/channels/telegram/channel-adapter.js';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

const telegram: { bot?: Bot } = {};
let other: string;
let prompt: string;
let promptId = 87;
let loseResponse = true;
const notices: string[] = [];
// Telegram accepts the prompt but the process never gets its message id.
vi.mock('grammy', async (load) => {
  const grammy = await load<typeof import('grammy')>();
  return {
    ...grammy,
    Bot: class extends grammy.Bot {
      constructor(token: string) {
        super(token, {
          client: {
            fetch: async (url, init) => {
              const payload = JSON.parse(String(init?.body));
              if (String(url).endsWith('/sendMessage')) {
                const markup = payload.reply_markup;
                if (markup?.inline_keyboard) {
                  other = markup.inline_keyboard.at(-1)[0].callback_data;
                } else if (markup?.force_reply) {
                  prompt = payload.text;
                  promptId++;
                  if (loseResponse)
                    return Response.json({
                      ok: false,
                      error_code: 400,
                      description: 'No message id available',
                    });
                } else notices.push(payload.text);
                return Response.json({
                  ok: true,
                  result: { message_id: markup?.force_reply ? promptId : 77 },
                });
              }
              if (String(url).endsWith('/answerCallbackQuery'))
                notices.push(payload.text);
              return Response.json({ ok: true, result: true });
            },
          },
        });
        telegram.bot = this;
        this.botInfo = {
          id: 42,
          is_bot: true,
          username: 'testbot',
          first_name: 'Test',
        } as typeof this.botInfo;
      }
    },
  };
});

// reason: the isolated runtime needs the nightly Postgres database.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'answers a Telegram question once across restart and settlement replay',
  async () => {
    const runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'question_reply',
    });
    const scope = {
      appId: 'default' as AppId,
      providerId: 'telegram',
      connectionId: 'bot',
    };
    const account = 'telegram_main';
    const {
      liveTurns,
      workerCoordination: coordination,
      agents,
      agentConfigs,
      agentRuns,
    } = runtime.repositories;
    const authority = new LiveTurnAuthority({
      leaseDeps: { liveTurns, coordination, workerInstanceId: 'worker' },
      slotCapacity: () => 1,
      ownerPollMs: 250,
    });
    const runId = 'waiting' as AgentRunId;
    const turnId = 'telegram-turn';
    const keys = createIpcResponseSigningKeyPair();
    const callbackRoute = {
      ipcBaseDir: runtime.artifactRoot,
      threadId: '7',
      responseKeyId: responseSigningKeyId(keys.publicKeyPem),
      responsePrivateKeySeal: sealIpcResponseSigningPrivateKey(
        keys.privateKeyPem,
      ),
    };
    const request = {
      runId: runId as string | undefined,
      requestId: 'colour',
      sourceAgentFolder: 'main',
      targetJid: 'tg:123',
      threadId: '7',
      providerAccountId: account,
      questions: [
        {
          header: 'Colour',
          question: 'Which colour?',
          options: [{ label: 'Red', description: 'Warm' }],
          multiSelect: false,
        },
      ],
    };
    const createChannel = (providerAccountId = account) =>
      new TelegramChannel('42:secret', {
        appId: scope.appId,
        providerAccountId,
        inboundConnectionId: scope.connectionId,
        onMessage: async () => {
          throw new Error('Unexpected chat message');
        },
        onChatMetadata: async () => {},
        conversationRoutes: () => ({}),
        runtimeSettings: () => ({
          ...createDefaultRuntimeSettings(),
          providerAccounts: {
            [account]: {
              provider: 'telegram',
              agentId: 'main',
              label: 'Telegram',
              runtimeSecretRefs: {},
            },
          },
          conversations: {
            group: {
              providerAccount: account,
              externalId: '123',
              kind: 'group',
              displayName: 'Group',
              senderPolicy: { allow: '*', mode: 'trigger' },
              controlApprovers: ['5'],
              installedAgents: {},
            },
          },
          bindings: {
            main: {
              agent: 'main',
              conversation: 'group',
              trigger: '@testbot',
              requiresTrigger: true,
              memoryScope: 'conversation',
              threadId: '7',
              addedAt: '2024-01-01T00:00:00.000Z',
            },
          },
        }),
      });
    const channel = createChannel();
    const restarted = createChannel();
    const inbox = new PostgresInboundEventRepository(runtime.service.db);
    let seq = 0;
    const read = async () =>
      (
        await runtime.service.db
          .select()
          .from(questions)
          .where(eq(questions.requestId, request.requestId))
      )[0];
    async function open() {
      expect(
        await beginDurableQuestionInteraction({
          request,
          callbackRoute,
          sourceAgentFolder: 'main',
        }),
      ).toBe(true);
      let delivered = false;
      const answer = channel.requestUserAnswer('tg:123', request, () => {
        delivered = true;
      });
      await vi.waitFor(() => expect(delivered).toBe(true));
      expect(other).toMatch(/^userq:other:/);
      await telegram.bot!.handleUpdate({
        update_id: 1,
        callback_query: {
          id: 'tap',
          chat_instance: 'chat',
          data: other,
          from: { id: 5, is_bot: false, first_name: 'Owner' },
          message: {
            message_id: 77,
            date: 1,
            chat: { id: 123, type: 'supergroup', title: 'Group' },
            message_thread_id: 7,
          },
        },
      });
      expect(prompt).toBe(
        `Reply to this message with your answer.\nQuestion reference: ${other.split(':')[2]}`,
      );
      return { answer };
    }
    const controls = runtime.createInboundControlRepository();
    const ordinary: string[] = [];
    let interrupt = false;
    const wiring = createInboundUnpackWiring({
      repository: () => inbox,
      destinations: () => [],
      worker: () => ({
        controlRepository: controls,
        warn: console.warn,
        control: async () => {
          throw new Error('Unexpected control');
        },
        reclaim: async () => {},
        handoff: async (_event, _result, context) => {
          if (interrupt)
            await new Promise<void>((resolve) =>
              context.signal.addEventListener('abort', () => resolve(), {
                once: true,
              }),
            );
          return { outcome: 'applied' };
        },
      }),
    });
    function start(receiver: TelegramChannel) {
      const binding = wiring.bind(scope, [account]);
      binding.start({
        handleInboundQuestionReply: receiver.handleInboundQuestionReply,
        classify: () => {
          throw new Error('Already saved');
        },
        readControl: () => null,
        unpack: async (event) => {
          ordinary.push(event.eventKey);
          return { outcome: 'dropped' };
        },
      });
      return binding;
    }
    async function deliver(
      overrides: Partial<{
        rawThreadId: string;
        rawChannelId: string;
        providerAccountId: string;
        promptAuthorId: string;
        referenceAlias: string | null;
        actorId: string;
        answer: string;
        promptMessageId: string;
      }>,
      expected: string,
      replay = false,
      receiver = restarted,
    ) {
      const eventKey = String(++seq);
      const rawChannelId = overrides.rawChannelId ?? '123';
      const rawThreadId = overrides.rawThreadId ?? '7';
      const chat = {
        id: Number(rawChannelId),
        type: 'supergroup',
        title: 'Group',
      };
      const message = { chat, message_thread_id: Number(rawThreadId), date: 1 };
      const payload = {
        update_id: seq,
        message: {
          ...message,
          message_id: seq,
          from: {
            id: Number(overrides.actorId ?? 5),
            is_bot: false,
            first_name: 'Owner',
          },
          text: overrides.answer ?? 'Blue',
          reply_to_message: {
            ...message,
            message_id: Number(overrides.promptMessageId ?? promptId),
            from: {
              id: Number(overrides.promptAuthorId ?? 42),
              is_bot: true,
              first_name: 'Test',
            },
            text:
              overrides.referenceAlias === undefined
                ? prompt
                : overrides.referenceAlias === null
                  ? 'Answer'
                  : 'Question reference: ' + overrides.referenceAlias,
          },
        },
      };
      const saved = await wiring.bind(scope, [account]).save({
        ...scope,
        kind: 'message',
        rawChannelId,
        rawThreadId,
        rawMessageId: eventKey,
        eventKey,
        payload,
        control: null,
      });
      if (saved.outcome !== 'saved')
        throw new Error('Telegram update was not saved');
      const get = () => inbox.get(saved.event.id, scope.appId);
      if (replay) {
        const [claim] = await inbox.claimHeads({ scope, limit: 1 });
        const origin = { ...claim, eventId: claim.id };
        await inbox.release(origin);
        expect(
          await receiver.handleInboundQuestionReply(claim, {
            origin,
            signal: new AbortController().signal,
            remainingMs: () => 10000,
          }),
        ).toEqual({ outcome: 'stale_claim' });
        expect((await read()).status).toBe('pending');
      }
      interrupt = replay;
      const binding = start(
        overrides.providerAccountId
          ? createChannel(overrides.providerAccountId)
          : receiver,
      );
      if (replay) {
        await vi.waitFor(async () =>
          expect((await get())?.routeReceipts[0]?.outcome).toBe('answered'),
        );
        await binding.shutdown();
        await vi.waitFor(async () =>
          expect((await get())?.state).toBe('pending'),
        );
        expect(await read()).toMatchObject({
          status: 'resolved',
          approverRef: '5',
          resolutionJson: { answers: { 'Which colour?': 'Blue' } },
          payloadJson: {
            questionRecoveryEnvelope: {
              completedQuestionIndexes: [0],
              answers: { 'Which colour?': 'Blue' },
            },
          },
        });
        interrupt = false;
        start(createChannel());
      }
      await vi.waitFor(
        async () => expect((await get())?.state).toBe('completed'),
        { timeout: 5000 },
      );
      const event = await get();
      expect(ordinary.includes(eventKey)).toBe(expected === 'missing');
      expect(event?.routeReceipts).toEqual(
        expected === 'missing'
          ? []
          : [
              {
                providerAccountId: account,
                agentId: 'agent:main',
                conversationId: 'tg:123',
                threadId: '7',
                targetTurnId: replay ? turnId : null,
                commandId: replay ? expect.any(String) : null,
                outcome: expected,
              },
            ],
      );
      if (replay) expect(event?.attempts).toBeGreaterThanOrEqual(3);
      await wiring.shutdown();
    }
    try {
      await runtime.service.db
        .insert(appsPostgres)
        .values({ id: scope.appId, slug: scope.appId, name: scope.appId })
        .onConflictDoNothing();
      const createdAt = new Date().toISOString();
      const agentId = 'agent:main' as AgentId;
      const configVersionId = 'config-main' as AgentConfigVersionId;
      const llmProfileId = DEFAULT_LLM_PROFILE_ID as LlmProfileId;
      await agents.saveAgent({
        id: agentId,
        appId: scope.appId,
        name: 'Main',
        status: 'active',
        createdAt,
        updatedAt: createdAt,
      });
      await agentConfigs.saveConfigVersion({
        id: configVersionId,
        appId: scope.appId,
        agentId,
        version: 1,
        promptProfileRef: 'main',
        llmProfileId,
        toolIds: [],
        skillIds: [],
        permissionPolicyIds: [],
        runtimeLimits: {},
        createdAt,
      });
      await agentRuns.saveAgentRun({
        id: runId,
        appId: scope.appId,
        agentId,
        configVersionId,
        llmProfileId,
        executionProviderId:
          'anthropic:claude-agent-sdk' as ExecutionProviderId,
        permissionDecisionIds: [],
        cause: 'message',
        status: 'running',
        createdAt,
      });
      await coordination.registerWorker({ id: 'worker', bootNonce: 'nonce' });
      expect(
        (
          await authority.admit({
            queueJid: request.targetJid,
            scope: {
              appId: scope.appId,
              agentSessionId: 'session',
              conversationId: request.targetJid,
              threadId: '7',
            },
            turnId,
            runId,
          })
        ).outcome,
      ).toBe('claimed');
      configurePendingInteractionDurability({
        repository: coordination,
        liveTurns,
      });
      await channel.connect({ inbound: false, interactionCallbacks: true });
      await open();
      expect(notices).toContain(
        'Could not start a free-text reply. Tap Other again.',
      );
      channel.dropPendingInteraction('question', request);
      await channel.disconnect();
      await deliver({ rawThreadId: '8' }, 'missing');
      await deliver({ rawChannelId: '124' }, 'missing');
      await deliver({ providerAccountId: 'another' }, 'missing');
      await deliver({ promptAuthorId: '43' }, 'missing');
      await deliver({ referenceAlias: 'q' + crypto.randomUUID() }, 'missing');
      await deliver({}, 'answered', true);
      await deliver({ answer: 'Green' }, 'dropped');
      await vi.waitFor(
        async () => {
          const rows = await runtime.service.db
            .select()
            .from(commands)
            .where(eq(commands.liveTurnId, turnId));
          expect(rows).toMatchObject([
            { commandType: 'interaction_resolved', status: 'applied' },
          ]);
        },
        { timeout: 5000 },
      );
      const { signature, ...responsePayload } = JSON.parse(
        await readFile(
          join(runtime.artifactRoot, 'main', 'user-answers', 'colour.json'),
          'utf8',
        ),
      );
      expect(
        verifyIpcResponsePayload(keys.publicKeyPem, responsePayload, signature),
      ).toBe(true);
      expect(responsePayload).toEqual({
        requestId: 'colour',
        answeredBy: '5',
        answers: { 'Which colour?': 'Blue' },
      });
      request.runId = undefined;
      expect((await read()).payloadJson).toMatchObject({
        questionRecoveryEnvelope: { answers: { 'Which colour?': 'Blue' } },
      });

      await channel.connect({ inbound: false, interactionCallbacks: true });
      loseResponse = false;
      other = '';
      request.requestId = 'fresh';
      const live = await open();
      expect(notices).toContain('Reply with your answer.');
      await deliver({ promptAuthorId: '43', referenceAlias: null }, 'dropped');
      await deliver({ actorId: '6' }, 'refused', false, channel);
      expect((await read()).status).toBe('pending');
      expect(notices).toContain(
        'Only a conversation control approver can answer.',
      );
      await deliver({ referenceAlias: null }, 'answered', false, channel);
      const response = await live.answer;
      expect(response.answers).toEqual({ 'Which colour?': 'Blue' });
      expect(
        await finishDurableQuestionInteraction({
          request,
          response,
          sourceAgentFolder: 'main',
        }),
      ).toBe(true);
      other = '';
      request.requestId = 'expired';
      await open();
      channel.dropPendingInteraction('question', request);
      await runtime.service.db
        .update(questions)
        .set({ expiresAt: new Date(0).toISOString() })
        .where(eq(questions.requestId, request.requestId));
      await deliver({ referenceAlias: null }, 'dropped');
      other = '';
      request.requestId = 'cancelled';
      await open();
      channel.dropPendingInteraction('question', request);
      await runtime.service.db
        .update(questions)
        .set({ status: 'cancelled' })
        .where(eq(questions.requestId, request.requestId));
      const cancelledPrompt = String(promptId);
      other = '';
      await open();
      await deliver(
        { promptMessageId: cancelledPrompt, referenceAlias: null },
        'dropped',
      );
      expect((await read()).status).toBe('pending');
    } finally {
      channel.dropPendingInteraction('question', request);
      await channel.disconnect();
      configurePendingInteractionDurability(null);
      await wiring.shutdown();
      await authority.shutdown();
      await runtime.cleanup();
    }
  },
);
