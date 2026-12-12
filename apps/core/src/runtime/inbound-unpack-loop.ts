import {
  INBOUND_EVENT_ATTEMPT_MS,
  INBOUND_EVENT_CLAIM_MS,
  INBOUND_EVENT_RETRY_GAPS_MS,
  type InboundAttemptContext,
  type InboundClaimedEvent,
  type InboundConnectionScope,
  type InboundEventCodec,
  type InboundEventRepository,
  type InboundUnpackResult,
  type InboundWriteResult,
} from '../domain/ports/inbound-events.js';

type Operation =
  | 'unpack'
  | 'cache'
  | 'handoff'
  | 'settle'
  | 'control'
  | 'renew';
const operationText: Record<Operation, string> = {
  unpack: 'could not read the message',
  cache: 'could not save the decoded message',
  handoff: 'could not deliver the saved message',
  settle: 'could not finish the saved message',
  control: 'could not process the command',
  renew: 'could not keep the message claim',
};

export interface InboundUnpackLoopDeps {
  scope: InboundConnectionScope;
  repository: InboundEventRepository;
  // Composition must supply a reserved DB connection, independent of ordinary reads.
  controlRepository: InboundEventRepository;
  codec: InboundEventCodec;
  handoff(
    event: InboundClaimedEvent,
    unpacked: InboundUnpackResult,
    context: InboundAttemptContext,
  ): Promise<InboundWriteResult>;
  control(
    event: InboundClaimedEvent,
    context: InboundAttemptContext,
  ): Promise<InboundWriteResult | { outcome: 'unpack' }>;
  // Reference-aware attachment cleanup owns files not accepted by the durable cache.
  reclaim(unpacked: InboundUnpackResult): Promise<void>;
  warn(message: string): void;
}

