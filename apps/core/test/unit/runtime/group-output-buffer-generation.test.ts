import { describe, expect, it, vi } from 'vitest';

import { createGroupOutputBuffer } from '@core/runtime/group-output-buffer.js';

function makeBuffer(
  persist: (
    text: string,
    status: 'sent' | 'partially_sent' | 'failed',
  ) => Promise<void>,
  options: { deliver?: boolean; undelivered?: string[] } = {},
) {
  const deliver = options.deliver ?? true;
  let deliveryStatus: 'none' | 'sent' | 'partially_sent' = 'none';
  const buffer = createGroupOutputBuffer({
    channelRuntime: {
      sendStreamingChunk: vi.fn(async () => {}),
    } as never,
    chatJid: 'sl:C1',
    groupName: 'group',
    supportsStreamingChunks: true,
    buildStreamingOptions: () => ({}) as never,
    buildMessageOptions: () => undefined,
    sendMessageToChannel: async () => {},
    applyDeliverySettlement: () => {
      if (deliver) deliveryStatus = 'sent';
    },
    onGenerationUndelivered: (text: string) => {
      options.undelivered?.push(text);
    },
    resetStreamedTranscriptDeliveryStatus: () => {
      deliveryStatus = 'none';
    },
    getStreamedTranscriptDeliveryStatus: () => deliveryStatus,
    persistStreamedGeneration: persist,
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as never,
  });
  return { buffer, status: () => deliveryStatus };
}

