import type { FinalProgressState } from './progress-updates.js';
import type { NewMessage, MessageSendOptions } from '../domain/types.js';
import type {
  LiveAdmissionInputScope,
  LiveAdmissionWorkItemRepository,
  LiveTurnLeaseFence,
} from '../domain/ports/live-turns.js';
import type {
  GroupProcessOptions,
  GroupProcessingDeps,
} from './group-processing-types.js';
import { extractSessionCommand } from '../session/session-commands.js';
import { resolveGroupReactionTarget } from './group-reaction-target.js';
import { createGroupTurnOptionBuilders } from './group-turn-options.js';
import { createGroupTurnTypingSender } from './group-liveness-state.js';
import { createProgressChannelSender } from './group-progress-channel-sender.js';
import { logger } from '../infrastructure/logging/logger.js';
import { settleDeliveryAttempt } from '../jobs/delivery.js';
import type { DeliverySettlement } from '../jobs/delivery.js';

type GroupTurnRunResult = 'success' | 'error' | 'stopped';

export function liveTurnFenceForProcess(
  options: Pick<
    GroupProcessOptions,
    | 'existingRunLeaseToken'
    | 'existingRunLeaseWorkerInstanceId'
    | 'existingRunLeaseFencingVersion'
  >,
): LiveTurnLeaseFence | undefined {
  if (
    !options.existingRunLeaseToken ||
    !options.existingRunLeaseWorkerInstanceId ||
    options.existingRunLeaseFencingVersion === undefined
  )
    return undefined;
  return {
    leaseToken: options.existingRunLeaseToken,
    workerInstanceId: options.existingRunLeaseWorkerInstanceId,
    fencingVersion: options.existingRunLeaseFencingVersion,
  };
}

export function createGroupTurnInputActions(input: {
  repository: Pick<
    LiveAdmissionWorkItemRepository,
    'commitInput' | 'releaseInput'
  >;
  consumer: string;
  fence?: LiveTurnLeaseFence;
}) {
  let commitPromise: Promise<void> | undefined;
  const commit = async (ids: readonly string[]) => {
    const isCommitted = await input.repository.commitInput({
      consumedBy: input.consumer,
      ids,
      ...(input.fence ? { fence: input.fence } : {}),
    });
    if (!isCommitted)
      throw new Error('Unable to commit turn input before processing it');
  };
  return {
    commit: (ids: readonly string[]) =>
      (commitPromise ??= ids.length ? commit(ids) : Promise.resolve()),
    // A refusal or failed pre-command step answers only the last item.
    commitCommand: async (ids: string[]) => {
      await commit(ids.slice(-1));
      ids.pop();
    },
    release: () =>
      input.repository.releaseInput({
        consumedBy: input.consumer,
        ...(input.fence ? { fence: input.fence } : {}),
      }),
  };
}

export function groupRetryStatus(attemptCount: number, maxRetries: number) {
  return {
    maxRetries,
    finalRetry: attemptCount > maxRetries,
    retryCount: Math.max(0, attemptCount - 1),
  };
}

