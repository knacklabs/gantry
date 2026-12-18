import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

type InlineButton = { text: string; callback_data: string };
type SentMessage = {
  chatId: string;
  messageId: number;
  text: string;
  buttons: InlineButton[];
};
type EditedMessage = { chatId: string; messageId: number; text: string };
const telegram = vi.hoisted(() => ({
  sent: [] as SentMessage[],
  apiEdited: [] as EditedMessage[],
  callbackEdited: [] as EditedMessage[],
  deleted: [] as Array<{ chatId: string; messageId: number }>,
  handlers: new Map<string, Array<(ctx: unknown) => Promise<void>>>(),
  nextMessageId: 500,
  capturedSendFailures: 0,
  callbackEditFailures: 0,
}));

vi.mock('grammy', () => ({
  InputFile: class {},
  Bot: class {
    api = new Proxy(
      {
        config: { use: () => undefined },
        sendMessage: async (
          chatId: string | number,
          text: string,
          options?: { reply_markup?: { inline_keyboard?: InlineButton[][] } },
        ) => {
          const messageId = telegram.nextMessageId++;
          telegram.sent.push({
            chatId: String(chatId),
            messageId,
            text,
            buttons: options?.reply_markup?.inline_keyboard?.flat() ?? [],
          });
          if (telegram.capturedSendFailures > 0) {
            telegram.capturedSendFailures -= 1;
            throw new Error(
              'connection closed after Telegram accepted the message',
            );
          }
          return { message_id: messageId };
        },
        editMessageText: async (
          chatId: string | number,
          messageId: number,
          text: string,
        ) => {
          telegram.apiEdited.push({ chatId: String(chatId), messageId, text });
          return true;
        },
        deleteMessage: async (chatId: string | number, messageId: number) => {
          telegram.deleted.push({ chatId: String(chatId), messageId });
          return true;
        },
      } as Record<string, unknown>,
      {
        get: (target, name: string) =>
          name in target ? target[name] : async () => true,
      },
    );
    on(filter: string, handler: (ctx: unknown) => Promise<void>) {
      telegram.handlers.set(filter, [
        ...(telegram.handlers.get(filter) ?? []),
        handler,
      ]);
    }
    command() {}
    catch() {}
    use() {}
    start(options?: { onStart?: (info: unknown) => void }) {
      options?.onStart?.({ username: 'gantry_bot', id: 1 });
    }
    stop() {}
    isRunning() {
      return true;
    }
  },
}));

import * as pgSchema from '@core/adapters/storage/postgres/schema/index.js';
import { beginDurablePermissionInteraction } from '@core/application/interactions/durable-interaction-handler.js';
import {
  configurePendingInteractionDurability,
  recoverUndeliveredPermissionPrompts,
} from '@core/application/interactions/pending-interaction-durability.js';
import { TelegramChannel } from '@core/channels/telegram/channel-adapter.js';
import type { PermissionApprovalRequest } from '@core/domain/types.js';
import type { IpcDeps } from '@core/runtime/ipc-domain-types.js';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// reason: This delivery integration contract needs the configured Postgres test database.
const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const APP_ID = 'default';
const AGENT_ID = 'agent:main_agent';
const AGENT_FOLDER = 'main_agent';
const TARGET_JID = 'tg:100200301';
const PROVIDER_ACCOUNT = 'telegram_prompt_delivery';
const APPROVER_USER_ID = 223;
const conversationRoutes: IpcDeps['conversationRoutes'] = () => ({
  [TARGET_JID]: {
    name: 'Ops',
    folder: AGENT_FOLDER,
    trigger: '@Main',
    added_at: '2026-10-02T00:00:00.000Z',
    providerAccountId: PROVIDER_ACCOUNT,
  },
});

