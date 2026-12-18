import type { InboundQuestionReplyHandler } from '../../domain/ports/inbound-events.js';
import type { StreamingChunkResult } from '../../domain/messages/streaming-chunk-result.js';
import { PERMISSION_APPROVAL_TIMEOUT_MS } from '../../config/index.js';
import { logger } from '../../infrastructure/logging/logger.js';
import type * as DomainTypes from '../../domain/types.js';
import type { AgentTodoRender } from '../../domain/ports/task-lifecycle.js';
import { TelegramChannelReactions } from './channel-reactions.js';
import {
  createPendingTelegramUserQuestion,
  sendTelegramMessageWithResult,
  telegramThreadOptionsFromString,
  telegramReplyParameters,
  telegramQuestionCallbackId,
  readTelegramQuestionReply,
} from './channel-shared.js';
import {
  telegramActionReplyMarkup,
  sendTelegramJobNotificationMessage,
  sendTelegramReviewMessage,
  sendTelegramBrainReviewMessage,
} from './message-action-affordances.js';
import { sendTelegramObserverDigestMessage } from './observer-digest-message.js';
import { escapeTelegramHtml } from './html-render.js';
import {
  editTelegramProgressMessage,
  sendTelegramProgressReplacementMessage,
  terminalTelegramProgressMessage,
} from './progress-terminal-render.js';
import {
  clearProgressActions,
  prepareTelegramProgressHandle,
  progressActionOptions,
  sendNewProgressMessage,
} from './progress-message-actions.js';
import { renderTelegramChannelAgentTodo } from './agent-todo-delivery.js';
import { sendTelegramTyping } from './typing-indicator.js';
import { renderTelegramRichInteraction } from './rich-interaction.js';
import { disconnectTelegramDelivery } from './disconnect.js';
import { requestTelegramPermissionApproval } from './permission-approval-delivery.js';
import {
  applyTelegramQuestionReply,
  DurableInteractionPersistenceError,
  recordDurableQuestionAnswerProgress,
} from '../../application/interactions/pending-interaction-durability.js';
import { JobPermissionCardDeliverySettlement } from '../interaction-settlement.js';
import {
  retireTelegramJobPermissionCard,
  sendTelegramJobPermissionCard,
} from './job-permission-card-delivery.js';
import { retainTelegramProgressHandleAfterEditFailure } from './progress-edit-failure.js';
import { createTelegramPermissionCardPreparer } from './prepared-permission-card.js';
import { sendTelegramDeliveryChunks } from './extracted-helpers.js';

export abstract class TelegramChannelDelivery extends TelegramChannelReactions {
  readonly handleInboundQuestionReply: InboundQuestionReplyHandler = async (
    input,
    context,
  ) => {
    const reply =
      'payload' in input
        ? readTelegramQuestionReply(input, this.opts.providerAccountId)
        : input;
    if (!reply) return { outcome: 'not_a_question' };
    const { origin } = context;
    if (context.signal.aborted || context.remainingMs() <= 0)
      return { outcome: 'stale_claim' };
    if (
      reply.providerId !== 'telegram' ||
      origin.providerId !== reply.providerId ||
      reply.appId !== origin.appId ||
      reply.appId !== (this.opts.appId ?? 'default') ||
      reply.connectionId !== origin.connectionId ||
      reply.connectionId !== this.opts.inboundConnectionId ||
      reply.rawChannelId !== origin.rawChannelId ||
      reply.rawThreadId !== origin.rawThreadId ||
      reply.providerAccountId !== this.opts.providerAccountId
    )
      return { outcome: 'not_a_question' };
    const trusted =
      reply.promptAuthorIsBot &&
      /^\d+$/.test(reply.promptAuthorId) &&
      this.botToken.startsWith(reply.promptAuthorId + ':');
    const result = await applyTelegramQuestionReply(
      trusted
        ? reply
        : { ...reply, referenceAlias: null, promptAuthorIsBot: false },
      context,
      (folder) =>
        this.isTelegramApproverAuthorized(
          reply.rawChannelId,
          reply.actorId,
          folder,
          undefined,
          reply.rawThreadId ?? undefined,
        ),
    );
    const effect = result.effect;
    if (!effect) return result;
    if (effect.refusal) {
      await this.sendUserQuestionOtherReplyNotice(
        reply.rawChannelId,
        effect.refusal === 'empty'
          ? 'Answer cannot be empty.'
          : 'Only a conversation control approver can answer.',
        reply.rawThreadId ?? undefined,
      );
    } else if (effect.selected !== undefined) {
      const pending = this.pendingUserQuestions.get(
        this.pendingUserQuestionKey(
          reply.appId,
          effect.sourceAgentFolder,
          effect.requestId,
          effect.binding.questionIndex,
        ),
      );
      if (pending?.callbackId === effect.binding.alias) {
        await this.finalizeUserQuestionPrompt(
          pending,
          effect.selected,
          reply.actorId,
          'answered via Telegram',
          true,
        );
      }
    }
    return { outcome: 'handled' };
  };