export async function takeGroupTurnInput(input: {
  repository: Pick<LiveAdmissionWorkItemRepository, 'takeInput'>;
  scope: LiveAdmissionInputScope;
  consumer: string;
  maxMessages: number;
  triggerPattern: RegExp;
  chatJid: string;
  threadId?: string | null;
  fence?: LiveTurnLeaseFence;
}): Promise<{
  missedMessages: NewMessage[];
  inputIds: string[];
  attemptCount: number;
  receivedDuringTurn: ReadonlySet<NewMessage>;
  permitsUnmentionedCompletion: boolean;
  hasMore: boolean;
  /** Receive order of the last taken item; a command ends the take. */
  lastReceiveOrder: number | null;
  activeThreadId?: string;
  latestMessageReactionTarget?: { messageRef: string; threadId?: string };
}> {
  const takenMessages: Array<{
    message: NewMessage;
    itemId: string;
    attemptCount: number;
    receiveOrder: number | null;
    triggerDecision: Record<string, unknown>;
    receivedDuringTurn: boolean;
  }> = [];
  const limit = Math.min(10, input.maxMessages);
  const items = await input.repository.takeInput({
    scope: input.scope,
    limit,
    consumedBy: input.consumer,
    excludeWaiting: true,
    countAttempt: true,
    ...(input.fence ? { fence: input.fence } : {}),
    stopAfter: (message) =>
      Boolean(extractSessionCommand(message.content, input.triggerPattern)) ||
      message.responseSchema !== undefined ||
      message.agentControls !== undefined,
  });
  for (const item of items) {
    const message = item.message;
    if (!message) throw new Error('Taken input has no scoped message row');
    takenMessages.push({
      message,
      itemId: item.id,
      attemptCount: item.attemptCount,
      receiveOrder: item.receiveOrder,
      triggerDecision: item.triggerDecision ?? {},
      receivedDuringTurn: item.triggerDecision?.receivedDuringTurn === true,
    });
  }
  const lastTaken = takenMessages[takenMessages.length - 1]?.message;
  const endsAtControl =
    lastTaken !== undefined &&
    (extractSessionCommand(lastTaken.content, input.triggerPattern) !== null ||
      lastTaken.responseSchema !== undefined ||
      lastTaken.agentControls !== undefined);
  const hasMore = takenMessages.length === limit || endsAtControl;
  // Gantry's receive order, as taken; the provider's clock never reorders it.
  const missedMessages = takenMessages.map(({ message }) => message);
  const { activeThreadId, reactionTarget } = resolveGroupReactionTarget({
    chatJid: input.chatJid,
    routeThreadId: input.threadId ?? undefined,
    messages: missedMessages,
  });
  return {
    missedMessages,
    inputIds: takenMessages.map(({ itemId }) => itemId),
    attemptCount: Math.max(
      0,
      ...takenMessages.map(({ attemptCount }) => attemptCount),
    ),
    receivedDuringTurn: new Set(
      takenMessages
        .filter(({ receivedDuringTurn }) => receivedDuringTurn)
        .map(({ message }) => message),
    ),
    permitsUnmentionedCompletion: takenMessages.some(
      ({ triggerDecision }) =>
        triggerDecision.source === 'callable_agent_follow_up' &&
        triggerDecision.requiresTrigger === false,
    ),
    hasMore,
    lastReceiveOrder: takenMessages.at(-1)?.receiveOrder ?? null,
    activeThreadId,
    latestMessageReactionTarget: reactionTarget,
  };
}

export function createGroupTurnChannelActions(input: {
  channelRuntime: GroupProcessingDeps['channelRuntime'];
  chatJid: string;
  groupName: string;
  providerAccountId?: string;
  runId?: string;
  activeThreadId?: string;
  beforeSend?: () => Promise<void>;
  streamGeneration: () => number;
  progressGeneration: () => number;
}) {
  const turnOptions = createGroupTurnOptionBuilders(input);
  const setTurnTyping = createGroupTurnTypingSender(input);
  const sendMessageToChannel = async (
    text: string,
    options?: MessageSendOptions,
    beforeSend = input.beforeSend,
  ): Promise<void> => {
    await beforeSend?.();
    const sendOptions = input.runId
      ? { ...options, runId: input.runId }
      : options;
    return void (await (sendOptions
      ? input.channelRuntime.sendMessage(input.chatJid, text, sendOptions)
      : input.channelRuntime.sendMessage(input.chatJid, text)));
  };
  const finalizingProgressGenerations = new Set<number>();
  const sendProgressToChannel = createProgressChannelSender({
    channelRuntime: input.channelRuntime,
    chatJid: input.chatJid,
    groupName: input.groupName,
    providerAccountId: input.providerAccountId,
    threadId: input.activeThreadId,
    finalizingGenerations: finalizingProgressGenerations,
    log: logger,
  });
  return {
    turnOptions,
    setTurnTyping,
    sendMessageToChannel,
    sendProgressToChannel,
    finalizingProgressGenerations,
  };
}

export function createGroupTurnProgressSenders(input: {
  supportsProgress: boolean;
  sendProgressToChannel: ReturnType<typeof createProgressChannelSender>;
  buildProgressOptions: ReturnType<
    typeof createGroupTurnOptionBuilders
  >['buildProgressOptions'];
}) {
  return {
    sendWaitingForUserResponseProgress: async () => {
      if (!input.supportsProgress) return;
      await input
        .sendProgressToChannel(
          'Waiting for your input.',
          input.buildProgressOptions({ replaceOnly: true }),
        )
        .catch(() => undefined);
    },
  };
}

const PROVIDER_FAILOVER_EXHAUSTED_MESSAGE =
  "The AI provider is unavailable and your message couldn't be processed after several retries. Please try again shortly.";