describe('streamed generation persistence', () => {
  it('settles a successful delivery before running the first-visible hook', async () => {
    const order: string[] = [];
    const buffer = createGroupOutputBuffer({
      channelRuntime: {
        sendStreamingChunk: vi.fn(async () => {
          order.push('send');
          return true;
        }),
      } as never,
      chatJid: 'sl:C1',
      groupName: 'group',
      supportsStreamingChunks: true,
      buildStreamingOptions: () => ({}) as never,
      buildMessageOptions: () => undefined,
      sendMessageToChannel: async () => {},
      beforeVisibleDelivery: async () => {
        order.push('commit');
      },
      applyDeliverySettlement: () => {
        order.push('settlement');
      },
      onVisibleDeliveryFinish: async () => {
        order.push('hook');
        throw new Error('reaction provider unavailable');
      },
      getStreamedTranscriptDeliveryStatus: () => 'sent',
      persistStreamedGeneration: async () => {},
      log: {
        info: vi.fn(),
        warn: vi.fn(),
      },
    });

    await buffer.appendRawOutput('visible output '.repeat(20));
    expect(order).toEqual([]);
    await buffer.flushBufferedOutput('end');

    expect(order).toEqual(['commit', 'send', 'settlement', 'hook']);
  });

  it('does not send a visible chunk when committing its input fails', async () => {
    const sendStreamingChunk = vi.fn(async () => true);
    const buffer = createGroupOutputBuffer({
      channelRuntime: { sendStreamingChunk } as never,
      chatJid: 'sl:C1',
      groupName: 'group',
      supportsStreamingChunks: true,
      buildStreamingOptions: () => ({}) as never,
      buildMessageOptions: () => undefined,
      sendMessageToChannel: async () => {},
      beforeVisibleDelivery: async () => {
        throw new Error('input commit refused');
      },
      applyDeliverySettlement: () => {},
      getStreamedTranscriptDeliveryStatus: () => 'none',
      persistStreamedGeneration: async () => {},
      log: {
        info: vi.fn(),
        warn: vi.fn(),
      },
    });

    await buffer.appendRawOutput('visible output '.repeat(20));
    await expect(buffer.flushBufferedOutput('end')).rejects.toThrow(
      'input commit refused',
    );
    expect(sendStreamingChunk).not.toHaveBeenCalled();
  });

  it('persists the WHOLE generation, not just its final flush', async () => {
    // The visible accumulator resets on every flush, so the `text` a flush sees
    // is only the delta since the previous one. Persisting that alone stores a
    // multi-chunk reply truncated to its last chunk.
    const persisted: string[] = [];
    const { buffer } = makeBuffer(async (text) => {
      persisted.push(text);
    });

    // Split mid-word on purpose: a flush boundary is a transport detail, so
    // the stored text must be exactly what the user saw, with no separator
    // introduced at the seam.
    await buffer.appendRawOutput('hel');
    await buffer.flushBufferedOutput('mid', { done: false, terminal: false });
    await buffer.appendRawOutput('lo world');
    await buffer.flushBufferedOutput('end', { done: true, terminal: true });

    // Acknowledged live output is projected first; completion replaces its text.
    expect(persisted.at(-1)).toBe('hello world');
  });

  it('persists a long generation whole, past the 4k summary bound', async () => {
    // The run-level transcript uses the bounded summary accumulator, which keeps
    // only a 4k tail. Durable message content must not go through it: the user
    // received the whole reply, so /messages must hold the whole reply.
    const persisted: string[] = [];
    const { buffer } = makeBuffer(async (text) => {
      persisted.push(text);
    });
    const head = 'A'.repeat(3000);
    const tail = 'B'.repeat(3000);
    await buffer.appendRawOutput(head);
    await buffer.flushBufferedOutput('mid', { done: false, terminal: false });
    await buffer.appendRawOutput(tail);
    await buffer.flushBufferedOutput('end', { done: true, terminal: true });

    expect(persisted.at(-1)).toHaveLength(6000);
    expect(persisted.at(-1)?.startsWith('A')).toBe(true);
    expect(persisted.at(-1)?.endsWith('B')).toBe(true);
  });

  it('persists a generation nothing was delivered from, marked failed', async () => {
    // Transports that acknowledge asynchronously — the app channel emits events
    // rather than confirming a send — leave the status at 'none'. Skipping the
    // row there loses the reply from /messages entirely; the delivery truth
    // belongs in delivery_status, not in whether the row exists.
    const rows: Array<{ text: string; status: string }> = [];
    const { buffer } = makeBuffer(
      async (text, status) => {
        rows.push({ text, status });
      },
      { deliver: false },
    );
    await buffer.appendRawOutput('reply nobody confirmed');
    await buffer.flushBufferedOutput('end', { done: true, terminal: true });

    expect(rows).toEqual([
      { text: 'reply nobody confirmed', status: 'failed' },
    ]);
  });

  it('reports a generation that reached nobody so the fallback can cover it', async () => {
    // outputSentToUser is run-wide: an earlier delivered generation would make
    // finalization return early and drop this one silently.
    const undelivered: string[] = [];
    const { buffer } = makeBuffer(async () => {}, {
      deliver: false,
      undelivered,
    });
    await buffer.appendRawOutput('answer nobody received');
    await buffer.flushBufferedOutput('end', { done: true, terminal: true });
    expect(undelivered).toEqual(['answer nobody received']);
  });

  it('does not carry one generation delivery status into the next', async () => {
    const { buffer, status } = makeBuffer(async () => {});
    await buffer.appendRawOutput('delivered generation');
    await buffer.flushBufferedOutput('end', { done: true, terminal: true });
    // After a generation completes its accounting starts clean, so a later
    // wholly undelivered generation cannot inherit 'sent'.
    expect(status()).toBe('none');
  });
});

type PersistCall = [
  string,
  string,
  readonly unknown[],
  string,
  { working_notes?: string; working_steps?: unknown[] },
];

function makeSegmentBuffer(options: { streaming: boolean }) {
  const sendStreamingChunk = vi.fn(async () => true);
  const sendMessageToChannel = vi.fn(async () => {});
  const persistStreamedGeneration = vi.fn(async () => {});
  const undelivered: string[] = [];
  let deliveryStatus: 'none' | 'sent' = 'none';
  const buffer = createGroupOutputBuffer({
    channelRuntime: { sendStreamingChunk } as never,
    chatJid: 'sl:C1',
    groupName: 'group',
    supportsStreamingChunks: options.streaming,
    buildStreamingOptions: ({ done }) => ({ done }),
    buildMessageOptions: () => ({ threadId: 't1' }),
    sendMessageToChannel,
    applyDeliverySettlement: () => {
      deliveryStatus = 'sent';
    },
    resetStreamedTranscriptDeliveryStatus: () => {
      deliveryStatus = 'none';
    },
    onGenerationUndelivered: (text) => undelivered.push(text),
    getStreamedTranscriptDeliveryStatus: () => deliveryStatus,
    persistStreamedGeneration,
    log: { info: vi.fn(), warn: vi.fn() },
  });
  const persistCalls = () =>
    persistStreamedGeneration.mock.calls as unknown as PersistCall[];
  return {
    buffer,
    sendStreamingChunk,
    sendMessageToChannel,
    persistCalls,
    undelivered,
  };
}

