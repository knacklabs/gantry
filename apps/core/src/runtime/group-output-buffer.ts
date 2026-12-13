import { randomUUID } from 'node:crypto';

import type { StreamingChunkResult } from '../domain/messages/streaming-chunk-result.js';
import type {
  MessageSendOptions,
  StreamingChunkOptions,
} from '../domain/types.js';
import {
  settleDeliveryAttempt,
  type DeliverySettlement,
} from '../jobs/delivery.js';
import { formatOutboundForChannel } from '../messaging/router.js';
import {
  createRuntimeResultSummaryAccumulator,
  createRuntimeUserVisibleResultAccumulator,
  createRuntimeUserVisibleStreamSanitizer,
} from './session-resume-runtime.js';
import type { GroupProcessingDeps } from './group-processing-types.js';

type RuntimeLogger = {
  info(input: unknown, message: string): void;
  warn(input: unknown, message: string): void;
};

export function createGroupOutputBuffer(input: {
  channelRuntime: GroupProcessingDeps['channelRuntime'];
  chatJid: string;
  groupName: string;
  supportsStreamingChunks: boolean;
  buildStreamingOptions: (args: { done?: boolean }) => StreamingChunkOptions;
  buildMessageOptions: () =>
    | MessageSendOptions
    | undefined
    | Promise<MessageSendOptions | undefined>;
  sendMessageToChannel: (
    text: string,
    options?: MessageSendOptions,
  ) => Promise<void>;
  applyDeliverySettlement: (
    settlement: DeliverySettlement,
    options: { streamed: boolean; terminal: boolean },
  ) => void;
  beforeVisibleDelivery?: () => Promise<void> | void;
  onVisibleDeliveryStart?: () => Promise<void> | void;
  onVisibleDeliveryFinish?: (delivered: boolean) => Promise<void> | void;
  resetStreamedTranscriptDeliveryStatus?: () => void;
  /** A generation finished having delivered nothing to the user. */
  onGenerationUndelivered?: (text: string) => void;
  getStreamedTranscriptDeliveryStatus: () => 'none' | 'sent' | 'partially_sent';
  persistStreamedGeneration?: (
    text: string,
    deliveryStatus: 'sent' | 'partially_sent' | 'failed',
    receipts: readonly unknown[],
    generationId: string,
  ) => Promise<void>;
  log: RuntimeLogger;
}) {
  // Settlement only needs to know whether anything was sent.
  const wasSent = (sent: StreamingChunkResult) =>
    typeof sent === 'object' ? true : sent;
  const userVisibleTranscript = createRuntimeResultSummaryAccumulator();
  // Keep one generation's sanitized deltas verbatim, beyond the 4k summary bound.
  let generationParts: string[] = [];
  let generationReceipts: unknown[] = [];
  let generationId = randomUUID();
  let pendingOutputVisible = createRuntimeUserVisibleResultAccumulator();
  let streamSanitizer = createRuntimeUserVisibleStreamSanitizer();
  let pendingOutputRawChars = 0;
  let pendingOutputHasParts = false;

  // Set when a new assistant text segment starts after a tool call. The next
  // streamed chunk asks the channel to drop earlier text (working notes).
  let replaceStreamedText = false;
  let replyTo: MessageSendOptions['replyTo'];
  let undeliveredTarget: MessageSendOptions['replyTo'];
  const messageOptionsFor = async (target: MessageSendOptions['replyTo']) => {
    const options = await input.buildMessageOptions();
    return target ? { ...options, replyTo: target } : options;
  };

  const sendStreamingChunk = async (
    text: string,
    options: StreamingChunkOptions,
  ) => {
    if (replyTo && generationReceipts.length === 0)
      options = { ...options, replyTo };
    if (replaceStreamedText) {
      replaceStreamedText = false;
      options = { ...options, replace: true };
    }
    try {
      const receipt = await input.channelRuntime.sendStreamingChunk(
        input.chatJid,
        text,
        options,
      );
      generationReceipts.push(receipt);
      return wasSent(receipt);
    } catch (err) {
      generationReceipts.push(err);
      throw err;
    }
  };

  const runVisibleDelivery = async (
    attempt: () => Promise<DeliverySettlement>,
    options: { streamed: boolean; terminal: boolean },
  ): Promise<DeliverySettlement> => {
    await input.beforeVisibleDelivery?.();
    await Promise.resolve(input.onVisibleDeliveryStart?.()).catch((err) =>
      input.log.warn(
        { err, group: input.groupName },
        'Visible output progress ordering failed',
      ),
    );
    let settlement: DeliverySettlement = 'not_delivered';
    try {
      settlement = await attempt();
      input.applyDeliverySettlement(settlement, options);
      const deliveryStatus = input.getStreamedTranscriptDeliveryStatus();
      if (options.streamed && deliveryStatus !== 'none') {
        // Project acknowledgements before a reply in another thread is admitted.
        await input.persistStreamedGeneration?.(
          generationParts.join(''),
          deliveryStatus,
          generationReceipts,
          generationId,
        );
      }
      return settlement;
    } finally {
      await Promise.resolve(
        input.onVisibleDeliveryFinish?.(settlement !== 'not_delivered'),
      ).catch((err) =>
        input.log.warn(
          { err, group: input.groupName },
          'Visible output completion hook failed',
        ),
      );
    }
  };

  const flushBufferedOutput = async (
    reason: string,
    options: { done?: boolean; terminal?: boolean } = {},
  ) => {
    if (!pendingOutputHasParts) return false;
    const done = options.done ?? true;
    const terminal = options.terminal ?? true;
    const visibleOutput = pendingOutputVisible.snapshot();
    const finalStreamDelta = streamSanitizer.finish();
    const rawChars = pendingOutputRawChars;
    pendingOutputVisible = createRuntimeUserVisibleResultAccumulator();
    streamSanitizer = createRuntimeUserVisibleStreamSanitizer();
    pendingOutputRawChars = 0;
    pendingOutputHasParts = false;
    const text = visibleOutput ? formatOutboundForChannel(visibleOutput) : '';
    input.log.info(
      { group: input.groupName },
      `Agent output: ${rawChars} chars`,
    );
    if (!text) return false;
    if (input.supportsStreamingChunks) {
      generationParts.push(finalStreamDelta);
      await runVisibleDelivery(
        () =>
          settleDeliveryAttempt(
            () =>
              sendStreamingChunk(
                finalStreamDelta,
                input.buildStreamingOptions({ done }),
              ),
            { scope: 'runtime-streaming-output-final', target: input.chatJid },
          ).catch((err) => {
            input.log.warn(
              { err, group: input.groupName, reason },
              'Failed to send finalized streaming output',
            );
            return 'not_delivered' as const;
          }),
        { streamed: true, terminal },
      );
      if (done) {
        const deliveryStatus = input.getStreamedTranscriptDeliveryStatus();
        const completed = generationParts.join('').trim();
        // Durability is a contract of this path, so say what it decided:
        // silence here is why a missing assistant row could not be diagnosed
        // from a CI log.
        input.log.info(
          {
            group: input.groupName,
            reason,
            deliveryStatus,
            completedChars: completed.length,
            willPersist: completed.length > 0,
          },
          'Streamed generation persistence decision',
        );
        if (completed) {
          // Persist what the assistant PRODUCED, and record what happened to it
          // in delivery_status — rather than skipping the row when nothing was
          // delivered. Skipping loses the reply entirely: transports that
          // acknowledge asynchronously (the app channel emits events rather
          // than confirming a send) leave the status at 'none', so the message
          // never reached /messages at all.
          await input.persistStreamedGeneration?.(
            completed,
            deliveryStatus === 'none' ? 'failed' : deliveryStatus,
            generationReceipts,
            generationId,
          );
          if (deliveryStatus === 'none') {
            // Also offer it to finalization's fallback: the run-wide sent flag
            // may already be true from an earlier generation, which would
            // otherwise suppress a re-send to the user.
            undeliveredTarget = replyTo;
            input.onGenerationUndelivered?.(completed);
          }
        }
        // Both the text and the delivery accounting belong to the generation
        // that just ended: without these resets the next generation inherits a
        // previous one's transcript and its sent/partially_sent status.
        generationParts = [];
        replyTo = undefined;
        generationReceipts = [];
        generationId = randomUUID();
        input.resetStreamedTranscriptDeliveryStatus?.();
      }
    } else {
      const messageOptions = await messageOptionsFor(replyTo);
      replyTo = undefined;
      await runVisibleDelivery(
        () =>
          settleDeliveryAttempt(
            () => input.sendMessageToChannel(text, messageOptions),
            { scope: 'runtime-output-message-final', target: input.chatJid },
          ),
        { streamed: false, terminal },
      );
    }
    userVisibleTranscript.append(`${text}\n`);
    return true;
  };

  return {
    buildFallbackOptions: () => messageOptionsFor(undeliveredTarget),
    setReplyTarget(target: MessageSendOptions['replyTo'] | null) {
      replyTo = target ?? undefined;
    },
    appendRawOutput: async (
      raw: string,
      segment: { newTextSegment?: boolean } = {},
    ) => {
      if (segment.newTextSegment && input.supportsStreamingChunks)
        replaceStreamedText = true;
      pendingOutputHasParts = true;
      pendingOutputRawChars += raw.length;
      pendingOutputVisible.append(raw);
      if (!input.supportsStreamingChunks) return;
      const safeDelta = streamSanitizer.append(raw);
      if (!safeDelta) return;
      generationParts.push(safeDelta);
      await runVisibleDelivery(
        () =>
          settleDeliveryAttempt(
            () =>
              sendStreamingChunk(
                safeDelta,
                input.buildStreamingOptions({ done: false }),
              ),
            { scope: 'runtime-streaming-output-live', target: input.chatJid },
          ),
        { streamed: true, terminal: false },
      );
    },
    flushBufferedOutput,
    transcriptSnapshot: () => userVisibleTranscript.snapshot(),
    receiptsSnapshot: () => generationReceipts,
  };
}
