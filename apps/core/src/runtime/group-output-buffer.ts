import { randomUUID } from 'node:crypto';

import type { WorkingStep } from '../domain/messages/messages.js';
import type { StreamingChunkResult } from '../domain/messages/streaming-chunk-result.js';
import type {
  MessageSendOptions,
  NewMessage,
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
import type { AgentOutputRuntimeEvent } from './agent-spawn-types.js';
import type { GroupProcessingDeps } from './group-processing-types.js';
import { createWorkingStepRecorder } from './working-steps.js';

export type WorkingRecord = {
  workingNotes?: string;
  workingSteps?: WorkingStep[];
};

const WORKING_NOTES_MAX_CHARS = 16_000;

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
    record: Pick<NewMessage, 'working_notes' | 'working_steps'>,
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
  // Sanitized stream deltas held until the turn completes; nothing is sent live.
  let heldStreamParts: string[] = [];
  // Text set aside before the final reply, saved with it for Gantry only.
  let workingNotes = createRuntimeResultSummaryAccumulator({
    maxChars: WORKING_NOTES_MAX_CHARS,
  });
  const workingSteps = createWorkingStepRecorder();
  // The record that the current generation's reply is saved with.
  let generationRecord: WorkingRecord = {};
  let afterErrorFrame = false;
  let replyTo: MessageSendOptions['replyTo'];
  let undeliveredTarget: MessageSendOptions['replyTo'];
  // The notes and steps of the reply the fallback will resend.
  let undeliveredRecord: WorkingRecord = {};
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
          savedRecord(),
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

  const resetHeldText = () => {
    pendingOutputVisible = createRuntimeUserVisibleResultAccumulator();
    streamSanitizer = createRuntimeUserVisibleStreamSanitizer();
    pendingOutputRawChars = 0;
    pendingOutputHasParts = false;
    heldStreamParts = [];
  };

  /** Keep held text as a working note instead of sending it. */
  const setHeldTextAside = () => {
    if (!pendingOutputHasParts) return;
    const visible = pendingOutputVisible.snapshot();
    const note = visible ? formatOutboundForChannel(visible).trim() : '';
    if (note) {
      if (workingNotes.snapshot()) workingNotes.append('\n\n');
      workingNotes.append(note);
    }
    resetHeldText();
  };

  const savedRecord = () => ({
    working_notes: generationRecord.workingNotes,
    working_steps: generationRecord.workingSteps,
  });

  const takeWorkingRecord = (): WorkingRecord => {
    const notes = workingNotes.snapshot()?.trim();
    const steps = workingSteps.take();
    workingNotes = createRuntimeResultSummaryAccumulator({
      maxChars: WORKING_NOTES_MAX_CHARS,
    });
    return {
      ...(notes ? { workingNotes: notes } : {}),
      ...(steps ? { workingSteps: steps } : {}),
    };
  };

  const flushBufferedOutput = async (
    reason: string,
    options: { done?: boolean; terminal?: boolean } = {},
  ) => {
    const done = options.done ?? true;
    // Every finished generation ends its notes and steps, sent or not.
    generationRecord = done ? takeWorkingRecord() : {};
    if (!pendingOutputHasParts) return false;
    const terminal = options.terminal ?? true;
    const visibleOutput = pendingOutputVisible.snapshot();
    const finalStreamDelta =
      heldStreamParts.join('') + streamSanitizer.finish();
    const rawChars = pendingOutputRawChars;
    resetHeldText();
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
            savedRecord(),
          );
          if (deliveryStatus === 'none') {
            // Also offer it to finalization's fallback: the run-wide sent flag
            // may already be true from an earlier generation, which would
            // otherwise suppress a re-send to the user.
            undeliveredTarget = replyTo;
            undeliveredRecord = generationRecord;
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
        generationRecord = {};
        input.resetStreamedTranscriptDeliveryStatus?.();
      }
    } else {
      const baseOptions = await messageOptionsFor(replyTo);
      const messageOptions =
        Object.keys(generationRecord).length > 0
          ? { ...baseOptions, ...generationRecord }
          : baseOptions;
      replyTo = undefined;
      generationRecord = {};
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
    buildFallbackOptions: async () => {
      const options = await messageOptionsFor(undeliveredTarget);
      return Object.keys(undeliveredRecord).length > 0
        ? { ...options, ...undeliveredRecord }
        : options;
    },
    setReplyTarget(target: MessageSendOptions['replyTo'] | null) {
      replyTo = target ?? undefined;
    },
    appendRawOutput: (
      raw: string,
      segment: { newTextSegment?: boolean } = {},
    ) => {
      // Text before a later segment was a working note, not the reply.
      if (segment.newTextSegment) setHeldTextAside();
      pendingOutputHasParts = true;
      pendingOutputRawChars += raw.length;
      pendingOutputVisible.append(raw);
      const safeDelta = streamSanitizer.append(raw);
      if (safeDelta && input.supportsStreamingChunks)
        heldStreamParts.push(safeDelta);
      // Whether this frame held text the person could see.
      return safeDelta.length > 0;
    },
    setHeldTextAside,
    /** A failed turn's half-written text is a working note. A whole candidate
     * the engine reports as its partial result (a reply that failed its
     * response schema) is still delivered. */
    settleErrorOutput: async (partialResult: unknown) => {
      if (typeof partialResult === 'string')
        await flushBufferedOutput('error-marker');
      else setHeldTextAside();
    },
    /** A failed run's text is never posted. An error frame already set aside
     * its own text, so text held after it (a retry in the same run) is still
     * the reply. */
    finishRun: async ({ failed }: { failed: boolean }) => {
      if (failed) setHeldTextAside();
      else await flushBufferedOutput('turn-complete');
    },
    /** Message options that also carry the notes and steps for this row. */
    withWorkingRecord:
      (build: typeof input.buildMessageOptions) =>
      async (): Promise<MessageSendOptions> => ({
        ...(await build()),
        ...takeWorkingRecord(),
      }),
    /** Records a frame's tool steps. A frame after an error frame starts a
     * retry, so the failed attempt's notes and steps are dropped. */
    observeFrame: (frame: {
      status: string;
      runtimeEvents?: readonly AgentOutputRuntimeEvent[];
    }) => {
      if (afterErrorFrame && frame.status !== 'error') takeWorkingRecord();
      afterErrorFrame = frame.status === 'error';
      workingSteps.record(frame.runtimeEvents);
    },
    takeWorkingRecord,
    flushBufferedOutput,
    transcriptSnapshot: () => userVisibleTranscript.snapshot(),
    receiptsSnapshot: () => generationReceipts,
  };
}
