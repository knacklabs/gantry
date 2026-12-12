import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createInboundUnpackLoop,
  type InboundUnpackLoopDeps,
} from '@core/runtime/inbound-unpack-loop.js';
import type {
  InboundAttemptContext,
  InboundClaimedEvent,
  InboundEventRepository,
  InboundUnpackResult,
} from '@core/domain/ports/inbound-events.js';

const scope = { appId: 'app', providerId: 'slack', connectionId: 'connection' };
const base = Date.parse('2026-12-01T00:00:00Z');
const dropped: InboundUnpackResult = { outcome: 'dropped' };
const applied = { outcome: 'applied' } as const;
function event(
  overrides: Partial<InboundClaimedEvent> = {},
): InboundClaimedEvent {
  return {
    ...scope,
    kind: 'message',
    id: 'event',
    eventKey: 'key',
    seq: 1,
    rawChannelId: 'channel',
    rawThreadId: 'thread',
    rawMessageId: 'message',
    payload: {},
    control: null,
    state: 'claimed',
    deleted: false,
    attempts: 1,
    claimToken: 'token',
    claimExpiresAt: new Date(Date.now() + 30_000).toISOString(),
    deadlineAt: new Date(base + 120_000).toISOString(),
    nextAttemptAt: null,
    unpacked: null,
    routeReceipts: [],
    failedOperation: null,
    receivedAt: new Date(base).toISOString(),
    settledAt: null,
    ...overrides,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function repository() {
  return {
    claimHeads: vi
      .fn<InboundEventRepository['claimHeads']>()
      .mockResolvedValue([]),
    claimControls: vi
      .fn<InboundEventRepository['claimControls']>()
      .mockResolvedValue([]),
    renew: vi
      .fn<InboundEventRepository['renew']>()
      .mockImplementation(async () => event()),
    cacheUnpacked: vi
      .fn<InboundEventRepository['cacheUnpacked']>()
      .mockResolvedValue(applied),
    settle: vi
      .fn<InboundEventRepository['settle']>()
      .mockResolvedValue(applied),
    retryLater: vi
      .fn<InboundEventRepository['retryLater']>()
      .mockResolvedValue(applied),
    setAside: vi
      .fn<InboundEventRepository['setAside']>()
      .mockResolvedValue(applied),
    release: vi
      .fn<InboundEventRepository['release']>()
      .mockResolvedValue(applied),
  };
}
function harness() {
  const ordinary = repository();
  const controls = repository();
  const deps: InboundUnpackLoopDeps = {
    scope,
    repository: ordinary as unknown as InboundEventRepository,
    controlRepository: controls as unknown as InboundEventRepository,
    codec: {
      classify: () => ({ outcome: 'unsupported' }),
      readControl: () => null,
      unpack: vi.fn(async () => dropped),
    },
    handoff: vi.fn(async () => applied),
    control: vi.fn(async () => applied),
    reclaim: vi.fn(async () => undefined),
    warn: vi.fn(),
  };
  const loop = createInboundUnpackLoop(deps);
  loops.push(loop);
  return { ordinary, controls, deps, loop };
}
const loops: ReturnType<typeof createInboundUnpackLoop>[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(base);
});
afterEach(async () => {
  await Promise.all(loops.splice(0).map((loop) => loop.shutdown()));
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

// These cases own worker timing and cancellation, not the Postgres fence or story E2E.
describe('saved messages reach the agent within a fixed deadline', () => {
  it('caps six attempts and uses the five gaps without extending the saved deadline', async () => {
    const { ordinary, deps, loop } = harness();
    const starts: number[] = [];
    let attempt = 0;
    deps.codec.unpack = vi.fn(async () => {
      starts.push(Date.now() - base);
      throw new Error('private provider content');
    });
    // The repository owns eligibility; it never returns an already claimed head.
    let available = true;
    ordinary.retryLater.mockImplementation(async () => {
      available = true;
      return applied;
    });
    ordinary.claimHeads.mockReset().mockImplementation(async () => {
      const retry = ordinary.retryLater.mock.lastCall?.[0];
      if (
        !available ||
        attempt >= 6 ||
        (retry && Date.now() < Date.parse(retry.nextAttemptAt))
      )
        return [];
      available = false;
      return [event({ attempts: ++attempt })];
    });
    await loop.wake();
    await vi.advanceTimersByTimeAsync(80_000);
    expect(starts).toEqual([0, 1_000, 5_000, 15_000, 40_000, 80_000]);
    expect(
      ordinary.retryLater.mock.calls.map(([input]) => input.nextAttemptAt),
    ).toEqual(
      [1_000, 5_000, 15_000, 40_000, 80_000].map((ms) =>
        new Date(base + ms).toISOString(),
      ),
    );
    expect(ordinary.setAside).toHaveBeenCalledWith(
      expect.objectContaining({
        deadlineAt: new Date(base + 120_000).toISOString(),
      }),
    );
    expect(deps.handoff).not.toHaveBeenCalled();
    expect(deps.warn).toHaveBeenLastCalledWith(
      'Slack message set aside: could not read the message.',
    );
    expect(JSON.stringify(vi.mocked(deps.warn).mock.calls)).not.toContain(
      'private provider content',
    );
  });

  it('expires a hanging read despite renewal, clips retry gaps and reclaims late files', async () => {
    const { ordinary, deps, loop } = harness();
    const directory = await mkdtemp(join(tmpdir(), 'inbound-deadline-'));
    const path = join(directory, 'late-photo');
    const late = deferred<InboundUnpackResult>();
    const reclaimed = deferred<void>();
    let context!: InboundAttemptContext;
    deps.codec.unpack = vi.fn(async (_event, input) => {
      context = input;
      return late.promise;
    });
    deps.reclaim = async (result) => {
      if (result.outcome === 'message') {
        for (const attachment of result.value.message.attachments ?? []) {
          if (attachment.storageRef)
            await rm(join(directory, attachment.storageRef));
        }
      }
      reclaimed.resolve();
    };
    ordinary.claimHeads.mockResolvedValueOnce([
      event({ attempts: 5, deadlineAt: new Date(base + 22_000).toISOString() }),
    ]);
    try {
      await loop.wake();
      expect(context.remainingMs()).toBe(20_000);
      await vi.advanceTimersByTimeAsync(19_999);
      expect(context.signal.aborted).toBe(false);
      expect(ordinary.renew).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(context.signal.aborted).toBe(true);
      expect(ordinary.retryLater).toHaveBeenCalledWith(
        expect.objectContaining({
          nextAttemptAt: new Date(base + 22_000).toISOString(),
        }),
      );
      await loop.wake();
      expect(ordinary.claimHeads.mock.calls.at(-1)?.[0].limit).toBe(4);
      await writeFile(path, 'late photo');
      late.resolve({
        outcome: 'message',
        value: {
          chatJid: 'channel',
          destinations: [],
          message: {
            id: 'photo',
            chat_jid: 'channel',
            sender: 'actor',
            sender_name: 'Actor',
            content: '',
            timestamp: new Date(base).toISOString(),
            attachments: [{ kind: 'image', storageRef: 'late-photo' }],
          },
        },
      });
      await reclaimed.promise;
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(ordinary.cacheUnpacked).not.toHaveBeenCalled();
      expect(deps.handoff).not.toHaveBeenCalled();
      expect(ordinary.settle).not.toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('sets an expired reclaimed head aside before decode and releases its slot', async () => {
    const { ordinary, deps, loop } = harness();
    ordinary.claimHeads.mockResolvedValueOnce([
      event({ deadlineAt: new Date(base - 1).toISOString() }),
    ]);
    await loop.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(ordinary.setAside).toHaveBeenCalledWith(
      expect.objectContaining({ failedOperation: 'deadline_expired' }),
    );
    expect(deps.codec.unpack).not.toHaveBeenCalled();
    await loop.wake();
    expect(ordinary.claimHeads.mock.calls.at(-1)?.[0].limit).toBe(4);
  });

  it('uses the remaining deadline for cached handoff and aborts a late handoff without settlement', async () => {
    const { ordinary, deps, loop } = harness();
    const late = deferred<typeof applied>();
    let context!: InboundAttemptContext;
    deps.handoff = vi.fn(async (_event, _result, input) => {
      context = input;
      return late.promise;
    });
    ordinary.claimHeads.mockResolvedValueOnce([
      event({
        unpacked: dropped,
        deadlineAt: new Date(base + 3_000).toISOString(),
      }),
    ]);
    await loop.wake();
    expect(context.remainingMs()).toBe(3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(context.signal.aborted).toBe(true);
    expect(ordinary.setAside).toHaveBeenCalledWith(
      expect.objectContaining({ failedOperation: 'deadline_expired' }),
    );
    late.resolve(applied);
    await vi.advanceTimersByTimeAsync(0);
    expect(ordinary.settle).not.toHaveBeenCalled();
    expect(deps.reclaim).not.toHaveBeenCalled();
  });

  it.each(['lost', 'hung'] as const)(
    'aborts when renewal is %s and discards the eventual decode',
    async (kind) => {
      const { ordinary, deps, loop } = harness();
      const late = deferred<InboundUnpackResult>();
      let context!: InboundAttemptContext;
      deps.codec.unpack = vi.fn(async (_event, input) => {
        context = input;
        return late.promise;
      });
      ordinary.claimHeads.mockResolvedValueOnce([
        event({ claimExpiresAt: new Date(base + 15_000).toISOString() }),
      ]);
      const renewal = deferred<InboundClaimedEvent | null>();
      ordinary.renew.mockImplementation(() =>
        kind === 'lost' ? Promise.resolve(null) : renewal.promise,
      );
      await loop.wake();
      await vi.advanceTimersByTimeAsync(kind === 'lost' ? 10_000 : 15_000);
      expect(context.signal.aborted).toBe(true);
      renewal.resolve(event());
      late.resolve(dropped);
      await vi.advanceTimersByTimeAsync(0);
      expect(deps.reclaim).toHaveBeenCalledWith(dropped);
      expect(ordinary.cacheUnpacked).not.toHaveBeenCalled();
      expect(ordinary.retryLater).not.toHaveBeenCalled();
      expect(ordinary.settle).not.toHaveBeenCalled();
    },
  );

  it('waits for storage recovery and sets expired work aside rather than restarting its budget', async () => {
    const { ordinary, deps, loop } = harness();
    ordinary.claimHeads.mockResolvedValueOnce([
      event({ deadlineAt: new Date(base + 2_000).toISOString() }),
    ]);
    deps.codec.unpack = vi.fn(async () => {
      throw new Error('private');
    });
    ordinary.retryLater.mockRejectedValue(new Error('database unavailable'));
    await loop.wake();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(ordinary.setAside).toHaveBeenCalledWith(
      expect.objectContaining({ failedOperation: 'deadline_expired' }),
    );
    expect(deps.codec.unpack).toHaveBeenCalledTimes(1);
  });
});

describe('other threads and controls carry on independently', () => {
  it('runs a raw control with all four ordinary slots occupied on its reserved connection', async () => {
    const { ordinary, controls, deps, loop } = harness();
    const late = deferred<InboundUnpackResult>();
    deps.codec.unpack = vi.fn(() => late.promise);
    ordinary.claimHeads.mockResolvedValueOnce(
      Array.from({ length: 4 }, (_, index) =>
        event({ id: `event-${index}`, rawThreadId: `thread-${index}` }),
      ),
    );
    controls.claimControls.mockResolvedValueOnce([
      event({
        control: {
          actorId: 'actor',
          text: '/stop',
          entities: null,
          routeSelector: null,
        },
      }),
    ]);
    await loop.wake();
    expect(deps.codec.unpack).toHaveBeenCalledTimes(4);
    await loop.wakeControls();
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.control).toHaveBeenCalledTimes(1);
    expect(controls.settle).toHaveBeenCalledTimes(1);
    expect(ordinary.settle).not.toHaveBeenCalled();
    expect(deps.codec.unpack).toHaveBeenCalledTimes(4);
    await loop.shutdown();
    expect(ordinary.release).toHaveBeenCalledTimes(4);
    late.resolve(dropped);
    await vi.advanceTimersByTimeAsync(0);
    expect(ordinary.cacheUnpacked).not.toHaveBeenCalled();
    expect(deps.handoff).not.toHaveBeenCalled();
  });

  it.each(['claim', 'retry'] as const)(
    'shuts down without waiting for a hung %s database call',
    async (operation) => {
      const { ordinary, deps, loop } = harness();
      const claimed = deferred<InboundClaimedEvent[]>();
      const recorded = deferred<typeof applied>();
      if (operation === 'claim')
        ordinary.claimHeads.mockImplementation(() => claimed.promise);
      else {
        ordinary.claimHeads.mockResolvedValueOnce([event()]);
        deps.codec.unpack = vi.fn(async () => {
          throw new Error('provider unavailable');
        });
        ordinary.retryLater.mockImplementation(() => recorded.promise);
      }
      const waking = loop.wake();
      await vi.advanceTimersByTimeAsync(0);
      if (operation === 'retry')
        expect(ordinary.retryLater).toHaveBeenCalledTimes(1);
      await loop.shutdown();
      await waking;
      claimed.resolve([event()]);
      recorded.resolve(applied);
      await vi.advanceTimersByTimeAsync(0);
      if (operation === 'claim')
        expect(ordinary.release).toHaveBeenCalledWith(
          expect.objectContaining({ eventId: 'event' }),
        );
      expect(deps.handoff).not.toHaveBeenCalled();
      expect(ordinary.settle).not.toHaveBeenCalled();
    },
  );

  it('caches selected routes before handoff and finishes another head while one read hangs', async () => {
    const { ordinary, deps, loop } = harness();
    const late = deferred<InboundUnpackResult>();
    const order: string[] = [];
    deps.codec.unpack = vi.fn((input) =>
      input.id === 'slow' ? late.promise : Promise.resolve(dropped),
    );
    ordinary.cacheUnpacked.mockImplementation(async () => {
      order.push('cached');
      return applied;
    });
    deps.handoff = vi.fn(async () => {
      order.push('handed over');
      return applied;
    });
    ordinary.settle.mockImplementation(async () => {
      order.push('settled');
      return applied;
    });
    ordinary.claimHeads.mockResolvedValueOnce([
      event({ id: 'slow' }),
      event({ id: 'fast', rawThreadId: 'other' }),
    ]);
    await loop.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['cached', 'handed over', 'settled']);
    expect(ordinary.settle).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'fast' }),
    );
    await loop.shutdown();
    late.resolve(dropped);
    await vi.advanceTimersByTimeAsync(0);
  });
});
