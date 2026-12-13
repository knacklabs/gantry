import {
  recoverDurablePermissionDecision,
  type DurablePermissionRecoveryReceipt,
  type DurablePermissionInteractionContext,
} from '../../application/interactions/pending-interaction-durability.js';
import type { PermissionApprovalDecisionMode } from '../../domain/types.js';
import type { PendingPermission } from './channel-permission-cancellation.js';
import { logger } from '../../infrastructure/logging/logger.js';
import { formatPermissionReceiptText } from '../permission-interaction.js';
import { escapeTelegramHtml } from './html-render.js';

export interface TelegramPermissionCallbackContext {
  callbackQuery?: {
    from?: {
      id?: number | string;
      first_name?: string;
      username?: string;
    };
    message?: {
      document?: unknown;
      message_id?: number;
      message_thread_id?: number;
      chat?: { id?: number | string };
    };
  };
  chat?: { id?: number | string };
  from?: {
    id?: number | string;
    first_name?: string;
    username?: string;
  };
  api: {
    editMessageCaption(
      chatId: string,
      messageId: number,
      options: Record<string, unknown>,
    ): Promise<unknown>;
    editMessageText(
      chatId: string,
      messageId: number,
      text: string,
      options: Record<string, unknown>,
    ): Promise<unknown>;
  };
  answerCallbackQuery: (input: {
    text: string;
    show_alert: boolean;
  }) => Promise<unknown>;
}

export async function resolveDurableTelegramPermissionCallback(input: {
  context: TelegramPermissionCallbackContext;
  appId: string;
  providerAlias: string;
  mode: PermissionApprovalDecisionMode;
  sanitizeErrorMessage: (err: unknown) => string;
  pendingPrompts: Map<string, PendingPermission>;
  isAuthorized: (
    approvalContextJid: string,
    userId: string,
    durable: DurablePermissionInteractionContext,
  ) => Promise<boolean>;
}): Promise<void> {
  const callbackQuery = input.context.callbackQuery;
  const message = callbackQuery?.message;
  const callbackChatId =
    message?.chat?.id?.toString() || input.context.chat?.id?.toString() || '';
  const messageId = message?.message_id;
  const userId =
    callbackQuery?.from?.id?.toString() ||
    input.context.from?.id?.toString() ||
    '';
  if (!callbackChatId || messageId === undefined || !userId) {
    await inactive(input.context);
    return;
  }
  const outcome = await recoverDurablePermissionDecision({
    locator: {
      kind: 'message',
      appId: input.appId,
      provider: 'telegram',
      conversationId: callbackChatId,
      externalMessageId: String(messageId),
      ...(message?.message_thread_id === undefined
        ? {}
        : { threadId: String(message.message_thread_id) }),
      providerAlias: input.providerAlias,
    },
    surfaceJid: `tg:${callbackChatId}`,
    incomingMode: input.mode,
    incomingApprover: userId,
    authorize: (durable) =>
      durable.approvalContextJid
        ? input.isAuthorized(durable.approvalContextJid, userId, durable)
        : Promise.resolve(false),
    terminalize: async (receipt) => {
      const updated = await terminalizeTelegramPermissionPrompt({
        context: input.context,
        chatId: callbackChatId,
        messageId,
        receipt,
        sanitizeErrorMessage: input.sanitizeErrorMessage,
      });
      if (receipt.status === 'resolved') {
        finishLiveTelegramPermissionWaiter(input.pendingPrompts, receipt);
      }
      return updated;
    },
    feedback: async (text) => {
      await input.context.answerCallbackQuery({
        text,
        show_alert: true,
      });
    },
  });
  if (
    outcome === 'resolved' ||
    outcome === 'inactive' ||
    outcome === 'already_decided'
  )
    await input.context.answerCallbackQuery({ text: '', show_alert: false });
}

function finishLiveTelegramPermissionWaiter(
  pendingPrompts: Map<string, PendingPermission>,
  receipt: Extract<DurablePermissionRecoveryReceipt, { status: 'resolved' }>,
): void {
  const scope = receipt.context.scope;
  for (const [alias, pending] of pendingPrompts) {
    if (
      pending.callback.scope.appId === scope.appId &&
      pending.callback.scope.sourceAgentFolder === scope.sourceAgentFolder &&
      pending.callback.scope.interactionId === scope.interactionId
    ) {
      clearTimeout(pending.timer);
      pendingPrompts.delete(alias);
      // Recovery already applied this claim. Free the resend waiter without
      // asking it to apply the same decision a second time.
      pending.resolve({
        ...receipt.decision,
        permissionCallbackClaim: undefined,
      });
      return;
    }
  }
}

async function terminalizeTelegramPermissionPrompt(input: {
  context: TelegramPermissionCallbackContext;
  chatId: string;
  messageId: number;
  receipt: DurablePermissionRecoveryReceipt;
  sanitizeErrorMessage: (err: unknown) => string;
}): Promise<boolean> {
  const text =
    input.receipt.status === 'expired' || !input.receipt.request
      ? (input.receipt.text ?? 'This request was already answered.')
      : formatPermissionReceiptText(
          input.receipt.request.requestId,
          input.receipt.request,
          input.receipt.decision,
        );
  try {
    if (input.context.callbackQuery?.message?.document)
      await input.context.api.editMessageCaption(
        input.chatId,
        input.messageId,
        { caption: text.slice(0, 1024), reply_markup: { inline_keyboard: [] } },
      );
    else
      await input.context.api.editMessageText(
        input.chatId,
        input.messageId,
        escapeTelegramHtml(text),
        {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [] },
        },
      );
    return true;
  } catch (err) {
    logger.debug(
      {
        requestId:
          input.receipt.status === 'resolved'
            ? input.receipt.context.requestId
            : undefined,
        err: input.sanitizeErrorMessage(err),
      },
      'Failed to update Telegram permission prompt message',
    );
    return true;
  }
}

async function inactive(
  context: TelegramPermissionCallbackContext,
): Promise<void> {
  await context.answerCallbackQuery({
    text: 'Permission request is no longer active.',
    show_alert: true,
  });
}
