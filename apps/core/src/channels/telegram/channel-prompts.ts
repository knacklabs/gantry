import type {
  InboundAttemptContext,
  InboundQuestionReplyHandler,
} from '../../domain/ports/inbound-events.js';
import path from 'path';
import { InputFile } from 'grammy';
import { resolveWorkspaceFolderPath } from '../../platform/workspace-folder.js';
import { logger } from '../../infrastructure/logging/logger.js';
import { ensurePrivateDirSync } from '../../shared/private-fs.js';
import {
  PermissionApprovalDecision,
  PermissionApprovalRequest,
  UserQuestionCancellation,
  UserQuestionRequest,
} from '../../domain/types.js';
import {
  checkTelegramBudget,
  type TelegramDownloadedFile,
  writeTelegramFetchResponseToFile,
} from '../telegram-file-download.js';
import { permissionButtonLabel } from '../permission-interaction.js';
import { buildPermissionPromptParts } from '../permission-interaction.js';
import { permissionDecisionOptions } from '../permission-card-affordances.js';
import {
  escapeTelegramHtml,
  renderPermissionPromptHtml,
  renderUserQuestionPromptHtml,
} from './html-render.js';
import { TelegramChannelPolling } from './channel-polling.js';
import {
  PendingUserQuestionState,
  TELEGRAM_INLINE_BUTTON_TEXT_MAX_BYTES,
  TELEGRAM_MESSAGE_MAX_LENGTH,
  telegramPermissionCallbackData,
  telegramThreadOptionsFromString,
  truncateUtf8ToByteLimit,
} from './channel-shared.js';
import { claimAndSettleTelegramPermissionPrompt } from './permission-prompt-settlement.js';
import {
  cancelMatchingPendingQuestions,
  type InteractionCancellationResult,
} from '../interaction-settlement.js';
export abstract class TelegramChannelPrompts extends TelegramChannelPolling {
  abstract readonly handleInboundQuestionReply: InboundQuestionReplyHandler;

  protected pendingUserQuestionKey(
    appId: string,
    sourceAgentFolder: string,
    requestId: string,
    questionIndex: number,
  ): string {
    return JSON.stringify([appId, sourceAgentFolder, requestId, questionIndex]);
  }
  async cancelPendingQuestion(
    cancellation: UserQuestionCancellation,
  ): Promise<InteractionCancellationResult> {
    return cancelMatchingPendingQuestions({
      cancellation,
      pending: this.pendingUserQuestions.values(),
      request: (pending) => ({
        requestId: pending.requestId,
        appId: pending.appId,
        sourceAgentFolder: pending.sourceAgentFolder,
      }),
      settle: (pending, reason) =>
        this.finalizeUserQuestionPrompt(
          pending,
          pending.multiSelect ? [] : '',
          undefined,
          reason,
        ),
    });
  }
  protected formatUserQuestionButtonLabel(
    optionLabel: string,
    optionIndex: number,
    multiSelect: boolean,
    isSelected: boolean,
  ): string {
    const ordinal = `${optionIndex + 1}. `;
    const selectedPrefix = multiSelect && isSelected ? '✅ ' : '';
    const prefix = `${selectedPrefix}${ordinal}`;
    const availableBytes = Math.max(
      8,
      TELEGRAM_INLINE_BUTTON_TEXT_MAX_BYTES - Buffer.byteLength(prefix, 'utf8'),
    );
    const trimmedLabel = optionLabel.trim() || `Option ${optionIndex + 1}`;
    const safeLabel = truncateUtf8ToByteLimit(trimmedLabel, availableBytes);
    return `${prefix}${safeLabel}`;
  }
  protected buildUserQuestionKeyboard(
    callbackId: string,
    question: UserQuestionRequest['questions'][number],
    selectedOptionIndexes: Set<number>,
  ): {
    inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
  } {
    const inline_keyboard: Array<
      Array<{ text: string; callback_data: string }>
    > = question.options.map((option, optionIndex) => {
      const isSelected = selectedOptionIndexes.has(optionIndex);
      return [
        {
          text: this.formatUserQuestionButtonLabel(
            option.label,
            optionIndex,
            question.multiSelect,
            isSelected,
          ),
          callback_data: `userq:select:${callbackId}:${optionIndex}`,
        },
      ];
    });
    if (question.multiSelect) {
      const selectedCount = selectedOptionIndexes.size;
      inline_keyboard.push([
        {
          text: selectedCount > 0 ? `Done (${selectedCount})` : 'Done',
          callback_data: `userq:done:${callbackId}`,
        },
      ]);
    }
    inline_keyboard.push([
      {
        text: '✏️ Other',
        callback_data: `userq:other:${callbackId}`,
      },
    ]);
    return { inline_keyboard };
  }

