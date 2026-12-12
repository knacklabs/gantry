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
import type { InboundQuestionReply } from '@core/domain/ports/inbound-events.js';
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
      appId: 'default',
      providerId: 'telegram',
      connectionId: 'bot',
    };
    const account = 'telegram_main';
    const request = {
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
    const createChannel = () =>
      new TelegramChannel('42:secret', {
        appId: scope.appId,
        providerAccountId: account,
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
          sourceAgentFolder: 'main',
        }),
      ).toBe(true);
      const answer = channel.requestUserAnswer('tg:123', request);
      await vi.waitFor(() => expect(other).toMatch(/^userq:other:/));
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
    async function deliver(
      overrides: Partial<InboundQuestionReply>,
      expected: string,
      replay = false,
      receiver = restarted,
    ) {
      const reply: InboundQuestionReply = {
        ...scope,
        rawChannelId: '123',
        rawThreadId: '7',
        providerAccountId: account,
        promptMessageId: String(promptId),
        promptAuthorId: '42',
        promptAuthorIsBot: true,
        referenceAlias: prompt.split('reference: ')[1],
        actorId: '5',
        answer: 'Blue',
        ...overrides,
      };
      const eventKey = String(++seq);
      await inbox.save({
        ...scope,
        kind: 'message',
        rawChannelId: reply.rawChannelId,
        rawThreadId: reply.rawThreadId,
        rawMessageId: eventKey,
        eventKey,
        payload: reply,
        control: null,
      });
      const claim = async () => {
        const [event] = await inbox.claimHeads({ scope, limit: 1 });
        return {
          origin: {
            ...scope,
            eventId: event.id,
            seq: event.seq,
            rawChannelId: event.rawChannelId,
            rawThreadId: event.rawThreadId,
            claimToken: event.claimToken,
            deadlineAt: event.deadlineAt,
          },
          signal: new AbortController().signal,
          remainingMs: () => 10000,
        };
      };
      let context = await claim();
      if (replay) {
        await inbox.release(context.origin);
        expect(
          await receiver.handleInboundQuestionReply(reply, context),
        ).toEqual({ outcome: 'stale_claim' });
        expect((await read()).status).toBe('pending');
        context = await claim();
      }
      const result = await receiver.handleInboundQuestionReply(reply, context);
      expect(result.outcome).toBe(
        expected === 'missing' ? 'not_a_question' : 'handled',
      );
      if (replay) {
        expect(await read()).toMatchObject({
          status: 'resolved',
          approverRef: '5',
          resolutionJson: { answers: { 'Which colour?': 'Blue' } },
        });
        expect((await read()).payloadJson).toMatchObject({
          questionRecoveryEnvelope: {
            completedQuestionIndexes: [0],
            answers: { 'Which colour?': 'Blue' },
          },
        });
        await inbox.release(context.origin);
        context = await claim();
        expect(
          await createChannel().handleInboundQuestionReply(reply, context),
        ).toEqual({ outcome: 'handled' });
      }
      expect(await inbox.settle(context.origin)).toEqual({
        outcome: 'applied',
      });
      expect(
        (await inbox.get(context.origin.eventId, scope.appId))?.routeReceipts,
      ).toEqual(
        expected === 'missing'
          ? []
          : [
              {
                providerAccountId: account,
                agentId: 'agent:main',
                conversationId: 'tg:123',
                threadId: '7',
                targetTurnId: null,
                commandId: null,
                outcome: expected,
              },
            ],
      );
    }
    try {
      await runtime.service.db
        .insert(appsPostgres)
        .values({ id: scope.appId, slug: scope.appId, name: scope.appId })
        .onConflictDoNothing();
      configurePendingInteractionDurability({
        repository: runtime.repositories.workerCoordination,
      });
      await channel.connect({ inbound: false, interactionCallbacks: true });
      await open();
      expect(notices).toContain(
        'Could not start a free-text reply. Tap Other again.',
      );
      channel.dropPendingInteraction('question', request);
      await deliver({ rawThreadId: '8' }, 'missing');
      await deliver({ rawChannelId: '124' }, 'missing');
      await deliver({ providerAccountId: 'another' }, 'missing');
      await deliver({ promptAuthorId: '43' }, 'missing');
      await deliver({ referenceAlias: 'unrelated' }, 'missing');
      await deliver({ actorId: '6' }, 'refused');
      expect((await read()).status).toBe('pending');
      await deliver({ promptAuthorId: '43', referenceAlias: null }, 'dropped');
      await deliver({ referenceAlias: null }, 'answered', true);
      await deliver({ answer: 'Green' }, 'dropped');
      expect((await read()).payloadJson).toMatchObject({
        questionRecoveryEnvelope: { answers: { 'Which colour?': 'Blue' } },
      });

      loseResponse = false;
      other = '';
      request.requestId = 'fresh';
      const live = await open();
      expect(notices).toContain('Reply with your answer.');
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
      await runtime.cleanup();
    }
  },
);