  private readonly jobPermissionCardDeliveries =
    new JobPermissionCardDeliverySettlement();
  preparePermissionCardSend(
    ...args: Parameters<ReturnType<typeof createTelegramPermissionCardPreparer>>
  ) {
    return createTelegramPermissionCardPreparer(() => ({
      interactionCallbacksEnabled: this.interactionCallbacksEnabled,
      bot: this.bot,
    }))(...args);
  }

  async sendMessage(
    jid: string,
    text: string,
    options: DomainTypes.MessageSendOptions = {},
  ): Promise<DomainTypes.MessageDeliveryResult> {
    if (!this.bot) {
      logger.warn('Telegram bot not initialized');
      throw new Error('Telegram bot not initialized');
    }

    if (options.observerDigestView) {
      return sendTelegramObserverDigestMessage({
        bot: this.bot,
        jid,
        options,
        sanitizeErrorMessage: (err) => this.sanitizeErrorMessage(err),
      });
    }

    if (options.reviewMessageView) {
      return sendTelegramReviewMessage({
        bot: this.bot,
        jid,
        options,
        sanitizeErrorMessage: (err) => this.sanitizeErrorMessage(err),
      });
    }

    if (options.jobNotificationView) {
      return sendTelegramJobNotificationMessage({
        bot: this.bot,
        jid,
        options,
        sanitizeErrorMessage: (err) => this.sanitizeErrorMessage(err),
      });
    }

    if (options.brainReviewView) {
      return sendTelegramBrainReviewMessage({
        bot: this.bot,
        jid,
        options,
        sanitizeErrorMessage: (err) => this.sanitizeErrorMessage(err),
      });
    }

    try {
      const numericId = jid.replace(/^tg:/, '');
      const sendOptions = telegramThreadOptionsFromString(options.threadId);
      // Zero-action affordances are the retire/replace revisions: they edit
      // the existing card into a buttonless notice via the generic path.
      if (
        options.actionAffordances?.some(
          (action) => action.kind === 'job_permission_decision',
        )
      ) {
        return sendTelegramJobPermissionCard({
          api: this.bot.api,
          chatId: numericId,
          text: humanizeJobPermissionCardText(text),
          options,
          threadOptions: sendOptions,
          deliveries: this.jobPermissionCardDeliveries,
        });
      }
      if (options.deleteMessageId) {
        return await retireTelegramJobPermissionCard({
          api: this.bot.api,
          chatId: numericId,
          text,
          options,
          deliveries: this.jobPermissionCardDeliveries,
          sanitizeErrorMessage: (err) => this.sanitizeErrorMessage(err),
        });
      }
      if (options.replaceMessageId) {
        const replaceMessageId = options.replaceMessageId;
        const messageId = Number.parseInt(replaceMessageId, 10);
        if (!Number.isSafeInteger(messageId)) {
          throw new Error('Telegram replacement message id is invalid.');
        }
        // Edits of a job-permission card message queue behind that card's
        // in-flight mutations so a retire notice cannot be overwritten.
        const deliveries = this.jobPermissionCardDeliveries;
        const cardRevision = options.jobPermissionCardRevision;
        const revision = cardRevision && {
          ...cardRevision,
          callbackKey: `${numericId}:${cardRevision.callbackKey}`,
        };
        const delivered = (externalMessageId: string) => ({
          externalMessageId,
          externalMessageIds: [externalMessageId],
          deliveredParts: 1,
          totalParts: 1,
        });
        if (revision) {
          const settled = deliveries.settledMessageId(revision);
          if (settled) return delivered(settled);
          deliveries.bindMessage(
            `${numericId}:${replaceMessageId}`,
            revision.callbackKey,
          );
          return await deliveries.serialize(revision.callbackKey, async () => {
            const settled = deliveries.settledMessageId(revision);
            if (settled) return delivered(settled);
            await this.bot!.api.editMessageText(numericId, messageId, text, {
              reply_markup: telegramActionReplyMarkup(
                options.actionAffordances,
              ) ?? {
                inline_keyboard: [],
              },
            });
            deliveries.record(
              revision,
              replaceMessageId,
              `${numericId}:${replaceMessageId}`,
            );
            return delivered(replaceMessageId);
          });
        }
        return await deliveries.serialize(
          deliveries.laneForMessage(`${numericId}:${replaceMessageId}`),
          async () => {
            await this.bot!.api.editMessageText(numericId, messageId, text, {
              reply_markup: telegramActionReplyMarkup(
                options.actionAffordances,
              ) ?? {
                inline_keyboard: [],
              },
            });
            return delivered(replaceMessageId);
          },
        );
      }

      return await sendTelegramDeliveryChunks({
        api: this.bot.api,
        chatId: numericId,
        jid,
        options,
        sendOptions,
        replyParameters: telegramReplyParameters(options.replyTo?.providerRef),
        text,
      });
    } catch (err) {
      logger.error(
        { jid, error: this.sanitizeErrorMessage(err) },
        'Failed to send Telegram message',
      );
      throw err;
    }
  }
  async renderRichInteraction(
    jid: string,
    render: DomainTypes.RichInteractionRequest,
  ): Promise<boolean> {
    if (!this.bot) return false;
    return renderTelegramRichInteraction({
      bot: this.bot,
      jid,
      render,
      sendFallback: (text, options) => this.sendMessage(jid, text, options),
    });
  }