  protected async sendPermissionPromptMessage(input: {
    chatId: string;
    request: PermissionApprovalRequest;
    callbackId: string;
    threadOpts: { message_thread_id?: number };
    // Fired immediately before the FIRST Telegram API call: everything
    // before it is local preparation and stays retryable (0128
    // transmission boundary).
    onTransmissionBegin?: () => void;
  }): Promise<{ message_id: number; isDocument?: boolean }> {
    if (!this.bot) throw new Error('Telegram bot is not connected');
    const parts = buildPermissionPromptParts(input.request);
    const { fullView } = parts;
    const replyMarkup = {
      inline_keyboard: permissionDecisionOptions(input.request).map((mode) => [
        {
          text: permissionButtonLabel(mode),
          callback_data: telegramPermissionCallbackData(mode, input.callbackId),
        },
      ]),
    };
    const promptHtml = renderPermissionPromptHtml(parts, {
      includeFullView: Boolean(fullView),
    });
    input.onTransmissionBegin?.();
    if (
      (fullView && fullView.content.length > 3200) ||
      promptHtml.length > TELEGRAM_MESSAGE_MAX_LENGTH
    ) {
      return this.sendPermissionReviewDocument({
        chatId: input.chatId,
        filename: fullView?.filename ?? 'permission.txt',
        content: [
          parts.title,
          ...parts.bodyLines,
          ...parts.contextLines,
          fullView?.content,
        ]
          .filter(Boolean)
          .join('\n'),
        caption: parts.title,
        replyMarkup,
        threadOpts: input.threadOpts,
      });
    }
    return this.bot.api.sendMessage(input.chatId, promptHtml, {
      ...input.threadOpts,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: replyMarkup,
    });
  }
  private async sendPermissionReviewDocument(input: {
    chatId: string;
    filename: string;
    content: string;
    caption: string;
    replyMarkup: {
      inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
    };
    threadOpts: { message_thread_id?: number };
  }): Promise<{ message_id: number; isDocument?: boolean }> {
    if (!this.bot) throw new Error('Telegram bot is not connected');
    const content = Buffer.from(input.content, 'utf8');
    const result = await this.bot.api.sendDocument(
      input.chatId,
      new InputFile(content, input.filename),
      {
        ...input.threadOpts,
        caption: input.caption.slice(0, 1024),
        reply_markup: input.replyMarkup,
      },
    );
    if (result.message_id === undefined) {
      throw new Error('Telegram did not accept the permission full view');
    }
    return { message_id: result.message_id, isDocument: true };
  }
  private telegramConversationMatchesChat(
    conversation: { providerAccount: string; externalId: string } | undefined,
    providerAccounts: Record<string, { provider: string } | undefined>,
    providerAccountId: string | undefined,
    chatId: string,
  ): boolean {
    if (!conversation || conversation.providerAccount !== providerAccountId)
      return false;
    const connection = providerAccounts[conversation.providerAccount];
    if (connection?.provider !== 'telegram') return false;
    const externalId = conversation.externalId.trim();
    return externalId === chatId || externalId === `tg:${chatId}`;
  }
  protected async sendUserQuestionPromptMessage(input: {
    chatId: string;
    requestId: string;
    questionIndex: number;
    callbackId: string;
    question: UserQuestionRequest['questions'][number];
    threadOpts: { message_thread_id?: number };
  }): Promise<{
    messageId: number;
    promptText: string;
    promptIsHtml: boolean;
  }> {
    if (!this.bot) throw new Error('Telegram bot is not connected');
    const htmlPrompt = renderUserQuestionPromptHtml(input.question);
    const plainPrompt = formatTelegramUserQuestionPlainText(input.question);
    const replyMarkup = this.buildUserQuestionKeyboard(
      input.callbackId,
      input.question,
      new Set<number>(),
    );
    let promptText = htmlPrompt;
    let promptIsHtml = true;
    const sent = await this.bot.api
      .sendMessage(input.chatId, htmlPrompt, {
        ...input.threadOpts,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: replyMarkup,
      })
      .catch((htmlErr) => {
        logger.warn(
          {
            requestId: input.requestId,
            questionIndex: input.questionIndex,
            error: this.sanitizeErrorMessage(htmlErr),
          },
          'Telegram HTML user question failed; retrying as plain text',
        );
        promptText = plainPrompt;
        promptIsHtml = false;
        return this.bot!.api.sendMessage(input.chatId, plainPrompt, {
          ...input.threadOpts,
          reply_markup: replyMarkup,
        });
      });
    return { messageId: sent.message_id, promptText, promptIsHtml };
  }

