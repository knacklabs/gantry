import type {
  InboundEvent,
  InboundQuestionReply,
} from '../../domain/ports/inbound-events.js';
import type { Api, Context } from 'grammy';

import { PERMISSION_APPROVAL_TIMEOUT_MS } from '../../config/index.js';
import { logger } from '../../infrastructure/logging/logger.js';
import type { ChannelOpts } from '../channel-provider.js';
import { resolveInteractionSettlementDelayMs } from '../interaction-settlement.js';
import { parseTextStyles } from '../../messaging/text-styles.js';
import { splitTelegramDeliveryTextWithLimits } from './channel-delivery-text-splitting.js';
import { escapeTelegramMarkdownV2 } from './telegram-markdown-v2-escape.js';
import { CHANNEL_STREAM_UPDATE_INTERVAL_MS } from '../channel-provider.js';
import type {
  PermissionApprovalDecisionMode,
  PermissionRememberCode,
  UserQuestionRequest,
} from '../../domain/types.js';
import {
  isDefinitiveTelegramEditTargetFailure,
  isTelegramMessageNotModified,
} from './progress-edit-failure.js';
import {
  TELEGRAM_MESSAGE_MAX_LENGTH,
  TELEGRAM_STREAM_CHUNK_MAX_LENGTH,
} from './text-limits.js';

export {
  TELEGRAM_MESSAGE_MAX_LENGTH,
  TELEGRAM_STREAM_CHUNK_MAX_LENGTH,
} from './text-limits.js';

export { splitTelegramTextByCodeUnits } from './channel-delivery-text-splitting.js';
export {
  escapeTelegramMarkdownV2,
  escapeTelegramMarkdownV2CodeSegment,
  escapeTelegramMarkdownV2LinkSegment,
  escapeTelegramMarkdownV2Literal,
  escapeTelegramMarkdownV2Plain,
} from './telegram-markdown-v2-escape.js';

export type TelegramChannelOpts = ChannelOpts;

export const TELEGRAM_GROUP_EDIT_INTERVAL_MS =
  CHANNEL_STREAM_UPDATE_INTERVAL_MS.telegram;
export const TELEGRAM_INLINE_BUTTON_TEXT_MAX_BYTES = 56;
// Keep question timeout aligned with permission approvals for now.
// This can be split into a separate config knob later if UX needs diverge.
export const TELEGRAM_USER_QUESTION_TIMEOUT_MS = PERMISSION_APPROVAL_TIMEOUT_MS;
export const TELEGRAM_PERMISSION_CALLBACK_PATTERN =
  /^perm:(allow_once|allow_persistent_rule|cancel|remember_allow_exact):([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})$/;
export const TELEGRAM_USER_QUESTION_CALLBACK_PATTERN =
  /^userq:(select|done|other):([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})(?::(\d+))?(?::(\d+))?$/;
export const TELEGRAM_DEAD_LETTER_ACTION_CALLBACK_PATTERN =
  /^dl:(retry|logs|pause|open)(?::(.+))?$/;

export function telegramPermissionCallbackData(
  mode: PermissionApprovalDecisionMode | PermissionRememberCode,
  callbackId: string,
): string {
  return `perm:${mode}:${callbackId}`;
}

export function parseTelegramPermissionCallbackData(value: string): {
  mode: PermissionApprovalDecisionMode | PermissionRememberCode;
  callbackId: string;
} | null {
  const match = TELEGRAM_PERMISSION_CALLBACK_PATTERN.exec(value);
  return match
    ? {
        mode: match[1] as
          | PermissionApprovalDecisionMode
          | PermissionRememberCode,
        callbackId: match[2]!,
      }
    : null;
}

export function sanitizeTelegramErrorMessage(
  err: unknown,
  botToken: string,
): string {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' &&
          err !== null &&
          'message' in err &&
          typeof (err as { message?: unknown }).message === 'string'
        ? ((err as { message: string }).message ?? '')
        : String(err);
  if (!message) return message;
  return message.split(botToken).join('[REDACTED_BOT_TOKEN]');
}

export type TelegramContext = Context;
export type ActiveGroupStreamState = {
  replyTo?: import('../../domain/types.js').MessageSendOptions['replyTo'];
  chatId: string;
  threadId?: number;
  generation?: number;
  rawBuffer: string;
  messageId?: number;
  lastFlushAt: number;
};
export type ActiveProgressState = {
  chatId: string;
  threadId?: number;
  messageId?: number;
  lastText: string;
  generation?: number;
  restored?: boolean;
};
export type PendingUserQuestionState = {
  callbackId: string;
  appId: string;
  requestId: string;
  sourceAgentFolder: string;
  questionIndex: number;
  questionHeader: string;
  questionText: string;
  promptText: string;
  /** Whether promptText is HTML (sent with parse_mode:'HTML') or plain text. */
  promptIsHtml: boolean;
  optionLabels: string[];
  multiSelect: boolean;
  selectedOptionIndexes: Set<number>;
  chatId: string;
  messageId: number;
  timer?: ReturnType<typeof setTimeout>;
  resolve: (selection: {
    selected: string | string[];
    progressRecorded?: boolean;
    answeredBy?: string;
  }) => void;
};
export type TelegramUserQuestionCallbackTarget = Pick<
  PendingUserQuestionState,
  'appId' | 'sourceAgentFolder' | 'requestId' | 'questionIndex'
