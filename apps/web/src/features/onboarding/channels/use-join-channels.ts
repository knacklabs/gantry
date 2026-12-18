import { useEffect, useRef, useState } from 'react';
import { onboardingApi, OnboardingApiError } from '../api';
import type { ConversationChoice } from './use-slack-channels';

export type Selection = Omit<ConversationChoice, 'isPrivate'> & {
  isPrivate?: boolean;
};
type Result =
  | { state: 'joined'; publicRow?: Selection }
  | { state: 'joining' }
  | { state: 'failed'; message: string }
  | { state: 'needs-invite'; since: number; next: number };

function publicChannel(item: Selection) {
  return item.kind === 'channel' && item.isPrivate === false;
}

export function useJoinChannels(
  accountId: string,
  version: number | undefined,
  selected: Selection[],
) {
  const [results, setResults] = useState<Record<string, Result>>(() =>
    Object.fromEntries(
      selected.map(({ id }) => [id, { state: 'joined' as const }]),
    ),
  );
  const [batch, setBatch] = useState<string[]>([]);

  const [blockedUntil, setBlockedUntil] = useState(0);
  const keys = useRef(new Map<string, string>());
  const active = useRef<AbortController | null>(null);

  function state(item: Selection) {
    if (item.kind === 'direct' || (publicChannel(item) && item.joined))
      return 'joined';
    const result = results[item.id];
    if (
      publicChannel(item) &&
      result?.state === 'joined' &&
      result.publicRow !== item
    )
      return 'idle';
    return result?.state ?? 'idle';
  }
  const ready = selected.filter((item) => state(item) === 'joined');
  const pending = selected.filter((item) => state(item) !== 'joined');

  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      setResults((current) =>
        Object.fromEntries(
          Object.entries(current).map(([id, result]) => [
            id,
            result.state === 'needs-invite' ? { ...result, next: now } : result,
          ]),
        ),
      );
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      active.current?.abort();
    };
  }, []);

  // A batch and the next due invite check share a single request slot.
  useEffect(() => {
    if (active.current || version === undefined) return;
    const manual = batch.length > 0;
    let item = pending.find((candidate) => candidate.id === batch[0]);
    let due = Date.now();
    if (manual && !item) {
      setBatch((ids) => ids.slice(1));
      return;
    }
    if (!manual) {
      if (document.visibilityState === 'hidden') return;
      due = Infinity;
      for (const candidate of pending) {
        const result = results[candidate.id];
        if (result?.state !== 'needs-invite') continue;
        const { next } = result;
        if (next < due) {
          item = candidate;
          due = next;
        }
      }
    }
    if (!item) return;
    const channel = item;
    const confirmOnly = !publicChannel(channel);
    if (confirmOnly) due = Math.max(due, blockedUntil);
    const timer = window.setTimeout(
      () => {
        if (!manual && document.visibilityState === 'hidden') return;
        void send();
      },
      Math.max(0, due - Date.now()),
    );
    return () => window.clearTimeout(timer);

    async function send() {
      const { id } = channel;
      const previous = results[id];
      const intent = (confirmOnly ? 'check:' : 'join:') + id;
      const key = keys.current.get(intent) ?? crypto.randomUUID();
      keys.current.set(intent, key);
      const controller = new AbortController();
      active.current = controller;
      function record(result: Result) {
        setResults((current) => ({ ...current, [id]: result }));
      }
      if (manual) record({ state: 'joining' });
      try {
        await onboardingApi.joinChannel(
          {
            expectedVersion: version!,
            providerAccountId: accountId,
            externalConversationId: id,
            ...(confirmOnly ? { confirmOnly: true } : {}),
          },
          { idempotencyKey: key, signal: controller.signal },
        );
        keys.current.delete(intent);
        record({
          state: 'joined',
          publicRow: confirmOnly ? undefined : channel,
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        const now = Date.now();
        const wait =
          error instanceof OnboardingApiError && error.status === 429
            ? (error.retryAfterSeconds ?? 30) * 1000
            : undefined;
        if (wait !== undefined) setBlockedUntil(now + wait);
        if (
          (channel.isPrivate || channel.kind === 'group') &&
          (wait !== undefined ||
            (error instanceof OnboardingApiError && error.notMember))
        ) {
          const since =
            previous?.state === 'needs-invite' ? previous.since : now;
          record({
            state: 'needs-invite',
            since,
            next: now + (wait ?? (now - since < 60000 ? 5000 : 15000)),
          });
        } else {
          record({
            state: 'failed',
            message:
              error instanceof OnboardingApiError
                ? error.message
                : 'Could not join. Try again.',
          });
        }
      } finally {
        active.current = null;
        if (manual) setBatch((ids) => ids.slice(1));
      }
    }
  }, [accountId, version, batch, pending, results, blockedUntil]);

  function forgetRemoved(remaining: Selection[]) {
    setResults((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([id, result]) =>
            result.state === 'joined' ||
            remaining.some((item) => item.id === id),
        ),
      ),
    );
  }
  function refresh() {
    setResults((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([, result]) =>
            result.state !== 'joined' || result.publicRow !== undefined,
        ),
      ),
    );
  }
  const waiting = pending.filter(
    (item) => state(item) === 'needs-invite',
  ).length;
  const failed = pending.filter((item) => state(item) === 'failed').length;
  const summary = [
    ready.length && ready.length + ' joined',
    waiting && waiting + ' waiting for invite',
    failed && failed + ' failed',
  ]
    .filter(Boolean)
    .join(', ');
  return {
    state,
    results,
    ready,
    summary,
    refresh,
    forgetRemoved,
    count: pending.length,
    running: batch.length > 0,
    join: () => setBatch(pending.map((item) => item.id)),
  };
}