  protected async isTelegramApproverAuthorized(
    chatId: string,
    userId: string,
    sourceAgentFolder: string,
    decisionPolicy?: PermissionApprovalRequest['decisionPolicy'],
    threadId?: string,
  ): Promise<boolean> {
    if (decisionPolicy && decisionPolicy !== 'same_channel') {
      logger.warn(
        { chatId, userId, sourceAgentFolder, decisionPolicy },
        'Permission decision denied: unsupported Telegram decision policy',
      );
      return false;
    }
    const conversationJid = `tg:${chatId}`;
    if (this.opts.isControlApproverAllowed) {
      return this.opts.isControlApproverAllowed({
        providerId: 'telegram',
        providerAccountId: this.opts.providerAccountId,
        agentId: this.opts.agentId,
        conversationJid,
        threadId,
        userId,
        sourceAgentFolder,
        decisionPolicy,
      });
    }
    const settings = this.opts.runtimeSettings?.();
    const binding = settings
      ? Object.values(settings.bindings || {}).find(
          (entry) =>
            entry.agent === sourceAgentFolder &&
            this.telegramConversationMatchesChat(
              settings.conversations[entry.conversation],
              settings.providerAccounts,
              this.opts.providerAccountId,
              chatId,
            ),
        )
      : undefined;
    const conversation = binding
      ? settings?.conversations[binding.conversation]
      : undefined;
    const allowedIds = conversation?.controlApprovers || [];

    if (allowedIds.length === 0) {
      logger.warn(
        { chatId, userId, sourceAgentFolder },
        'Permission decision denied: Telegram control_allowlist is empty',
      );
      return false;
    }
    return allowedIds.includes(userId);
  }
  protected async claimAndResolvePermissionPrompt(
    providerAlias: string,
    mode: NonNullable<PermissionApprovalDecision['mode']>,
    approverRef: string,
    reason: string,
  ): Promise<'settled' | 'already_decided' | 'ownerless' | 'retryable'> {
    return claimAndSettleTelegramPermissionPrompt({
      providerAlias,
      mode,
      approverRef,
      reason,
      pendingPrompts: this.pendingPermissionPrompts,
      api: this.bot?.api ?? null,
      sanitizeErrorMessage: (err) => this.sanitizeErrorMessage(err),
    });
  }

  protected async refreshUserQuestionPrompt(
    pending: PendingUserQuestionState,
  ): Promise<void> {
    if (!this.bot) return;
    try {
      await this.bot.api.editMessageText(
        pending.chatId,
        pending.messageId,
        pending.promptText,
        {
          ...(pending.promptIsHtml ? { parse_mode: 'HTML' as const } : {}),
          reply_markup: this.buildUserQuestionKeyboard(
            pending.callbackId,
            {
              question: pending.questionText,
              header: pending.questionHeader,
              options: pending.optionLabels.map((label) => ({
                label,
                description: '',
              })),
              multiSelect: pending.multiSelect,
            },
            pending.selectedOptionIndexes,
          ),
        },
      );
    } catch (err) {
      logger.debug(
        {
          requestId: pending.requestId,
          questionIndex: pending.questionIndex,
          err: this.sanitizeErrorMessage(err),
        },
        'Failed to refresh Telegram user question keyboard',
      );
    }
  }

