import type { InboundEventCodec } from '../../domain/ports/inbound-events.js';
import { checkTelegramBudget } from '../telegram-file-download.js';
import { ASSISTANT_NAME } from '../../config/index.js';
import { logger } from '../../infrastructure/logging/logger.js';

import { readTelegramQuestionReply } from './channel-shared.js';
import { TelegramChannelPrompts } from './channel-prompts.js';
import {
  createTelegramCallbackContext,
  dispatchTelegramCallback,
  type TelegramCallbackChannel,
} from './callback-handlers.js';
import {
  createTelegramBotRuntime,
  registerTelegramBotCommands,
  registerTelegramInbox,
} from './bot-setup.js';
import { decodeTelegramMedia } from './media-ingestion.js';
import { clearRestoredTelegramProgressActions } from './extracted-helpers.js';
import {
  classifyTelegramMessage,
  decodeTelegramText,
  type TelegramUpdate,
  handleTelegramTextMessage,
} from './text-message-handler.js';
import { handleTelegramGroupMembershipUpdate } from './group-join-onboarding.js';

export abstract class TelegramChannelConnect extends TelegramChannelPrompts {
  readonly inboundCodec: InboundEventCodec = {
    classify: classifyTelegramMessage,
    readControl: (event) => event.control,
    unpack: async (event, context) => {
      checkTelegramBudget(context);
      if (event.kind === 'malformed') return { outcome: 'dropped' };
      const update = event.payload as TelegramUpdate;
      if (update.message?.text === undefined) {
        const attempt = {
          ...context,
          signal: AbortSignal.any([
            context.signal,
            AbortSignal.timeout(context.remainingMs()),
          ]),
        };
        const message = await decodeTelegramMedia({
          payload: event.payload,
          opts: this.opts,
          context: attempt,
          downloadFile: (fileId, folder, filename) =>
            this.downloadFile(fileId, folder, filename, attempt),
        });
        return message
          ? {
              outcome: 'message',
              value: { chatJid: message.chat_jid, message, destinations: [] },
            }
          : { outcome: 'dropped' };
      }
      const reply = readTelegramQuestionReply(
        event,
        this.opts.providerAccountId,
      );
      if (reply) {
        const answer = await this.handleInboundQuestionReply(reply, context);
        if (answer.outcome === 'handled') return { outcome: 'dropped' };
        if (answer.outcome !== 'not_a_question')
          throw new Error('Question reply claim expired');
      }
      const message = decodeTelegramText(event.payload);
      return {
        outcome: 'message',
        value: { chatJid: message.chat_jid, message, destinations: [] },
      };
    },
  };

  private async clearRestoredProgressActions(): Promise<void> {
    this.loadPersistedProgressMessages();
    await clearRestoredTelegramProgressActions({
      activeProgressMessages: this.activeProgressMessages,
      api: this.bot!.api,
      sanitizeErrorMessage: (err) => this.sanitizeErrorMessage(err),
    });
  }

  async connect(
    options: { inbound?: boolean; interactionCallbacks?: boolean } = {},
  ): Promise<void> {
    this.isStopping = false;
    this.interactionCallbacksEnabled =
      options.interactionCallbacks ?? options.inbound !== false;
    this.clearPollingRetryTimer();
    this.bot = createTelegramBotRuntime(this.botToken);
    const { saveInboundEvent, appId, inboundConnectionId } = this.opts;
    if (
      options.inbound !== false &&
      (inboundConnectionId || saveInboundEvent)
    ) {
      if (!saveInboundEvent || !appId || !inboundConnectionId)
        throw new Error('Telegram requires a bound inbox connection');
      registerTelegramInbox(this.bot, this.inboundCodec, saveInboundEvent, {
        appId,
        providerId: 'telegram',
        connectionId: inboundConnectionId,
      });
    }
    registerTelegramBotCommands(this.bot, ASSISTANT_NAME);

    const callbackChannel: TelegramCallbackChannel = {
      opts: this.opts,
      pendingPermissionPrompts: this.pendingPermissionPrompts,
      pendingUserQuestionCallbackIds: this.pendingUserQuestionCallbackIds,
      pendingUserQuestions: this.pendingUserQuestions,
      pendingUserQuestionOtherPrompts: this.pendingUserQuestionOtherPrompts,
      pendingUserQuestionKey: (...args) => this.pendingUserQuestionKey(...args),
      isTelegramApproverAuthorized: (...args) =>
        this.isTelegramApproverAuthorized(...args),
      finalizeUserQuestionPrompt: (...args) =>
        this.finalizeUserQuestionPrompt(...args),
      refreshUserQuestionPrompt: (...args) =>
        this.refreshUserQuestionPrompt(...args),
      claimAndResolvePermissionPrompt: (...args) =>
        this.claimAndResolvePermissionPrompt(...args),
      sanitizeErrorMessage: (err) => this.sanitizeErrorMessage(err),
    };
    this.bot.on('callback_query:data', async (rawContext: any) => {
      const data =
        typeof rawContext.callbackQuery?.data === 'string'
          ? rawContext.callbackQuery.data
          : '';
      const callbackContext = createTelegramCallbackContext({
        raw: rawContext,
        data,
        providerAccountId: this.opts.providerAccountId,
      });
      await dispatchTelegramCallback(callbackChannel, callbackContext);
    });

    if (options.inbound === false) {
      logger.info('Telegram outbound delivery client initialized');
      return;
    }

    this.bot.on('my_chat_member', (ctx) =>
      handleTelegramGroupMembershipUpdate({
        ctx,
        opts: this.opts,
      }),
    );

    if (!saveInboundEvent)
      this.bot.on('message:text', (ctx) =>
        handleTelegramTextMessage({
          ctx,
          opts: this.opts,
          tryResolveOther: (input) =>
            this.tryResolveUserQuestionOtherReply(input),
        }),
      );

    // Handle errors gracefully
    this.bot.catch((err) => {
      logger.error(
        { error: this.sanitizeErrorMessage(err) },
        'Telegram bot error',
      );
    });

    await this.clearRestoredProgressActions();
    this.startPolling();
  }
}