  async sendStreamingChunk(
    jid: string,
    text: string,
    options: DomainTypes.StreamingChunkOptions = {},
  ): Promise<StreamingChunkResult> {
    if (!this.bot || !jid.startsWith('tg:-')) return false;
    const accepted = this.streamGenerations.accept(
      this.buildStreamKey(jid, options.threadId),
      options.generation,
      () => this.resetStreaming(jid, { threadId: options.threadId }),
    );
    if (!accepted) return false;

    const numericId = jid.replace(/^tg:/, '');
    if (!Number.isFinite(Number.parseInt(numericId, 10))) {
      logger.warn({ jid }, 'Invalid Telegram chat id for streaming chunk');
      return false;
    }
    return this.handleGroupStreamingChunk(jid, numericId, text, options);
  }

  async sendProgressUpdate(
    jid: string,
    text: string,
    options: DomainTypes.ProgressUpdateOptions = {},
  ): Promise<boolean> {
    if (!this.bot) {
      logger.info(
        { jid, progressText: text, options },
        'Progress lifecycle telegram skipped without bot',
      );
      return false;
    }
    const numericId = jid.replace(/^tg:/, '');
    const parsedThreadId = options.threadId
      ? Number.parseInt(options.threadId, 10)
      : undefined;
    const key = `progress:${this.buildStreamKey(jid, options.threadId)}`;
    this.loadPersistedProgressMessages();
    const hasActionMarkup = options.actionAffordances
      ? Boolean(telegramActionReplyMarkup(options.actionAffordances))
      : false;
    const actionOnly = Boolean(options.actionOnly && hasActionMarkup);
    const fallbackText = actionOnly ? String.fromCharCode(8288) : text.trim();
    const terminalMessage = terminalTelegramProgressMessage(options);
    const nextText = terminalMessage?.text ?? fallbackText;
    if (options.done) {
      this.markProgressGenerationDone(key, options.generation);
    } else if (
      !this.shouldAcceptProgressUpdate(key, options.generation, options.done)
    ) {
      return false;
    }
    const prepared = prepareTelegramProgressHandle({
      activeProgressMessages: this.activeProgressMessages,
      persistProgressMessages: () => this.persistProgressMessages(),
      jid,
      key,
      existing: this.activeProgressMessages.get(key),
      chatId: numericId,
      threadId: Number.isFinite(parsedThreadId) ? parsedThreadId : undefined,
      options,
    });
    if (!prepared.accepted) return false;
    const existing = prepared.existing;
    if (options.done && nextText === 'Done.') {
      if (existing?.messageId) {
        await clearProgressActions({
          api: this.bot.api,
          chatId: numericId,
          messageId: existing.messageId,
          text: existing.lastText,
          editReplyMarkup: { reply_markup: { inline_keyboard: [] } },
        }).catch(() => undefined);
      }
      this.activeProgressMessages.delete(key);
      this.persistProgressMessages();
      return Boolean(existing?.messageId);
    }
    if (!nextText) {
      if (options.done) {
        this.activeProgressMessages.delete(key);
        this.persistProgressMessages();
        logger.info(
          { jid, key, generation: options.generation },
          'Progress lifecycle telegram cleared empty done',
        );
      }
      return false;
    }
    const actionOptions = progressActionOptions(options);
    const sendOptions = {
      ...(Number.isFinite(parsedThreadId)
        ? { message_thread_id: parsedThreadId }
        : {}),
      ...actionOptions.sendOptions,
    };
    if (!existing && options.replaceOnly) {
      logger.info(
        { jid, key, progressText: nextText, generation: options.generation },
        'Progress lifecycle telegram dropped replaceOnly without handle',
      );
      return false;
    }
    if (!existing) {
      await sendNewProgressMessage({
        api: this.bot.api,
        activeProgressMessages: this.activeProgressMessages,
        persistProgressMessages: () => this.persistProgressMessages(),
        chatId: numericId,
        key,
        jid,
        text: nextText,
        options,
        sendOptions,
        threadId: Number.isFinite(parsedThreadId) ? parsedThreadId : undefined,
        ...(terminalMessage ? { html: { text: nextText, fallbackText } } : {}),
      });
      return true;
    }
    if (existing.lastText === nextText) {
      if (options.done) {
        await clearProgressActions({
          api: this.bot.api,
          chatId: numericId,
          messageId: existing.messageId,
          text: nextText,
          editReplyMarkup: actionOptions.editReplyMarkup,
        });
        this.activeProgressMessages.delete(key);
        this.persistProgressMessages();
        logger.info(
          { jid, key, generation: options.generation },
          'Progress lifecycle telegram cleared unchanged done',
        );
      } else if (!options.replaceOnly) {
        existing.messageId = await sendTelegramMessageWithResult(
          this.bot.api,
          numericId,
          nextText,
          sendOptions,
        );
        if (options.generation !== undefined)
          existing.generation = options.generation;
        this.activeProgressMessages.set(key, existing);
        this.persistProgressMessages();
        logger.info(
          {
            jid,
            key,
            generation: options.generation,
            messageId: existing.messageId,
          },
          'Progress lifecycle telegram refreshed unchanged initial message',
        );
      } else {
        if (options.generation !== undefined) {
          existing.generation = options.generation;
          this.activeProgressMessages.set(key, existing);
          this.persistProgressMessages();
        }
        logger.info(
          { jid, key, generation: options.generation },
          'Progress lifecycle telegram skipped unchanged text',
        );
      }
      return true;
    }
    if (existing.messageId) {
      try {
        await editTelegramProgressMessage({
          api: this.bot.api,
          chatId: numericId,
          messageId: existing.messageId,
          text: nextText,
          ...(terminalMessage ? { terminalFallbackText: fallbackText } : {}),
          editReplyMarkup: actionOptions.editReplyMarkup,
        });
      } catch (err) {
        if (options.replaceOnly) {
          retainTelegramProgressHandleAfterEditFailure({ jid, err });
          return false;
        } else {
          logger.debug(
            { jid, err },
            'Failed to edit progress message, creating a fresh one',
          );
          existing.messageId = await sendTelegramProgressReplacementMessage({
            api: this.bot.api,
            chatId: numericId,
            text: nextText,
            fallbackText,
            sendOptions,
            terminal: Boolean(terminalMessage),
          });
          logger.info(
            {
              jid,
              key,
              progressText: nextText,
              generation: options.generation,
              messageId: existing.messageId,
            },
            'Progress lifecycle telegram fallback sent new message',
          );
        }
      }
    } else {
      existing.messageId = await sendTelegramMessageWithResult(
        this.bot.api,
        numericId,
        nextText,
        sendOptions,
      );
      logger.info(
        {
          jid,
          key,
          progressText: nextText,
          generation: options.generation,
          messageId: existing.messageId,
        },
        'Progress lifecycle telegram sent missing-handle message',
      );
    }
    existing.lastText = nextText;
    if (options.generation !== undefined)
      existing.generation = options.generation;
    if (options.done) {
      this.activeProgressMessages.delete(key);
    } else {
      this.activeProgressMessages.set(key, existing);
    }
    this.persistProgressMessages();
    logger.info(
      {
        jid,
        key,
        progressText: nextText,
        done: options.done ?? false,
        generation: options.generation,
        messageId: existing.messageId,
      },
      'Progress lifecycle telegram edited existing message',
    );
    return true;
  }
  async requestPermissionApproval(
    jid: string,
    request: DomainTypes.PermissionApprovalRequest,
    onPromptDelivered?: (messageId: string) => void,
  ): Promise<DomainTypes.PermissionApprovalResult> {
    return requestTelegramPermissionApproval({
      interactionCallbacksEnabled: this.interactionCallbacksEnabled,
      botConnected: this.bot !== null,
      jid,
      request,
      timeoutMs: PERMISSION_APPROVAL_TIMEOUT_MS,
      pendingPrompts: this.pendingPermissionPrompts,
      sendPrompt: (input) => this.sendPermissionPromptMessage(input),
      settlePrompt: (providerAlias, mode, approverRef, reason) =>
        this.claimAndResolvePermissionPrompt(
          providerAlias,
          mode,
          approverRef,
          reason,
        ),
      onPromptDelivered,
      sanitizeErrorMessage: (err) => this.sanitizeErrorMessage(err),
    });
  }