/** Runs saved heads; admission and every effect still check the durable claim fence. */
export function createInboundUnpackLoop(deps: InboundUnpackLoopDeps) {
  const shutdown = new AbortController();
  const tasks = new Set<Promise<void>>();
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();
  const lanes = [
    {
      repository: deps.repository,
      control: false,
      capacity: 4,
      active: 0,
      pumping: false,
      wakeAgain: false,
    },
    {
      repository: deps.controlRepository,
      control: true,
      capacity: 1,
      active: 0,
      pumping: false,
      wakeAgain: false,
    },
  ];
  const pumps = new Set<Promise<void>>();

  const warn = (operation: Operation, aside: boolean) => {
    const platform = deps.scope.providerId.replace(/^./, (letter) =>
      letter.toUpperCase(),
    );
    deps.warn(
      `${platform} message ${aside ? 'set aside' : 'will be retried'}: ${operationText[operation]}.`,
    );
  };
  const wait = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener('abort', finish, { once: true });
      if (signal.aborted) finish();
    });

  async function untilShutdown<T>(pending: Promise<T>): Promise<T | null> {
    let cancel: () => void = () => undefined;
    const stopped = new Promise<null>((resolve) => {
      cancel = () => resolve(null);
      shutdown.signal.addEventListener('abort', cancel, { once: true });
      if (shutdown.signal.aborted) cancel();
    });
    try {
      return await Promise.race([pending, stopped]);
    } finally {
      shutdown.signal.removeEventListener('abort', cancel);
    }
  }

  async function run(event: InboundClaimedEvent, lane: (typeof lanes)[number]) {
    const repository = lane.repository;
    const controller = new AbortController();
    const signal = controller.signal;
    const deadline = Date.parse(event.deadlineAt);
    const attemptEnd = Math.min(
      deadline,
      Date.now() + INBOUND_EVENT_ATTEMPT_MS,
    );
    let leaseEnd = Date.parse(event.claimExpiresAt);
    let operation: Operation = lane.control ? 'control' : 'unpack';
    let lostClaim = false;
    let leaseTimer: ReturnType<typeof setTimeout>;
    let renewalTimer: ReturnType<typeof setTimeout> | undefined;
    const origin = {
      ...deps.scope,
      rawChannelId: event.rawChannelId,
      rawThreadId: event.rawThreadId,
      eventId: event.id,
      seq: event.seq,
      claimToken: event.claimToken,
      deadlineAt: event.deadlineAt,
    };
    const context: InboundAttemptContext = {
      origin,
      signal,
      remainingMs: () =>
        signal.aborted ? 0 : Math.max(0, attemptEnd - Date.now()),
    };
    const stop = () => controller.abort();
    shutdown.signal.addEventListener('abort', stop, { once: true });
    if (shutdown.signal.aborted) stop();
    const timeout = setTimeout(stop, Math.max(0, attemptEnd - Date.now()));
    const armLease = () => {
      clearTimeout(leaseTimer);
      leaseTimer = setTimeout(
        () => {
          lostClaim = true;
          stop();
        },
        Math.max(0, leaseEnd - Date.now()),
      );
    };
    const renew = async () => {
      if (signal.aborted) return;
      try {
        const renewed = await repository.renew(origin);
        if (signal.aborted) return;
        if (!renewed) {
          lostClaim = true;
          stop();
          return;
        }
        leaseEnd = Math.min(deadline, Date.parse(renewed.claimExpiresAt));
        armLease();
        renewalTimer = setTimeout(
          () => void renew(),
          INBOUND_EVENT_CLAIM_MS / 3,
        );
      } catch {
        // The lease timer still fences a database call that fails or never returns.
        if (!signal.aborted) {
          operation = 'renew';
          stop();
        }
      }
    };
    armLease();
    renewalTimer = setTimeout(() => void renew(), INBOUND_EVENT_CLAIM_MS / 3);
    const assertLive = () => {
      if (context.remainingMs() <= 0 || Date.now() >= leaseEnd) {
        stop();
        throw new Error('Inbound attempt ended');
      }
    };
    const accepted = (result: InboundWriteResult) => {
      if (result.outcome === 'stale_claim') {
        lostClaim = true;
        stop();
      }
      assertLive();
    };
    // An aborted provider may still finish. Its continuation can only reclaim files.
    const process = async () => {
      assertLive();
      if (event.attempts > INBOUND_EVENT_RETRY_GAPS_MS.length + 1) {
        throw new Error('Inbound attempts exhausted');
      }
      const control = lane.control ? await deps.control(event, context) : null;
      if (control && control.outcome !== 'unpack') {
        accepted(control);
      } else {
        // Other commands keep their normal handoff on reserved capacity.
        assertLive();
        operation = 'unpack';
        let unpacked = event.unpacked;
        if (!unpacked) {
          unpacked = event.deleted
            ? { outcome: 'dropped' }
            : await deps.codec.unpack(event, context);
          const materialized = unpacked;
          let cached = false;
          try {
            assertLive();
            operation = 'cache';
            const result = await repository.cacheUnpacked({
              ...origin,
              unpacked,
            });
            cached = result.outcome === 'applied';
            if (result.outcome === 'deleted') unpacked = { outcome: 'dropped' };
            else accepted(result);
          } finally {
            if (!cached) await deps.reclaim(materialized);
          }
        }
        assertLive();
        operation = 'handoff';
        accepted(await deps.handoff(event, unpacked, context));
      }
      assertLive();
      operation = 'settle';
      const settled = await repository.settle(origin);
      if (settled.outcome === 'incomplete_routes') {
        throw new Error('Inbound routes remain unfinished');
      }
      accepted(settled);
    };
    let abortListener: () => void = () => undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      abortListener = () => reject(new Error('Inbound attempt ended'));
      signal.addEventListener('abort', abortListener, { once: true });
      if (signal.aborted) abortListener();
    });
    try {
      await Promise.race([process(), aborted]);
    } catch {
      stop();
      // Durable recording waits for storage recovery. A restart never gets a new budget.
      while (!lostClaim) {
        const expired = Date.now() >= deadline;
        const exhausted =
          event.attempts >= INBOUND_EVENT_RETRY_GAPS_MS.length + 1;
        try {
          if (shutdown.signal.aborted) break;
          if (expired || exhausted) {
            const result = await untilShutdown(
              repository.setAside({
                ...origin,
                failedOperation: expired ? 'deadline_expired' : operation,
              }),
            );
            if (result?.outcome === 'applied') warn(operation, true);
          } else {
            const gap = Math.min(
              INBOUND_EVENT_RETRY_GAPS_MS[event.attempts - 1] ?? 0,
              deadline - Date.now(),
            );
            const result = await untilShutdown(
              repository.retryLater({
                ...origin,
                failedOperation: operation,
                nextAttemptAt: new Date(Date.now() + gap).toISOString(),
              }),
            );
            if (result?.outcome === 'applied' && !shutdown.signal.aborted) {
              warn(operation, false);
              const timer = setTimeout(() => {
                retryTimers.delete(timer);
                void pump(lane);
              }, gap);
              retryTimers.add(timer);
            }
          }
          break;
        } catch {
          if (shutdown.signal.aborted) break;
          await wait(1_000, shutdown.signal);
        }
      }
    } finally {
      stop();
      clearTimeout(timeout);
      clearTimeout(leaseTimer!);
      clearTimeout(renewalTimer);
      signal.removeEventListener('abort', abortListener);
      shutdown.signal.removeEventListener('abort', stop);
      // A hung release cannot hold shutdown; its durable TTL is the recovery fence.
      if (shutdown.signal.aborted && !lostClaim) {
        await untilShutdown(repository.release(origin)).catch(() =>
          warn(operation, false),
        );
      }
    }
  }

  function pump(lane: (typeof lanes)[number]): Promise<void> {
    if (shutdown.signal.aborted) return Promise.resolve();
    if (lane.pumping) {
      lane.wakeAgain = true;
      return Promise.resolve();
    }
    lane.pumping = true;
    const work = (async () => {
      try {
        while (!shutdown.signal.aborted && lane.active < lane.capacity) {
          const input = {
            scope: deps.scope,
            limit: lane.capacity - lane.active,
          };
          const claim = (
            lane.control
              ? lane.repository.claimControls(input)
              : lane.repository.claimHeads(input)
          ).then(async (events) => {
            if (!shutdown.signal.aborted) return events;
            await Promise.all(
              events.map((event) =>
                lane.repository.release({
                  appId: event.appId,
                  eventId: event.id,
                  claimToken: event.claimToken,
                  deadlineAt: event.deadlineAt,
                }),
              ),
            );
            return [];
          });
          const events = await untilShutdown(claim);
          if (!events) break;
          if (!events.length) break;
          for (const event of events) {
            lane.active++;
            const task = run(event, lane).finally(() => {
              lane.active--;
              tasks.delete(task);
              void pump(lane);
            });
            tasks.add(task);
          }
        }
      } catch {
        // Existing host recovery calls wake again; never expose raw database errors.
        warn(lane.control ? 'control' : 'unpack', false);
      } finally {
        lane.pumping = false;
        if (lane.wakeAgain) {
          lane.wakeAgain = false;
          queueMicrotask(() => void pump(lane));
        }
      }
    })().finally(() => pumps.delete(work));
    pumps.add(work);
    return work;
  }

  return {
    wake: () => pump(lanes[0]),
    wakeControls: () => pump(lanes[1]),
    async shutdown() {
      shutdown.abort();
      for (const timer of retryTimers) clearTimeout(timer);
      retryTimers.clear();
      await Promise.all([...pumps, ...tasks]);
    },
  };
}