maybeDescribe('permission prompt delivery (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'perm_prompt_delivery',
    });
    configurePendingInteractionDurability({
      repository: runtime.repositories.workerCoordination,
    });
  }, 60_000);

  beforeEach(() => {
    telegram.sent.length = 0;
    telegram.apiEdited.length = 0;
    telegram.callbackEdited.length = 0;
    telegram.deleted.length = 0;
    telegram.handlers.clear();
    telegram.capturedSendFailures = 0;
    telegram.callbackEditFailures = 0;
  });

  afterAll(async () => {
    configurePendingInteractionDurability(null);
    if (runtime) await runtime.cleanup();
  });

  function makeRequest(
    requestId = `request-${randomUUID()}`,
  ): PermissionApprovalRequest {
    const invocationId = `invocation-${randomUUID()}`;
    return {
      requestId,
      appId: APP_ID,
      agentId: AGENT_ID,
      sourceAgentFolder: AGENT_FOLDER,
      invocationId,
      targetJid: TARGET_JID,
      approvalContextJid: TARGET_JID,
      toolName: 'Bash',
      toolInput: { command: 'gh repo list --limit 5' },
      decisionReason: 'List my newest repositories for the weekly note',
      decisionOptions: ['allow_once', 'cancel'],
      permissionLane: 'interactive',
    };
  }

  async function begin(request: PermissionApprovalRequest): Promise<boolean> {
    return beginDurablePermissionInteraction({
      request,
      sourceAgentFolder: request.sourceAgentFolder,
      invocationRun: `run:${request.invocationId}`,
      payload: {
        sourceAgentFolder: request.sourceAgentFolder,
        requestId: request.requestId,
        toolName: request.toolName,
        request,
      },
      callbackRoute: null,
    });
  }

  function connectTelegram() {
    // A restart replaces the old callback handler; durable aliases let the
    // replacement handle either copy.
    telegram.handlers.clear();
    const channel = new TelegramChannel('test-token', {
      appId: APP_ID,
      providerAccountId: PROVIDER_ACCOUNT,
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
      conversationRoutes,
      runtimeSettings: () =>
        ({
          providers: { telegram: { enabled: true } },
          providerAccounts: {
            [PROVIDER_ACCOUNT]: {
              provider: 'telegram',
              agentId: AGENT_FOLDER,
              label: 'Telegram',
              runtimeSecretRefs: { bot_token: 'env:TELEGRAM_BOT_TOKEN' },
            },
          },
          conversations: {
            ops: {
              providerAccount: PROVIDER_ACCOUNT,
              externalId: TARGET_JID.replace(/^tg:/, ''),
              kind: 'group',
              displayName: 'Ops',
              controlApprovers: [String(APPROVER_USER_ID)],
            },
          },
          bindings: {
            ops: { agent: AGENT_FOLDER, conversation: 'ops', trigger: '@Main' },
          },
        }) as never,
    } as never);
    return channel.connect().then(() => channel);
  }

  async function rowsFor(request: PermissionApprovalRequest) {
    const interactions = await runtime.service.db
      .select()
      .from(pgSchema.pendingInteractionsPostgres)
      .where(
        eq(pgSchema.pendingInteractionsPostgres.requestId, request.requestId),
      );
    const allPrompts = await runtime.service.db
      .select()
      .from(pgSchema.permissionPromptsPostgres)
      .where(
        eq(
          pgSchema.permissionPromptsPostgres.sourceAgentFolder,
          request.sourceAgentFolder,
        ),
      );
    const prompts = allPrompts.filter(
      (prompt) =>
        (prompt.renderedRequestJson as { requestId?: string }).requestId ===
        request.requestId,
    );
    return { interactions, prompts };
  }

  async function waitForCard(index: number): Promise<SentMessage> {
    await vi.waitFor(() => {
      expect(telegram.sent[index]?.buttons.length).toBeGreaterThan(0);
    });
    return telegram.sent[index]!;
  }

  async function waitForPromptLocator(
    request: PermissionApprovalRequest,
    message: SentMessage,
  ): Promise<void> {
    await vi.waitFor(async () => {
      const { prompts } = await rowsFor(request);
      expect(
        prompts.some(
          (prompt) =>
            prompt.externalPromptMessageId === String(message.messageId),
        ),
      ).toBe(true);
    });
  }

  async function waitForRows(request: PermissionApprovalRequest) {
    let rows: Awaited<ReturnType<typeof rowsFor>> | undefined;
    await vi.waitFor(
      async () => {
        rows = await rowsFor(request);
        expect(rows.interactions).toHaveLength(1);
        expect(rows.prompts).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
    return rows!;
  }

  async function tap(
    card: SentMessage,
    label = 'Allow once',
  ): Promise<string[]> {
    const button = card.buttons.find((candidate) => candidate.text === label);
    expect(button).toBeDefined();
    const answers: string[] = [];
    const callbackEdit = async (
      chatId: string | number,
      messageId: number,
      text: string,
    ) => {
      telegram.callbackEdited.push({ chatId: String(chatId), messageId, text });
      if (telegram.callbackEditFailures > 0) {
        telegram.callbackEditFailures -= 1;
        throw new Error('message edit was rejected');
      }
      return true;
    };
    const update = {
      callbackQuery: {
        id: `callback-${card.messageId}-${randomUUID()}`,
        data: button!.callback_data,
        message: {
          chat: { id: Number(card.chatId) },
          message_id: card.messageId,
        },
      },
      chat: { id: Number(card.chatId) },
      from: { id: APPROVER_USER_ID, first_name: 'Ravi' },
      answerCallbackQuery: async (answer?: { text?: string }) => {
        answers.push(answer?.text ?? '');
        return true;
      },
      editMessageText: async (
        text: string,
        _options: Record<string, unknown>,
      ) => callbackEdit(card.chatId, card.messageId, text),
      editMessageReplyMarkup: async () => true,
      api: {
        editMessageText: callbackEdit,
        deleteMessage: async (chatId: string | number, messageId: number) => {
          telegram.deleted.push({ chatId: String(chatId), messageId });
          return true;
        },
        sendMessage: async (
          chatId: string | number,
          text: string,
          _options: Record<string, unknown>,
        ) => {
          const messageId = telegram.nextMessageId++;
          telegram.sent.push({
            chatId: String(chatId),
            messageId,
            text,
            buttons: [],
          });
          return { message_id: messageId };
        },
      },
    };
    await Promise.all(
      (telegram.handlers.get('callback_query:data') ?? []).map((handler) =>
        handler(update),
      ),
    );
    return answers;
  }

  async function resendAfterRestart() {
    const channel = await connectTelegram();
    await recoverUndeliveredPermissionPrompts(APP_ID, (recoveredRequest) =>
      channel.requestPermissionApproval(TARGET_JID, recoveredRequest),
    );
    return channel;
  }

  it('crash after send keeps one waiting row and one prompt row, then resends once', async () => {
    const request = makeRequest();
    const duplicate = { ...request, requestId: `retry-${randomUUID()}` };
    expect(await begin(request)).toBe(true);
    expect(await begin(duplicate)).toBe(false);
    expect(duplicate.requestId).toBe(request.requestId);
    const initiallyRecorded = await rowsFor(request);
    expect(initiallyRecorded.interactions).toHaveLength(1);

    const firstChannel = await connectTelegram();
    telegram.capturedSendFailures = 1;
    await expect(
      firstChannel.requestPermissionApproval(TARGET_JID, request),
    ).resolves.toMatchObject({
      kind: 'delivery_failure',
      delivered: 'unknown',
    });
    const firstCopy = await waitForCard(0);
    const firstRows = await waitForRows(request);
    expect(firstRows.prompts[0]?.providerAliases).toHaveLength(1);

    const retryChannel = await resendAfterRestart();
    const resentCopy = await waitForCard(1);
    await waitForPromptLocator(request, resentCopy);
    expect(telegram.sent).toHaveLength(2);
    expect((await rowsFor(request)).prompts[0]?.providerAliases).toHaveLength(
      2,
    );

    await tap(firstCopy);
    const settled = await rowsFor(request);
    expect(settled.interactions).toHaveLength(1);
    expect(settled.interactions[0]?.status).toBe('resolved');
    expect(settled.prompts).toHaveLength(1);
    expect(settled.prompts[0]?.settlementState).toBe('settled');
    expect(telegram.sent).toHaveLength(2);
    expect(telegram.callbackEdited).toContainEqual(
      expect.objectContaining({
        messageId: firstCopy.messageId,
        text: expect.stringContaining('Approved for this run only'),
      }),
    );
    retryChannel.dropPendingInteraction('permission', request);
  }, 60_000);

  it('a second crash during resend does not send a third copy', async () => {
    const request = makeRequest();
    expect(await begin(request)).toBe(true);
    const firstChannel = await connectTelegram();
    telegram.capturedSendFailures = 1;
    await expect(
      firstChannel.requestPermissionApproval(TARGET_JID, request),
    ).resolves.toMatchObject({
      kind: 'delivery_failure',
      delivered: 'unknown',
    });
    await waitForCard(0);
    await waitForRows(request);

    telegram.capturedSendFailures = 1;
    const retryChannel = await resendAfterRestart();
    await waitForCard(1);
    expect(telegram.sent).toHaveLength(2);
    const afterSecondCrash = await waitForRows(request);
    expect(afterSecondCrash.interactions).toHaveLength(1);
    expect(afterSecondCrash.interactions[0]?.status).toBe('pending');
    expect(afterSecondCrash.prompts).toHaveLength(1);
    expect(afterSecondCrash.prompts[0]?.providerAliases).toHaveLength(2);
    expect(afterSecondCrash.prompts[0]?.externalPromptMessageId).toBeNull();

    const unexpectedThirdAttempt = vi.fn(
      (recoveredRequest: PermissionApprovalRequest) =>
        retryChannel.requestPermissionApproval(TARGET_JID, recoveredRequest),
    );
    await recoverUndeliveredPermissionPrompts(APP_ID, unexpectedThirdAttempt);
    expect(unexpectedThirdAttempt).not.toHaveBeenCalled();
    expect(telegram.sent).toHaveLength(2);
    expect((await rowsFor(request)).prompts[0]?.providerAliases).toHaveLength(
      2,
    );
  }, 60_000);

  it('concurrent taps on both copies settle the ask once without another message', async () => {
    const request = makeRequest();
    expect(await begin(request)).toBe(true);
    const firstChannel = await connectTelegram();
    telegram.capturedSendFailures = 1;
    await firstChannel.requestPermissionApproval(TARGET_JID, request);
    const firstCopy = await waitForCard(0);
    await waitForRows(request);
    const retryChannel = await resendAfterRestart();
    const resentCopy = await waitForCard(1);
    await waitForPromptLocator(request, resentCopy);

    await Promise.all([tap(firstCopy), tap(resentCopy, 'Deny')]);
    await vi.waitFor(async () => {
      expect((await rowsFor(request)).prompts[0]?.settlementState).toBe(
        'settled',
      );
    });
    const settled = await rowsFor(request);
    expect(settled.interactions).toHaveLength(1);
    const winner = settled.prompts[0]?.claimMode;
    expect(['allow_once', 'cancel']).toContain(winner);
    expect(settled.interactions[0]?.resolutionJson).toMatchObject({
      approved: winner === 'allow_once',
      mode: winner,
    });
    expect(settled.prompts).toHaveLength(1);
    expect(settled.prompts[0]?.settlementState).toBe('settled');
    expect(telegram.sent).toHaveLength(2);
    retryChannel.dropPendingInteraction('permission', request);
  }, 60_000);

  it('a lost message locator still lets its Telegram copy resolve the ask', async () => {
    const request = makeRequest();
    expect(await begin(request)).toBe(true);
    const sendingChannel = await connectTelegram();
    void sendingChannel.requestPermissionApproval(TARGET_JID, request);
    const card = await waitForCard(0);
    await waitForPromptLocator(request, card);
    sendingChannel.dropPendingInteraction('permission', request);

    const bound = await rowsFor(request);
    expect(bound.interactions).toHaveLength(1);
    expect(bound.prompts).toHaveLength(1);
    await runtime.service.db
      .update(pgSchema.permissionPromptsPostgres)
      .set({ externalPromptMessageId: null })
      .where(eq(pgSchema.permissionPromptsPostgres.id, bound.prompts[0]!.id));
    const recoveredChannel = await connectTelegram();
    await tap(card);
    const settled = await rowsFor(request);
    expect(settled.interactions).toHaveLength(1);
    expect(settled.interactions[0]?.status).toBe('resolved');
    expect(settled.prompts).toHaveLength(1);
    expect(settled.prompts[0]?.settlementState).toBe('settled');
    expect(telegram.sent).toHaveLength(1);
    expect(telegram.callbackEdited).toContainEqual(
      expect.objectContaining({
        messageId: card.messageId,
        text: expect.stringContaining('Approved for this run only'),
      }),
    );
    recoveredChannel.dropPendingInteraction('permission', request);
  }, 60_000);

  it('an already settled ask edits the other copy and sends no follow-up', async () => {
    const request = makeRequest();
    expect(await begin(request)).toBe(true);
    const sendingChannel = await connectTelegram();
    telegram.capturedSendFailures = 1;
    await sendingChannel.requestPermissionApproval(TARGET_JID, request);
    const firstCopy = await waitForCard(0);
    await waitForRows(request);
    sendingChannel.dropPendingInteraction('permission', request);

    const recoveryChannel = await connectTelegram();
    await recoverUndeliveredPermissionPrompts(APP_ID, (recoveredRequest) =>
      recoveryChannel.requestPermissionApproval(TARGET_JID, recoveredRequest),
    );
    const secondCopy = await waitForCard(1);
    await waitForPromptLocator(request, secondCopy);
    recoveryChannel.dropPendingInteraction('permission', request);

    const answeringChannel = await connectTelegram();
    await tap(firstCopy);
    const applied = await rowsFor(request);
    expect(applied.interactions[0]?.status).toBe('resolved');
    expect(applied.prompts[0]?.settlementState).toBe('settled');

    await tap(secondCopy);
    const duplicateAnswer = await rowsFor(request);
    expect(duplicateAnswer.interactions).toHaveLength(1);
    expect(duplicateAnswer.interactions[0]?.status).toBe('resolved');
    expect(duplicateAnswer.prompts).toHaveLength(1);
    expect(telegram.sent).toHaveLength(2);
    expect(telegram.callbackEdited).toContainEqual(
      expect.objectContaining({
        messageId: secondCopy.messageId,
        text: expect.stringContaining('This request was already answered.'),
      }),
    );
    answeringChannel.dropPendingInteraction('permission', request);
  }, 60_000);

  it('approval after restart logs an edit failure and sends no extra message', async () => {
    const request = makeRequest();
    expect(await begin(request)).toBe(true);
    const sendingChannel = await connectTelegram();
    void sendingChannel.requestPermissionApproval(TARGET_JID, request);
    const card = await waitForCard(0);
    await waitForPromptLocator(request, card);
    sendingChannel.dropPendingInteraction('permission', request);

    await connectTelegram();
    telegram.callbackEditFailures = 1;
    await tap(card);
    const settled = await rowsFor(request);
    expect(settled.interactions).toHaveLength(1);
    expect(settled.interactions[0]?.status).toBe('resolved');
    expect(settled.prompts).toHaveLength(1);
    expect(settled.prompts[0]?.settlementState).toBe('settled');
    expect(telegram.callbackEdited).toContainEqual(
      expect.objectContaining({
        messageId: card.messageId,
        text: expect.stringContaining('Approved for this run only'),
      }),
    );
    expect(telegram.sent).toHaveLength(1);
    expect(telegram.deleted).toHaveLength(0);
  }, 60_000);
});