  protected async finalizeUserQuestionPrompt(
    pending: PendingUserQuestionState,
    selection: string | string[],
    answeredBy?: string,
    reason?: string,
    progressRecorded = false,
  ): Promise<void> {
    this.pendingUserQuestions.delete(
      this.pendingUserQuestionKey(
        pending.appId,
        pending.sourceAgentFolder,
        pending.requestId,
        pending.questionIndex,
      ),
    );
    this.pendingUserQuestionCallbackIds.delete(pending.callbackId);
    for (const [key, target] of this.pendingUserQuestionOtherPrompts) {
      if (
        target.appId === pending.appId &&
        target.sourceAgentFolder === pending.sourceAgentFolder &&
        target.requestId === pending.requestId &&
        target.questionIndex === pending.questionIndex
      )
        this.pendingUserQuestionOtherPrompts.delete(key);
    }
    clearTimeout(pending.timer);
    pending.resolve({ selected: selection, answeredBy, progressRecorded });

    if (!this.bot) return;
    const selectionText = Array.isArray(selection)
      ? selection.join(', ')
      : selection;
    const actor = answeredBy ? ` (by ${answeredBy})` : '';
    const text = escapeTelegramHtml(
      selectionText
        ? `✅ ${pending.questionHeader} · ${selectionText}${actor}`
        : `⌛ ${pending.questionHeader} · ${reason || 'no answer'}`,
    );
    try {
      await this.bot.api.editMessageText(
        pending.chatId,
        pending.messageId,
        text,
        {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [] },
        },
      );
    } catch (err) {
      logger.debug(
        {
          requestId: pending.requestId,
          questionIndex: pending.questionIndex,
          err: this.sanitizeErrorMessage(err),
        },
        'Failed to finalize Telegram user question prompt',
      );
    }
  }

  protected async tryResolveUserQuestionOtherReply(input: {
    chatId: string;
    replyToMessageId: number;
    text: string;
    userId: string;
    answeredBy: string;
  }): Promise<boolean> {
    const key = `${input.chatId}:${input.replyToMessageId}`;
    const entry = this.pendingUserQuestionOtherPrompts.get(key);
    if (!entry) return false;
    const pending = this.pendingUserQuestions.get(
      this.pendingUserQuestionKey(
        entry.appId,
        entry.sourceAgentFolder,
        entry.requestId,
        entry.questionIndex,
      ),
    );
    if (!pending) {
      this.pendingUserQuestionOtherPrompts.delete(key);
      return false;
    }
    const authorized = input.userId
      ? await this.isTelegramApproverAuthorized(
          pending.chatId,
          input.userId,
          pending.sourceAgentFolder,
        )
      : false;
    if (!authorized) {
      await this.sendUserQuestionOtherReplyNotice(
        input.chatId,
        'Only a conversation control approver can answer.',
      );
      return true;
    }
    const answer = input.text.trim();
    if (!answer) {
      await this.sendUserQuestionOtherReplyNotice(
        input.chatId,
        'Answer cannot be empty.',
      );
      return true;
    }
    this.pendingUserQuestionOtherPrompts.delete(key);
    const selection: string | string[] = pending.multiSelect
      ? [
          ...[...pending.selectedOptionIndexes]
            .sort((a, b) => a - b)
            .map((index) => pending.optionLabels[index])
            .filter(Boolean),
          answer,
        ]
      : answer;
    await this.finalizeUserQuestionPrompt(
      pending,
      selection,
      input.answeredBy,
      'answered via Telegram',
    );
    return true;
  }

  protected async sendUserQuestionOtherReplyNotice(
    chatId: string,
    text: string,
    threadId?: string,
  ): Promise<void> {
    if (!this.bot) return;
    try {
      if (threadId)
        await this.bot.api.sendMessage(
          chatId,
          text,
          telegramThreadOptionsFromString(threadId),
        );
      else await this.bot.api.sendMessage(chatId, text);
    } catch (err) {
      logger.debug(
        { chatId, err: this.sanitizeErrorMessage(err) },
        'Failed to send Telegram user question reply notice',
      );
    }
  }
  protected async downloadFile(
    fileId: string,
    workspaceFolder: string,
    filename: string,
    context: InboundAttemptContext,
  ): Promise<TelegramDownloadedFile | null> {
    if (!this.bot) throw new Error('Telegram is not connected');
    checkTelegramBudget(context);
    try {
      // grammY types the signal against its polyfill and accepts native signals at runtime.
      const file = await this.bot.api.getFile(
        fileId,
        context.signal as unknown as Parameters<typeof this.bot.api.getFile>[1],
      );
      checkTelegramBudget(context);
      if (!file.file_path) {
        logger.warn('Telegram getFile returned no file_path');
        return null;
      }
      const safeFilePath = this.sanitizeTelegramFilePath(file.file_path);
      if (!safeFilePath) {
        logger.warn('Rejected unsafe Telegram file path');
        return null;
      }
      const groupDir = resolveWorkspaceFolderPath(workspaceFolder);
      ensurePrivateDirSync(path.join(groupDir, 'attachments'));
      // The attachment writer sanitizes and bounds the final filename.
      const extension = path.extname(filename)
        ? ''
        : path.extname(safeFilePath);
      const encodedPath = safeFilePath
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
      const fileUrl = `https://api.telegram.org/file/bot${this.botToken}/${encodedPath}`;
      const resp = await fetch(fileUrl, { signal: context.signal });
      checkTelegramBudget(context);
      if (!resp.ok) {
        logger.warn({ status: resp.status }, 'Telegram file download failed');
        return null;
      }
      const storageRef = await writeTelegramFetchResponseToFile(
        resp,
        groupDir,
        filename + extension,
        context.signal,
      );
      if (!storageRef) return null;
      return { filePath: path.join(groupDir, storageRef), storageRef };
    } catch (err) {
      checkTelegramBudget(context);
      if (isFileExistsError(err)) throw err;
      logger.error('Failed to download Telegram file');
      return null;
    }
  }
}

function isFileExistsError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'EEXIST'
  );
}

function formatTelegramUserQuestionPlainText(
  question: UserQuestionRequest['questions'][number],
): string {
  return [
    `❓ ${question.header}`,
    question.question,
    '',
    ...question.options.map(
      (option, optionIndex) =>
        `${optionIndex + 1}. ${option.label}${option.description ? ` — ${option.description}` : ''}`,
    ),
  ].join('\n');
}