>;

export function readTelegramQuestionReply(
  event: InboundEvent,
  providerAccountId: string | undefined,
): InboundQuestionReply | null {
  const update = event.payload as import('grammy/types').Update | null;
  const message = update?.message;
  const prompt = message?.reply_to_message;

  if (!providerAccountId || !message?.text || !prompt) return null;
  const rawChannelId = String(message.chat.id);
  const rawThreadId =
    message.message_thread_id == null
      ? null
      : String(message.message_thread_id);
  if (rawChannelId !== event.rawChannelId || rawThreadId !== event.rawThreadId)
    throw new Error('Question reply does not match its saved conversation');
  if (
    prompt.chat.id !== message.chat.id ||
    (prompt.message_thread_id ?? null) !== (message.message_thread_id ?? null)
  )
    return null;
  return {
    appId: event.appId,
    providerId: event.providerId,
    connectionId: event.connectionId,
    providerAccountId,
    rawChannelId,
    rawThreadId,
    promptMessageId: String(prompt.message_id),
    promptAuthorId: String(prompt.from?.id ?? ''),
    promptAuthorIsBot: prompt.from?.is_bot === true,
    referenceAlias:
      prompt.text?.match(
        /(?:^|\n)Question reference: (q[0-9a-f-]{36})$/,
      )?.[1] ?? null,
    actorId: String(message.from?.id ?? ''),
    answer: message.text,
  };
}

export function telegramQuestionCallbackId(): string {
  return `q${globalThis.crypto.randomUUID()}`;
}

export function createPendingTelegramUserQuestion(input: {
  callbackId: string;
  pendingKey: string;
  request: UserQuestionRequest;
  question: UserQuestionRequest['questions'][number];
  questionIndex: number;
  chatId: string;
  messageId: number;
  promptText: string;
  promptIsHtml: boolean;
  timeoutMs: number;
  pendingQuestions: Map<string, PendingUserQuestionState>;
  callbacks: Map<string, TelegramUserQuestionCallbackTarget>;
  finalize: (
    pending: PendingUserQuestionState,
    selection: string | string[],
    answeredBy: string,
    outcome: string,
  ) => Promise<void>;
}): Promise<{
  selected: string | string[];
  answeredBy?: string;
  progressRecorded?: boolean;
}> {
  return new Promise((resolve) => {
    const { expiresAt, permissionLane } =
      input.request as UserQuestionRequest & {
        expiresAt?: unknown;
        permissionLane?: 'interactive' | 'autonomous';
      };
    const settlementDelayMs = resolveInteractionSettlementDelayMs({
      expiresAt,
      permissionLane,
      fallbackTimeoutMs: input.timeoutMs,
    });
    const timer =
      settlementDelayMs !== undefined
        ? setTimeout(() => {
            const timedOut = input.pendingQuestions.get(input.pendingKey);
            if (!timedOut) return;
            // Fire-and-forget is intentional: timer callbacks must not block cleanup.
            void input.finalize(
              timedOut,
              timedOut.multiSelect ? [] : '',
              'system',
              'timed out',
            );
          }, settlementDelayMs)
        : undefined;
    input.pendingQuestions.set(input.pendingKey, {
      callbackId: input.callbackId,
      appId: input.request.appId || 'default',
      requestId: input.request.requestId,
      sourceAgentFolder: input.request.sourceAgentFolder,
      questionIndex: input.questionIndex,
      questionHeader: input.question.header,
      questionText: input.question.question,
      promptText: input.promptText,
      promptIsHtml: input.promptIsHtml,
      optionLabels: input.question.options.map((option) => option.label),
      multiSelect: input.question.multiSelect,
      selectedOptionIndexes: new Set<number>(),
      chatId: input.chatId,
      messageId: input.messageId,
      timer,
      resolve,
    });
    input.callbacks.set(input.callbackId, {
      appId: input.request.appId || 'default',
      sourceAgentFolder: input.request.sourceAgentFolder,
      requestId: input.request.requestId,
      questionIndex: input.questionIndex,
    });
  });
}

export function splitTelegramDeliveryText(
  text: string,
  softCodeUnitBudget = TELEGRAM_STREAM_CHUNK_MAX_LENGTH,
  hardCodeUnitLimit = TELEGRAM_MESSAGE_MAX_LENGTH,
): string[] {
  return splitTelegramDeliveryTextWithLimits(
    text,
    softCodeUnitBudget,
    hardCodeUnitLimit,
  );
}

