import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createLiveReactionLifecycle,
  createQueueReactionLifecycle,
} from '@core/app/bootstrap/live-reaction-lifecycle.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';

describe('live reaction lifecycle', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps the seen reaction through a long turn', async () => {
    const addReaction = vi.fn(async () => undefined);
    const lifecycle = createLiveReactionLifecycle({ addReaction });

    await lifecycle.onFirstProgress({ jid: 'sl:C1', messageRef: 'm-1' });
    await lifecycle.onFirstProgress({ jid: 'sl:C1', messageRef: 'm-1' });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(addReaction).toHaveBeenCalledTimes(1);
    expect(addReaction).toHaveBeenCalledWith('sl:C1', 'm-1', 'seen', undefined);
  });

  it('uses the selected reaction target thread for the seen reaction', async () => {
    const addReaction = vi.fn(async () => undefined);
    const lifecycle = createLiveReactionLifecycle({
      addReaction,
      options: { threadId: 'newest-thread' },
    });

    await lifecycle.onFirstProgress({
      jid: 'dc:parent-1',
      messageRef: 'message-1',
      threadId: 'selected-thread',
    });

    expect(addReaction.mock.calls.map((call) => call[3])).toEqual([
      { threadId: 'selected-thread' },
    ]);
  });

  it('clears an inherited thread when the selected reaction target is threadless', async () => {
    const addReaction = vi.fn(async () => undefined);
    const lifecycle = createLiveReactionLifecycle({
      addReaction,
      options: { providerAccountId: 'account-1', threadId: 'newest-thread' },
    });

    await lifecycle.onFirstProgress({
      jid: 'dc:parent-1',
      messageRef: 'plain-message-1',
    });

    expect(addReaction.mock.calls.map((call) => call[3])).toEqual([
      { providerAccountId: 'account-1' },
    ]);
  });

  it('takes the account and thread of the queue key for the seen reaction', async () => {
    const addReaction = vi.fn(async () => undefined);
    const queueJid = makeAgentThreadQueueKey(
      'sl:C1',
      'agent-1',
      'thread-1',
      'account-1',
    );

    const { account, onFirstProgress } = createQueueReactionLifecycle({
      queueJid,
      addReaction,
    });
    await onFirstProgress({ jid: 'sl:C1', messageRef: 'm-1' });

    expect(account).toEqual({
      providerAccountId: 'account-1',
      threadId: 'thread-1',
    });
    expect(addReaction.mock.calls.map((call) => call[3])).toEqual([
      { providerAccountId: 'account-1' },
    ]);
  });
});