const FINAL_RETRY_FAILED_MESSAGE =
  "I couldn't finish your request after several tries. Please send it again.";
export function finalRetryNotice(failoverExhausted: boolean): string {
  return failoverExhausted
    ? PROVIDER_FAILOVER_EXHAUSTED_MESSAGE
    : FINAL_RETRY_FAILED_MESSAGE;
}

export async function sendFinalRetryFailureNotice(input: {
  failoverExhausted: boolean;
  groupName: string;
  chatJid: string;
  buildMessageOptions: () =>
    | MessageSendOptions
    | undefined
    | Promise<MessageSendOptions | undefined>;
  sendMessage: (text: string, options?: MessageSendOptions) => Promise<void>;
  log: {
    error(payload: Record<string, unknown>, message: string): void;
  };
}): Promise<DeliverySettlement> {
  const noticeOptions = await input.buildMessageOptions();
  return settleDeliveryAttempt(
    () =>
      input.sendMessage(finalRetryNotice(input.failoverExhausted), {
        ...noticeOptions,
        hostNotice: true,
      }),
    { scope: 'runtime-final-retry-failed', target: input.chatJid },
  ).catch((err) => {
    input.log.error(
      { err, group: input.groupName },
      'Failed to send final retry failure notice',
    );
    return 'not_delivered';
  });
}

// The repository releases only uncommitted input; a send may have committed it
// even when the provider did not confirm delivery.
export async function handleFailure(input: {
  groupName: string;
  releaseInput: () => Promise<number>;
  logger: {
    warn(payload: Record<string, unknown>, message: string): void;
  };
}): Promise<boolean> {
  const released = await input.releaseInput();
  input.logger.warn(
    { group: input.groupName, released },
    released > 0
      ? 'Agent error, released uncommitted input for retry'
      : 'Agent error, input was already committed',
  );
  return released === 0;
}

export function resetGroupStreamingForTurn(input: {
  chatJid: string;
  groupName: string;
  channelRuntime: {
    resetStreaming(
      jid: string,
      options: { providerAccountId?: string; threadId?: string },
    ): void;
  };
  providerAccountId?: string;
  threadId?: string;
  logger: { debug(payload: Record<string, unknown>, message: string): void };
}): void {
  try {
    input.channelRuntime.resetStreaming(input.chatJid, {
      ...(input.providerAccountId
        ? { providerAccountId: input.providerAccountId }
        : {}),
      threadId: input.threadId,
    });
  } catch (err) {
    input.logger.debug(
      { err, group: input.groupName },
      'Failed to reset channel streaming state before processing',
    );
  }
}

export async function waitOutput(input: {
  wait: () => Promise<void>;
  getError: () => unknown;
  hadError: boolean;
  groupName: string;
  logger: {
    error(payload: Record<string, unknown>, message: string): void;
  };
}): Promise<boolean> {
  await input.wait();
  const err = input.getError();
  if (!err) return input.hadError;
  input.logger.error(
    { group: input.groupName, err },
    'Agent output callback failed',
  );
  return true;
}

export function resolveGroupTurnFinalProgressState(input: {
  output: GroupTurnRunResult;
  hadError: boolean;
  sawDeliveryIncomplete: boolean;
  sawTerminalDeliveryFailure: boolean;
  outputSentToUser: boolean;
}): FinalProgressState {
  if (input.output === 'stopped') return 'stopped';
  if (input.output === 'error') return 'failed';
  if (input.hadError && !input.outputSentToUser) return 'failed';
  if (
    input.sawDeliveryIncomplete ||
    (input.sawTerminalDeliveryFailure && input.outputSentToUser)
  ) {
    return 'delivery_incomplete';
  }
  return input.sawTerminalDeliveryFailure ? 'failed' : 'completed';
}

export function shouldSendTurnFinalProgress(input: {
  finalProgressState: FinalProgressState;
  awaitingResponseReceipt: boolean;
  sentAnyTurnDoneProgress: boolean;
  activeGenerationHasOutput: boolean;
  sentTurnDoneProgressGeneration: number | null;
  progressGeneration: number;
}): boolean {
  return (
    !(
      input.finalProgressState === 'completed' && input.awaitingResponseReceipt
    ) &&
    (input.finalProgressState !== 'completed' ||
      !input.sentAnyTurnDoneProgress ||
      (input.activeGenerationHasOutput &&
        input.sentTurnDoneProgressGeneration !== input.progressGeneration))
  );
}