  async requestUserAnswer(
    jid: string,
    request: DomainTypes.UserQuestionRequest,
    onPromptDelivered?: (messageId: string, questionIndex?: number) => void,
  ): Promise<DomainTypes.UserQuestionResponse> {
    if (!this.interactionCallbacksEnabled) {
      return {
        requestId: request.requestId,
        answers: {},
        answeredBy: 'system',
      };
    }
    if (!this.bot) {
      return { requestId: request.requestId, answers: {} };
    }
    const chatId = jid.replace(/^tg:/, '');
    if (!chatId) {
      return { requestId: request.requestId, answers: {} };
    }

    const timeoutMs = PERMISSION_APPROVAL_TIMEOUT_MS;
    const answers: Record<string, string | string[]> = {};
    let answeredBy: string | undefined;

    for (let i = 0; i < request.questions.length; i += 1) {
      const question = request.questions[i];
      const pendingKey = this.pendingUserQuestionKey(
        request.appId || 'default',
        request.sourceAgentFolder,
        request.requestId,
        i,
      );
      if (this.pendingUserQuestions.has(pendingKey)) {
        logger.warn(
          { requestId: request.requestId, questionIndex: i },
          'Duplicate pending user question request detected',
        );
        continue;
      }

      try {
        const callbackId = telegramQuestionCallbackId();
        const sent = await this.sendUserQuestionPromptMessage({
          chatId,
          requestId: request.requestId,
          questionIndex: i,
          callbackId,
          question,
          threadOpts: telegramThreadOptionsFromString(request.threadId),
        });

        const selectionPromise = createPendingTelegramUserQuestion({
          callbackId,
          pendingKey,
          request,
          question,
          questionIndex: i,
          chatId,
          messageId: sent.messageId,
          promptText: sent.promptText,
          promptIsHtml: sent.promptIsHtml,
          timeoutMs,
          pendingQuestions: this.pendingUserQuestions,
          callbacks: this.pendingUserQuestionCallbackIds,
          finalize: (pending, selection, selectedBy, outcome) =>
            this.finalizeUserQuestionPrompt(
              pending,
              selection,
              selectedBy,
              outcome,
            ),
        });
        onPromptDelivered?.(String(sent.messageId), i);
        const selection = await selectionPromise;

        const isEmptySelection = Array.isArray(selection.selected)
          ? selection.selected.length === 0
          : selection.selected.trim().length === 0;
        if (isEmptySelection) {
          const progressRecorded = await recordDurableQuestionAnswerProgress({
            requestId: request.requestId,
            appId: request.appId,
            sourceAgentFolder: request.sourceAgentFolder,
            answers: { [question.question]: selection.selected },
            completedQuestionIndexes: [i],
          });
          if (!progressRecorded) {
            throw new DurableInteractionPersistenceError(
              'Telegram user question progress was not persisted',
            );
          }
          continue;
        }

        if (selection.answeredBy) answeredBy = selection.answeredBy;
        answers[question.question] = selection.selected;
        if (selection.progressRecorded) continue;
        const progressRecorded = await recordDurableQuestionAnswerProgress({
          requestId: request.requestId,
          appId: request.appId,
          sourceAgentFolder: request.sourceAgentFolder,
          answers: { [question.question]: selection.selected },
        });
        if (!progressRecorded) {
          throw new DurableInteractionPersistenceError(
            'Telegram user question progress was not persisted',
          );
        }
      } catch (err) {
        if (err instanceof DurableInteractionPersistenceError) throw err;
        logger.warn(
          {
            requestId: request.requestId,
            questionIndex: i,
            err: this.sanitizeErrorMessage(err),
          },
          'Failed to run Telegram user question prompt',
        );
      }
    }

    return {
      requestId: request.requestId,
      answers,
      ...(answeredBy ? { answeredBy } : {}),
    };
  }

