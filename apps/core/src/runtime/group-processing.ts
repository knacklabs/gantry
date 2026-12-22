import * as config from '../config/index.js';
import { logger } from '../infrastructure/logging/logger.js';
import type { NewMessage, ProgressUpdateOptions } from '../domain/types.js';
import { persistBotMessage } from '../application/messages/bot-message-persistence.js';
import * as agentOutputCallbacks from './agent-output-callbacks.js';
import * as progress from './progress-updates.js';
import { finalizeGroupAgentUserVisibleOutput } from './group-output-finalization.js';
import type { AgentOutput } from './agent-spawn.js';
import { handleSessionCommand } from '../session/session-commands.js';
import type {
  GroupProcessOptions,
  GroupProcessingDeps,
} from './group-processing-types.js';
import { settleDeliveryAttempt } from '../jobs/delivery.js';
import { resolveMemoryUserId } from './session-resume-runtime.js';
import { getConfiguredModelProvidersForApp } from '../adapters/storage/postgres/runtime-store.js';
import { resolveGroupProcessingRouteContext } from './command-override-route-key.js';
import { memoryScopeForConversationKind } from './group-run-context.js';
import {
  createGroupTurnChannelActions,
  createGroupTurnInputActions,
  createGroupTurnProgressSenders,
  groupRetryStatus,
  handleFailure,
  liveTurnFenceForProcess,
  sendFinalRetryFailureNotice,
  resetGroupStreamingForTurn,
  resolveGroupTurnFinalProgressState,
  shouldSendTurnFinalProgress,
  takeGroupTurnInput,
  waitOutput,
} from './group-processing-flow.js';
import { decideBatch } from './group-trigger-policy.js';
import {
  createGroupDoneProgressSender,
  sendGroupFinalProgress,
} from './group-final-progress-action.js';
import { createResponseProgressSenders } from './group-progress-heartbeats.js';
import { GroupLivenessController } from './group-liveness-state.js';
import {
  createGroupAgentRunner,
  type GroupAgentRunResult,
} from './group-agent-runner.js';
import {
  isModelAccessAuthFailure,
  sendModelAccessAuthFailureNotice,
} from './model-access-auth-failure.js';
import { agentIdForFolder } from '../domain/agent/agent-folder-id.js';
import { buildGroupProcessingConversationContext } from './group-processing-context.js';
import { createGroupOutputBuffer } from './group-output-buffer.js';
import { persistTurnAssistantTranscript } from './group-output-finalization.js';
import * as turnCleanup from './group-active-turn-cleanup.js';
import { randomUUID } from 'node:crypto';
import { nowIso } from '../shared/time/datetime.js';
import { createGroupProcessingSessionCommandHandlers } from './group-processing-session-command-handlers.js';
import { createGroupProcessingPersonResolver } from './group-person-identity.js';
import {
  isFailoverEligibleError,
  isMissingProviderSessionError,
} from './failover-eligibility.js';
let streamingGenerationCounter = 0;
const PERMISSION_BACKGROUND_DEMOTE_MS = 120_000;
export function createGroupProcessor(deps: GroupProcessingDeps) {
  const collectSessionMemory = deps.collectSessionMemory;
  const ops = () => {
    const repository = deps.opsRepository ?? deps.getRuntimeRepository?.();
    if (!repository)
      throw new Error('Group processor requires runtime repositories');
    return repository;
  };
  const runAgent = createGroupAgentRunner({ deps, ops });
  async function processGroupMessages(
    queueJid: string,
    options: GroupProcessOptions = {},
  ): Promise<boolean> {
    const routeContext = resolveGroupProcessingRouteContext(deps, queueJid);
    if (!routeContext) return true;
    const { chatJid, threadId, turnAppId, group } = routeContext;
    const channelAccount = group.providerAccountId
      ? { providerAccountId: group.providerAccountId }
      : undefined;
    if (!deps.channelRuntime.hasChannel(chatJid, channelAccount)) {
      logger.warn({ chatJid }, 'No channel owns JID, skipping messages');
      return true;
    }
    const opsRepository = ops();
    const inputRepository = deps.getInputRepository?.();
    if (!inputRepository)
      throw new Error('Group processor requires input repository');
    const inputScope = {
      appId: options.admissionAppId ?? turnAppId,
      conversationId: chatJid,
      threadId: threadId ?? null,
      agentId: agentIdForFolder(group.folder),
      providerAccountId: group.providerAccountId ?? null,
    };
    const inputConsumer = `turn:${options.existingRunId ?? randomUUID()}`;
    let outputSentToUser = false;
    const inputFence = liveTurnFenceForProcess(options);
    const inputActions = createGroupTurnInputActions({
      repository: inputRepository,
      consumer: inputConsumer,
      fence: inputFence,
    });
    const settleFailedInput = () =>
      handleFailure({
        groupName: group.name,
        releaseInput: inputActions.release,
        logger,
      });
    try {
      const {
        missedMessages,
        receivedDuringTurn,
        permitsUnmentionedCompletion,
        hasMore,
        lastReceiveOrder,
        activeThreadId,
        latestMessageReactionTarget,
        inputIds,
        attemptCount: takenAttemptCount,
      } = await takeGroupTurnInput({
        repository: inputRepository,
        scope: inputScope,
        consumer: inputConsumer,
        maxMessages: config.MAX_MESSAGES_PER_PROMPT,
        triggerPattern: config.getTriggerPattern(group.trigger),
        chatJid,
        threadId,
        ...(inputFence ? { fence: inputFence } : {}),
      });
      const commitTurnInput = () => inputActions.commit(inputIds);
      if (missedMessages.length === 0) return true;
      const retryStatus = groupRetryStatus(
        takenAttemptCount,
        deps.queue.getPolicy?.().maxRetries ??
          config.getRuntimeQueueConfig().maxRetries,
      );
      const { finalRetry } = retryStatus;
      const latestMessage = missedMessages[missedMessages.length - 1];
      let streamGeneration = (streamingGenerationCounter += 1);
      let progressGeneration = streamGeneration;
      const {
        turnOptions,
        setTurnTyping,
        sendMessageToChannel,
        sendProgressToChannel,
        finalizingProgressGenerations,
      } = createGroupTurnChannelActions({
        channelRuntime: deps.channelRuntime,
        runId: options.existingRunId,
        chatJid,
        groupName: group.name,
        providerAccountId: group.providerAccountId,
        activeThreadId,
        beforeSend: commitTurnInput,
        streamGeneration: () => streamGeneration,
        progressGeneration: () => progressGeneration,
      });
      const {
        buildMessageOptions,
        buildStreamingOptions,
        buildProgressOptions,
      } = turnOptions;
      const defaultMemoryScope = memoryScopeForConversationKind(
        group.conversationKind,
      );
      const rawMemoryUserId =
        options.memoryContext?.userId ?? resolveMemoryUserId(missedMessages);
      const memoryUserLabel =
        options.memoryContext?.label ??
        (rawMemoryUserId
          ? [...missedMessages]
              .reverse()
              .find((message) => message.sender === rawMemoryUserId)
              ?.sender_name?.trim() || undefined
          : undefined);
      const resolveActionMemoryUserId = createGroupProcessingPersonResolver({
        deps,
        appId: inputScope.appId,
        rawUserId: rawMemoryUserId,
        group,
        messages: missedMessages,
        chatJid,
        threadId: activeThreadId,
      });
      const cmdResult = await handleSessionCommand({
        missedMessages,
        groupName: group.name,
        triggerPattern: config.getTriggerPattern(group.trigger),
        timezone: config.TIMEZONE,
        deps: createGroupProcessingSessionCommandHandlers({
          ops,
          appId: inputScope.appId,
          defaultModel: config.getDefaultModelConfig(
            'interactive',
            group.folder,
          ).model,
          group,
          chatJid,
          threadId: activeThreadId,
          defaultScope: defaultMemoryScope,
          memoryUserId: resolveActionMemoryUserId,
          collectMemory: collectSessionMemory,
          deps,
          queueJid,
          missedMessages,
          cancelWaitingInput: async () => {
            if (lastReceiveOrder === null) return;
            await inputRepository.consumeAll({
              scope: inputScope,
              consumedBy: 'stopped',
              waitingBefore: lastReceiveOrder,
            });
          },
          beforeCommand: commitTurnInput,
          sendCommandNotice: (text) =>
            sendMessageToChannel(
              text,
              { ...buildMessageOptions(), hostNotice: true },
              () => inputActions.commitCommand(inputIds),
            ),
          runAgent,
          processOptions: options,
          commandOverrideRouteKey: routeContext.commandOverrideRouteKey,
          setTyping: setTurnTyping,
          sendMessage: async (text, sendOptions) => {
            await sendMessageToChannel(text, sendOptions);
            outputSentToUser = true;
          },
          buildMessageOptions,
          triggerPattern: config.getTriggerPattern(group.trigger),
          getDefaultModel: () =>
            config.getDefaultModelConfig('interactive', group.folder).model,
          getJobModelDefaults: () => ({
            oneTime: config.getDefaultModelConfig('oneTimeJob', group.folder)
              .model,
            recurring: config.getDefaultModelConfig(
              'recurringJob',
              group.folder,
            ).model,
          }),
          getConfiguredModelProviders: () =>
            getConfiguredModelProvidersForApp(inputScope.appId),
          getModelFamilyOrder: () =>
            config.getRuntimeSettingsForConfig().modelFamilies,
          getDefaultPermissionMode: () =>
            config.getSelectedAgentPermissionMode(group.folder),
          getMemorySettings: () => config.getRuntimeSettingsForConfig().memory,
        }),
      });
      if (cmdResult.handled) {
        // Failed commands may have sent a notice; releaseInput only returns
        // input that no visible send or side effect committed.
        if (!cmdResult.success) await inputActions.release();
        else await commitTurnInput();
        if (hasMore) deps.queue.enqueueMessageCheck(queueJid);
        return (sendProgressToChannel.retire(), cmdResult.success);
      }
      if (
        !permitsUnmentionedCompletion &&
        !(await decideBatch({
          group,
          chatJid,
          threadId,
          triggerPattern: config.getTriggerPattern(group.trigger),
          messages: missedMessages,
          receivedDuringTurn,
          messageRepository: opsRepository,
        }))
      ) {
        await commitTurnInput();
        if (hasMore) deps.queue.enqueueMessageCheck(queueJid);
        sendProgressToChannel.retire();
        return true;
      }
      const supportsProgress = deps.channelRuntime.supportsProgress(
        chatJid,
        channelAccount,
      );
      await turnCleanup.awaitActiveTurnUiCleanup(queueJid, logger);
      const liveness = new GroupLivenessController({
        supportsProgress,
        chatJid,
        providerAccountId: group.providerAccountId,
        activeThreadId,
        groupName: group.name,
        channelRuntime: deps.channelRuntime,
        buildProgressOptions,
        sendProgressToChannel,
        onFirstProgress: options.onFirstProgress,
        onFirstVisibleOutput: options.onFirstVisibleOutput,
        onTerminal: options.onTurnTerminal,
        log: logger,
      });
      let cancelTurnUiTimers: () => Promise<void> = async () => undefined;
      const turnUiMarker = Symbol(queueJid);
      try {
        liveness.start(
          latestMessageReactionTarget
            ? { jid: chatJid, ...latestMessageReactionTarget }
            : null,
        );
        const memoryUserId = await resolveActionMemoryUserId();
        const { prompt, recallQuery } =
          await buildGroupProcessingConversationContext({
            deps,
            repository: opsRepository,
            groupName: group.name,
            agentFolder: group.folder,
            chatJid,
            conversationId: group.conversationId,
            providerAccountId: group.providerAccountId,
            activeThreadId,
            latestMessage,
            currentMessages: missedMessages,
            timezone: config.TIMEZONE,
          });
        resetGroupStreamingForTurn({
          chatJid,
          groupName: group.name,
          channelRuntime: deps.channelRuntime,
          providerAccountId: group.providerAccountId,
          threadId: activeThreadId,
          logger,
        });
        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        const resetIdleTimer = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            logger.debug(
              { group: group.name },
              'Idle timeout, closing agent runner stdin',
            );
            deps.queue.closeStdin(queueJid);
          }, config.IDLE_TIMEOUT);
        };
        resetIdleTimer();
        let backgroundDemoteTimer: ReturnType<typeof setTimeout> | null = null;
        let backgroundDemoted = false;
        const { sendWaitingForUserResponseProgress } =
          createGroupTurnProgressSenders({
            supportsProgress,
            sendProgressToChannel,
            buildProgressOptions,
          });
        const sendDoneProgress = createGroupDoneProgressSender({
          supportsProgress,
          pause: () => liveness.pauseForTurnComplete(),
          progressGeneration: () => progressGeneration,
          finalizingGenerations: finalizingProgressGenerations,
          buildOptions: (generation) => ({
            ...buildProgressOptions({ done: true }),
            generation,
          }),
          send: sendProgressToChannel,
          onError: (err) =>
            logger.warn({ err, chatJid }, 'Final progress failed'),
        });
        let activeGenerationHasOutput = false;
        let sentAnyTurnDoneProgress = false;
        let sentTurnDoneProgressGeneration: number | null = null;
        const sendTrackedDoneProgress = async (
          state: progress.FinalProgressState,
          generation = progressGeneration,
          extraOptions?: Pick<ProgressUpdateOptions, 'replaceOnly'>,
        ) => {
          await sendDoneProgress(state, generation, extraOptions);
          if (supportsProgress) {
            sentAnyTurnDoneProgress = true;
            sentTurnDoneProgressGeneration = generation;
          }
        };
        const startNextStreamingMessage = () => {
          progressGeneration =
            streamGeneration =
            streamingGenerationCounter +=
              1;
          activeGenerationHasOutput = false;
        };
        let preserveStream = false;
        const startUserVisibleTurn = () => {
          startNextStreamingMessage();
          sentAnyTurnDoneProgress = false;
          sentTurnDoneProgressGeneration = null;
          liveness.resume();
        };
        const { sendResponseReceipt } = createResponseProgressSenders({
          supportsProgress,
          activeThreadId,
          progressGeneration: () => progressGeneration,
          buildMessageOptions,
          sendMessageToChannel,
          sendProgressToChannel,
        });
        const unregisterContinuationHandler =
          deps.queue.registerContinuationHandler?.(queueJid, (wasIdle) => {
            if (wasIdle) startUserVisibleTurn();
            else preserveStream = true;
          });
        cancelTurnUiTimers = async () => {
          clearBackgroundDemoteTimer();
          await liveness.terminal();
        };
        turnCleanup.activeTurnUiCleanupByQueue.set(queueJid, {
          turnMarker: turnUiMarker,
          cancel: cancelTurnUiTimers,
        });
        let hadError = false;
        let lastAgentError: string | undefined;
        const undeliveredGenerations: string[] = [];
        // A turn must leave exactly one durable assistant record. Per-generation
        // persistence is the primary path; this flag drives the finalization
        // safety net below so a turn whose output never reached a `done` flush
        // (transport-specific streaming paths do exist) is not left with the
        // reply visible to the user but absent from GET /messages.
        let persistedAnyGeneration = false;
        let streamedTranscriptDeliveryStatus:
          | 'none'
          | 'sent'
          | 'partially_sent' = 'none';
        let sawRawOutput = false;
        let pendingIdleBoundary = false;
        let sawDeliveryIncomplete = false;
        let sawTerminalDeliveryFailure = false;
        let awaitingResponseReceipt = false;
        let outputCallbackError: unknown;
        const supportsStreamingChunks = deps.channelRuntime.supportsStreaming(
          chatJid,
          channelAccount,
        );
        const startNextContentStream = () => {
          streamGeneration = streamingGenerationCounter += 1;
          activeGenerationHasOutput = false;
        };
        const notifyTurnIdle = () => {
          deps.queue.notifyIdle(queueJid);
          pendingIdleBoundary = false;
        };
        const clearBackgroundDemoteTimer = () => {
          if (!backgroundDemoteTimer) return;
          clearTimeout(backgroundDemoteTimer);
          backgroundDemoteTimer = null;
        };
        const pauseTurnProgress = async () => {
          if (!liveness.pause()) return;
          if (supportsProgress) {
            await sendWaitingForUserResponseProgress();
          }
          clearBackgroundDemoteTimer();
          backgroundDemoteTimer = setTimeout(() => {
            backgroundDemoted = true;
            void sendProgressToChannel(
              'Running in background...',
              buildProgressOptions({ done: true, replaceOnly: true }),
            ).catch(() => undefined);
          }, PERMISSION_BACKGROUND_DEMOTE_MS);
          backgroundDemoteTimer.unref?.();
        };
        const resumeTurnProgress = async () => {
          if (!liveness.resumeWaitingForUser()) return;
          clearBackgroundDemoteTimer();
          if (backgroundDemoted) {
            startNextStreamingMessage();
            progressGeneration = streamGeneration;
            backgroundDemoted = false;
          }
        };
        const endInteractionWaitForError = () => {
          awaitingResponseReceipt = false;
          clearBackgroundDemoteTimer();
          if (!backgroundDemoted) return;
          startNextStreamingMessage();
          backgroundDemoted = false;
        };
        const applyDeliverySettlement = (
          settlement: Awaited<ReturnType<typeof settleDeliveryAttempt>>,
          options: { streamed: boolean; terminal: boolean },
        ) => {
          if (settlement === 'not_delivered') {
            if (options.terminal) {
              sawTerminalDeliveryFailure = true;
              if (
                options.streamed &&
                streamedTranscriptDeliveryStatus === 'sent'
              ) {
                streamedTranscriptDeliveryStatus = 'partially_sent';
              }
            }
            return;
          }
          outputSentToUser = true;
          if (options.streamed) {
            if (settlement === 'delivery_incomplete') {
              streamedTranscriptDeliveryStatus = 'partially_sent';
            } else if (streamedTranscriptDeliveryStatus === 'none') {
              streamedTranscriptDeliveryStatus = 'sent';
            }
          }
          if (settlement === 'delivery_incomplete')
            sawDeliveryIncomplete = true;
        };
        const outputBuffer = createGroupOutputBuffer({
          channelRuntime: deps.channelRuntime,
          chatJid,
          groupName: group.name,
          supportsStreamingChunks,
          buildStreamingOptions,
          buildMessageOptions,
          sendMessageToChannel,
          applyDeliverySettlement,
          beforeVisibleDelivery: commitTurnInput,
          onVisibleDeliveryStart: () => liveness.beginVisibleDelivery(),
          onVisibleDeliveryFinish: (delivered) =>
            liveness.finishVisibleDelivery(delivered),
          getStreamedTranscriptDeliveryStatus: () =>
            streamedTranscriptDeliveryStatus,
          // A later generation must not inherit a previous one's delivery status.
          resetStreamedTranscriptDeliveryStatus: () => {
            streamedTranscriptDeliveryStatus = 'none';
          },
          onGenerationUndelivered: (text) => {
            undeliveredGenerations.push(text);
          },
          persistStreamedGeneration: async (
            text,
            deliveryStatus,
            receipts,
            generationId,
            record,
          ) => {
            persistedAnyGeneration = true;
            const timestamp = nowIso();
            const message: NewMessage = {
              id: `streamed-outbound:${options.existingRunId ?? generationId}:${generationId}`,
              chat_jid: chatJid,
              sender: 'gantry',
              sender_name: 'Gantry',
              content: text.trim(),
              timestamp,
              is_from_me: true,
              is_bot_message: true,
              thread_id: activeThreadId,
              providerAccountId: group.providerAccountId,
              runId: options.existingRunId,
              delivery_status: deliveryStatus,
              // Only claim a delivery time when something was actually delivered.
              delivered_at: deliveryStatus === 'failed' ? undefined : timestamp,
              working_notes: record.workingNotes,
              working_steps: record.workingSteps,
            };
            await persistBotMessage(ops(), message, receipts).catch(
              (err: unknown) =>
                logger.warn(
                  { err, group: group.name },
                  'Failed to persist streamed assistant generation',
                ),
            );
          },
          log: logger,
        });
        const finalizeStreamingOutput = outputBuffer.flushBufferedOutput;
        let output: GroupAgentRunResult = 'error';
        const handleAgentOutput = async (result: AgentOutput) => {
          const isTurnCompleteMarker =
            agentOutputCallbacks.isAgentTurnCompleteMarker(result);
          const wasAwaitingResponseReceipt = awaitingResponseReceipt;
          outputBuffer.recordToolActivity(result.runtimeEvents);
          if (result.status === 'error') endInteractionWaitForError();
          if (
            result.status !== 'error' &&
            awaitingResponseReceipt &&
            !result.interactionBoundary &&
            !isTurnCompleteMarker
          ) {
            awaitingResponseReceipt = false;
            await resumeTurnProgress();
            startNextContentStream();
            await sendResponseReceipt();
          }
          if (result.result) {
            if (
              result.status !== 'error' &&
              liveness.currentPhase() === 'waiting'
            ) {
              liveness.resume();
            }
            activeGenerationHasOutput = true;
            const raw =
              typeof result.result === 'string'
                ? result.result
                : JSON.stringify(result.result);
            sawRawOutput = true;
            pendingIdleBoundary = true;
            const heldVisibleText = outputBuffer.appendRawOutput(raw, {
              newTextSegment: !preserveStream && result.newTextSegment === true,
            });
            // Held text is activity: it keeps typing on and the stall notice away.
            if (heldVisibleText && result.status !== 'error') {
              if (liveness.currentPhase() === 'stalled') liveness.resume();
              else liveness.resetStallEpoch();
            }
            resetIdleTimer();
          }
          if (result.interactionBoundary) {
            pendingIdleBoundary = true;
            // Text before an interaction is a working note; the card or the
            // waiting status already shows something, so nothing is sent.
            outputBuffer.setHeldTextAside();
            sawRawOutput = false;
            await pauseTurnProgress();
            awaitingResponseReceipt = true;
            resetIdleTimer();
          }
          if (isTurnCompleteMarker) {
            preserveStream = false;
            const markerGeneration = progressGeneration;
            const markerActiveGenerationHasOutput = activeGenerationHasOutput;
            const markerSentAnyTurnDoneProgress = sentAnyTurnDoneProgress;
            const markerDoneGeneration = sentTurnDoneProgressGeneration;
            await finalizeStreamingOutput('success-marker');
            outputBuffer.setReplyTarget(result.followupReplyTarget);
            if (
              !result.continuedByFollowup &&
              progressGeneration === markerGeneration
            )
              liveness.pauseForTurnComplete();
            const markerProgressState = resolveGroupTurnFinalProgressState({
              output: 'success',
              hadError,
              sawDeliveryIncomplete,
              sawTerminalDeliveryFailure,
              outputSentToUser,
            });
            if (
              shouldSendTurnFinalProgress({
                finalProgressState: markerProgressState,
                awaitingResponseReceipt:
                  wasAwaitingResponseReceipt || awaitingResponseReceipt,
                sentAnyTurnDoneProgress: markerSentAnyTurnDoneProgress,
                activeGenerationHasOutput: markerActiveGenerationHasOutput,
                sentTurnDoneProgressGeneration: markerDoneGeneration,
                progressGeneration: markerGeneration,
              })
            ) {
              await sendTrackedDoneProgress(
                markerProgressState,
                markerGeneration,
              );
            }
            if (progressGeneration === markerGeneration) {
              if (result.continuedByFollowup) {
                startUserVisibleTurn();
              } else {
                startNextStreamingMessage();
                notifyTurnIdle();
              }
            }
            resetIdleTimer();
          }
          if (result.status === 'error') {
            hadError = true;
            lastAgentError = result.error;
            // A failed turn's half-written text is a working note. A whole
            // candidate the engine reports as its partial result (a reply that
            // failed its response schema) is still delivered.
            if (typeof result.failure?.partialResult === 'string')
              await finalizeStreamingOutput('error-marker');
            else outputBuffer.setHeldTextAside();
            if (!outputSentToUser && isModelAccessAuthFailure(result.error)) {
              applyDeliverySettlement(
                await sendModelAccessAuthFailureNotice({
                  chatJid,
                  groupName: group.name,
                  messageOptions: await buildMessageOptions(),
                  sendMessageToChannel,
                  warn: (metadata, message) => logger.warn(metadata, message),
                }),
                { streamed: false, terminal: true },
              );
            }
            liveness.pauseForTurnComplete();
          }
        };
        const outputCallbacks =
          agentOutputCallbacks.createSerializedAgentOutputCallbacks({
            handle: handleAgentOutput,
            onError: (err) => {
              outputCallbackError ??= err;
            },
          });
        try {
          output = await runAgent(
            group,
            prompt,
            chatJid,
            queueJid,
            outputCallbacks.enqueue,
            {
              memoryContext: {
                source: 'message',
                userId: memoryUserId,
                label: memoryUserLabel,
                threadId: activeThreadId,
                recallQuery,
              },
              turnMessages: missedMessages,
              admissionAppId: inputScope.appId,
              existingRunId: options.existingRunId,
              existingRunLeaseToken: options.existingRunLeaseToken,
              existingRunLeaseWorkerInstanceId:
                options.existingRunLeaseWorkerInstanceId,
              existingRunLeaseFencingVersion:
                options.existingRunLeaseFencingVersion,
              responseSchema: missedMessages.find(
                (message) => message.responseSchema !== undefined,
              )?.responseSchema,
              agentControls: missedMessages.find(
                (message) => message.agentControls !== undefined,
              )?.agentControls,
            },
          );
        } finally {
          hadError = await waitOutput({
            wait: outputCallbacks.wait,
            getError: () => outputCallbackError,
            hadError,
            groupName: group.name,
            logger,
          });
          // A failed run's text is never posted; it becomes a working note.
          // An error frame already set aside its own text, so text held after
          // it (a retry inside the same run) is still the reply.
          if (output === 'error') outputBuffer.setHeldTextAside();
          else await finalizeStreamingOutput('turn-complete');
          if (output === 'success' && pendingIdleBoundary) {
            notifyTurnIdle();
          }
          unregisterContinuationHandler?.();
          if (idleTimer) clearTimeout(idleTimer);
        }
        let resultOk = true;
        if (output === 'error' || hadError) {
          awaitingResponseReceipt = false;
          // Earlier attempts leave unanswered input available for retry.
          const failoverExhausted =
            finalRetry &&
            (isFailoverEligibleError(lastAgentError) ||
              isMissingProviderSessionError(lastAgentError));
          const sendFinalNotice =
            finalRetry &&
            !outputSentToUser &&
            (failoverExhausted || !deps.queue.isShuttingDown?.());
          if (sendFinalNotice) {
            logger.error(
              { group: group.name, error: lastAgentError },
              'Final retry failed; notifying user',
            );
            const noticeSettlement = await sendFinalRetryFailureNotice({
              failoverExhausted,
              groupName: group.name,
              chatJid,
              buildMessageOptions: async () => ({
                ...(await buildMessageOptions()),
                ...outputBuffer.takeWorkingRecord(),
              }),
              sendMessage: sendMessageToChannel,
              log: logger,
            });
            applyDeliverySettlement(noticeSettlement, {
              streamed: false,
              terminal: true,
            });
          }
          resultOk = await settleFailedInput();
        } else {
          await commitTurnInput();
          await persistTurnAssistantTranscript({
            supportsStreamingChunks,
            persistedAnyGeneration,
            transcript: outputBuffer.transcriptSnapshot(),
            chatJid,
            activeThreadId,
            outputSentToUser,
            groupName: group.name,
            storeMessage: (message) =>
              persistBotMessage(
                ops(),
                {
                  ...message,
                  id: `streamed-outbound:${options.existingRunId ?? randomUUID()}:${randomUUID()}`,
                  providerAccountId: group.providerAccountId,
                  runId: options.existingRunId,
                },
                outputBuffer.receiptsSnapshot(),
              ),
            log: logger,
          });
          const finalization = await finalizeGroupAgentUserVisibleOutput({
            boundedTranscript: outputBuffer.transcriptSnapshot(),
            outputSentToUser,
            undeliveredGenerations: undeliveredGenerations.join('\n\n'),
            sawRawOutput,
            groupName: group.name,
            warn: (metadata, message) => logger.warn(metadata, message),
            buildMessageOptions: outputBuffer.buildFallbackOptions,
            sendMessageToChannel: async (text, options) =>
              settleDeliveryAttempt(() => sendMessageToChannel(text, options), {
                scope: 'runtime-final-output-fallback',
                target: chatJid,
              }).catch((err) => {
                logger.warn(
                  { err, group: group.name },
                  'Failed to settle fallback output delivery',
                );
                return 'not_delivered' as const;
              }),
          });
          outputSentToUser = finalization.outputSentToUser;
          applyDeliverySettlement(finalization.terminalSettlement, {
            streamed: false,
            terminal: true,
          });
        }
        await sendGroupFinalProgress({
          output,
          hadError,
          sawDeliveryIncomplete,
          sawTerminalDeliveryFailure,
          outputSentToUser,
          retryStatus,
          awaitingResponseReceipt,
          sentAnyTurnDoneProgress,
          activeGenerationHasOutput,
          sentTurnDoneProgressGeneration,
          progressGeneration,
          supportsProgress,
          buildProgressOptions,
          sendProgress: sendProgressToChannel,
          sendDone: sendTrackedDoneProgress,
        });
        if (resultOk && hasMore) deps.queue.enqueueMessageCheck(queueJid);
        options?.onRunResult?.(output);
        return resultOk;
      } finally {
        await liveness.terminal();
        const activeCleanup =
          turnCleanup.activeTurnUiCleanupByQueue.get(queueJid);
        if (activeCleanup?.turnMarker === turnUiMarker) {
          turnCleanup.activeTurnUiCleanupByQueue.delete(queueJid);
        }
        sendProgressToChannel.retire();
        await cancelTurnUiTimers();
      }
    } catch (err) {
      await settleFailedInput();
      throw err;
    }
  }
  return { processGroupMessages };
}