export function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen)}...`;
}

export function telegramReplyParameters(ref?: string | null) {
  if (!ref || !/^\d+$/.test(ref)) return undefined;
  const id = Number(ref);
  return Number.isSafeInteger(id) && id > 0
    ? { message_id: id, allow_sending_without_reply: true }
    : undefined;
}

export function telegramThreadOptionsFromString(threadId?: string): {
  message_thread_id?: number;
} {
  if (!threadId) return {};
  if (!/^\d+$/.test(threadId)) return {};
  const parsedThreadId = Number.parseInt(threadId, 10);
  return Number.isSafeInteger(parsedThreadId) && parsedThreadId > 0
    ? { message_thread_id: parsedThreadId }
    : {};
}

export function truncateUtf8ToByteLimit(
  text: string,
  maxBytes: number,
): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const suffix = '...';
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  if (maxBytes <= suffixBytes) return suffix.slice(0, maxBytes);
  let out = '';
  for (const char of text) {
    const next = out + char;
    if (Buffer.byteLength(next, 'utf8') + suffixBytes > maxBytes) break;
    out = next;
  }
  return `${out}${suffix}`;
}

export function stripInternalTagsPreserveWhitespace(text: string): string {
  return text.replace(/<internal>[\s\S]*?<\/internal>/g, '');
}

export function formatTelegramStreamingText(
  rawText: string,
  done?: boolean,
): string {
  const text = stripInternalTagsPreserveWhitespace(rawText);
  if (!text) return '';
  return done ? parseTextStyles(text, 'telegram-html') : text;
}

export type TelegramSendMessageOptions = NonNullable<
  Parameters<Api['sendMessage']>[2]
>;

/**
 * Send a message with Telegram MarkdownV2, then plain text.
 */
export async function sendTelegramMessage(
  api: { sendMessage: Api['sendMessage'] },
  chatId: string | number,
  text: string,
  options: TelegramSendMessageOptions = {},
): Promise<void> {
  await sendTelegramMessageWithResult(api, chatId, text, options);
}

type TelegramMarkdownEscapeOptions = {
  preserveStyleMarkers?: boolean;
};

export async function sendTelegramMessageWithResult(
  api: { sendMessage: Api['sendMessage'] },
  chatId: string | number,
  text: string,
  options: TelegramSendMessageOptions = {},
  escapeOptions: TelegramMarkdownEscapeOptions = {},
): Promise<number | undefined> {
  try {
    const sent = await api.sendMessage(chatId, text, {
      ...options,
      parse_mode: 'MarkdownV2',
    });
    return (sent as { message_id?: number })?.message_id;
  } catch (errV2Raw) {
    logger.debug(
      { err: errV2Raw },
      'MarkdownV2 send failed, retrying with escaped text',
    );
  }

  try {
    const sent = await api.sendMessage(
      chatId,
      escapeTelegramMarkdownV2(text, escapeOptions),
      {
        ...options,
        parse_mode: 'MarkdownV2',
      },
    );
    return (sent as { message_id?: number })?.message_id;
  } catch (errV2Escaped) {
    logger.debug(
      { err: errV2Escaped },
      'Escaped MarkdownV2 send failed, falling back to plain text',
    );
  }

  const sent = await api.sendMessage(chatId, text, options);
  return (sent as { message_id?: number })?.message_id;
}

export async function editTelegramMessage(
  api: { editMessageText: Api['editMessageText'] },
  chatId: string | number,
  messageId: number,
  text: string,
  escapeOptions: TelegramMarkdownEscapeOptions = {},
  editOptions: Record<string, unknown> = {},
): Promise<void> {
  try {
    await api.editMessageText(chatId, messageId, text, {
      parse_mode: 'MarkdownV2',
      ...editOptions,
    });
    return;
  } catch (errV2Raw) {
    if (isTelegramMessageNotModified(errV2Raw)) return;
    if (isDefinitiveTelegramEditTargetFailure(errV2Raw)) throw errV2Raw;
    logger.debug(
      { err: errV2Raw },
      'MarkdownV2 edit failed, retrying with escaped text',
    );
  }

  try {
    await api.editMessageText(
      chatId,
      messageId,
      escapeTelegramMarkdownV2(text, escapeOptions),
      {
        parse_mode: 'MarkdownV2',
        ...editOptions,
      },
    );
    return;
  } catch (errV2Escaped) {
    if (isTelegramMessageNotModified(errV2Escaped)) return;
    if (isDefinitiveTelegramEditTargetFailure(errV2Escaped)) throw errV2Escaped;
    logger.debug(
      { err: errV2Escaped },
      'Escaped MarkdownV2 edit failed, falling back to plain text',
    );
  }

  try {
    await api.editMessageText(chatId, messageId, text, editOptions);
  } catch (errPlain) {
    if (isTelegramMessageNotModified(errPlain)) return;
    throw errPlain;
  }
}