  async renderAgentTodo(jid: string, render: AgentTodoRender) {
    if (!this.bot) return false;
    return renderTelegramChannelAgentTodo({
      api: this.bot.api,
      jid,
      render,
      buildStreamKey: (key, threadId) => this.buildStreamKey(key, threadId),
      pendingTodos: this.pendingTodos,
      sanitizeErrorMessage: (err) => this.sanitizeErrorMessage(err),
    });
  }

  isConnected(): boolean {
    return this.bot !== null;
  }
  ownsJid(jid: string): boolean {
    return jid.startsWith('tg:');
  }
  async disconnect(): Promise<void> {
    this.isStopping = true;
    this.clearPollingRetryTimer();
    this.streamResetEpochs.clear();
    this.streamGenerations.clear();
    const disconnected = await disconnectTelegramDelivery({
      bot: this.bot,
      activeGroupStreams: this.activeGroupStreams,
      activeProgressMessages: this.activeProgressMessages,
      pendingPermissionPrompts: this.pendingPermissionPrompts,
      settlePermissionPrompt: (providerAlias) =>
        this.claimAndResolvePermissionPrompt(
          providerAlias,
          'cancel',
          'system',
          'Telegram channel disconnected',
        ),
      pendingUserQuestions: this.pendingUserQuestions,
      pendingUserQuestionCallbackIds: this.pendingUserQuestionCallbackIds,
      releasePollingLease: () => this.releasePollingLease(),
    });
    this.bot = disconnected.bot;
  }

  setTyping = async (
    jid: string,
    isTyping: boolean,
    options: { threadId?: string; signal?: AbortSignal } = {},
  ): Promise<void> => {
    await sendTelegramTyping({
      bot: this.bot,
      jid,
      isTyping,
      threadId: options.threadId,
      signal: options.signal,
    });
  };
}

function humanizeJobPermissionCardText(text: string): string {
  return escapeTelegramHtml(
    text.replace(
      /^Permissions needed for this job\s*$/im,
      'This job needs your approval.',
    ),
  );
}