const toolSuccess = [
  {
    eventType: 'tool.activity',
    correlationId: 'call-1',
    payload: { phase: 'success', tool: 'web_search', invocationId: 'call-1' },
  },
];

describe('new text segment after a tool call', () => {
  it('keeps a note out of the chat and saves it and the steps with the final segment when the turn completes', async () => {
    const { buffer, sendStreamingChunk, persistCalls } = makeSegmentBuffer({
      streaming: true,
    });
    buffer.observeFrame({ status: 'success', runtimeEvents: toolSuccess });
    await buffer.appendRawOutput('Let me check. ');
    await buffer.appendRawOutput('The answer is 42.', { newTextSegment: true });
    expect(sendStreamingChunk).not.toHaveBeenCalled();

    await buffer.flushBufferedOutput('success-marker');

    expect(sendStreamingChunk.mock.calls).toEqual([
      ['sl:C1', 'The answer is 42.', { done: true }],
    ]);
    expect(buffer.transcriptSnapshot()?.trim()).toBe('The answer is 42.');
    const calls = persistCalls();
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call[0]).toBe('The answer is 42.');
      expect(call[4]).toEqual({
        working_notes: 'Let me check.',
        working_steps: [{ label: 'Web search', status: 'done' }],
      });
    }
  });

  it('sets held text aside without sending it', async () => {
    const {
      buffer,
      sendStreamingChunk,
      sendMessageToChannel,
      persistCalls,
      undelivered,
    } = makeSegmentBuffer({ streaming: true });
    await buffer.appendRawOutput('I will request access now.');
    buffer.setHeldTextAside();

    await expect(buffer.flushBufferedOutput('success-marker')).resolves.toBe(
      false,
    );
    expect(sendStreamingChunk).not.toHaveBeenCalled();
    expect(sendMessageToChannel).not.toHaveBeenCalled();
    expect(persistCalls()).toEqual([]);
    expect(undelivered).toEqual([]);

    await buffer.appendRawOutput('Later reply.');
    await buffer.flushBufferedOutput('success-marker');
    expect(persistCalls().at(-1)?.[0]).toBe('Later reply.');
    expect(persistCalls().at(-1)?.[4]).toEqual({
      working_notes: undefined,
      working_steps: undefined,
    });
  });

  it('sends only the final segment as one message, with the note as working notes, when the channel cannot stream', async () => {
    const { buffer, sendMessageToChannel } = makeSegmentBuffer({
      streaming: false,
    });
    buffer.observeFrame({ status: 'success', runtimeEvents: toolSuccess });
    await buffer.appendRawOutput('Let me check. ');
    await buffer.appendRawOutput('The answer is 42.', { newTextSegment: true });
    await buffer.flushBufferedOutput('success-marker');

    expect(sendMessageToChannel.mock.calls).toEqual([
      [
        'The answer is 42.',
        {
          threadId: 't1',
          workingNotes: 'Let me check.',
          workingSteps: [{ label: 'Web search', status: 'done' }],
        },
      ],
    ]);
  });

  it('sends a whole reply that has no tool call once', async () => {
    const { buffer, sendStreamingChunk, persistCalls } = makeSegmentBuffer({
      streaming: true,
    });
    await buffer.appendRawOutput('First part. ');
    await buffer.appendRawOutput('Second part. ');
    await buffer.appendRawOutput('Third part.');
    await buffer.flushBufferedOutput('success-marker');

    expect(sendStreamingChunk.mock.calls).toEqual([
      ['sl:C1', 'First part. Second part. Third part.', { done: true }],
    ]);
    expect(persistCalls().at(-1)?.[0]).toBe(
      'First part. Second part. Third part.',
    );
    expect(persistCalls().at(-1)?.[4]).toEqual({
      working_notes: undefined,
      working_steps: undefined,
    });
  });
});
