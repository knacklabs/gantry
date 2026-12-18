import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSlackReplayRuntime,
  type SlackReplayRuntime,
} from '../harness/slack-replay-runtime.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';

const wait = { timeout: 10000 };
const base = Math.floor(Date.now() / 1000);
const slackTs = (offset: number) => `${base + offset}.000100`;
const message = (ts: string, user: string, text: string) => ({
  type: 'message',
  channel: 'C2',
  user,
  ts,
  text,
});

const dmThreadMessage = (ts: string, threadTs: string, text: string) => ({
  type: 'message',
  channel: 'D1',
  channel_type: 'im',
  user: 'U1',
  ts,
  thread_ts: threadTs,
  text,
});
const statusCalls = (h: SlackReplayRuntime) =>
  h.apiCalls
    .filter((call) => call.method === 'assistant.threads.setStatus')
    .map((call) => call.args);

afterEach(() => {
  vi.unstubAllGlobals();
});

// reason: The nightly worker needs disposable Postgres for admission and consumption.
describe.skipIf(!hasPostgresIntegrationDatabase)('Slack live receipt', () => {
  it('reacts with eyes while Slack is still looking up the sender, and leaves messages the employee will not answer alone', async () => {
    const h = await createSlackReplayRuntime('policy', undefined, {
      recordReactions: true,
    });
    try {
      const answered = slackTs(1);
      const lookup = h.holdUserLookups();
      await h.live(message(answered, 'U1', '<@UBOT> hello'));

      const draining = h.drain();
      await lookup.reached;
      await vi.waitFor(
        () =>
          expect(h.reactions).toContainEqual({
            method: 'reactions.add',
            channel: 'C2',
            timestamp: answered,
            name: 'eyes',
          }),
        wait,
      );
      expect(h.calls).toHaveLength(0);
      lookup.release();
      await draining;
      await vi.waitFor(async () => {
        await h.drain();
        expect(h.calls).toHaveLength(1);
      }, wait);
      expect(h.calls[0].prompt).toContain('hello');

      const chatter = slackTs(2);
      const stranger = slackTs(3);
      await h.live(message(chatter, 'U1', 'just chatting'));
      await h.live(message(stranger, 'U9', '<@UBOT> hi'));
      await vi.waitFor(async () => {
        await h.drain();
        const result = await h.db.service.pool.query(
          "SELECT count(*)::int AS n FROM inbound_events WHERE state='completed'",
        );
        expect(result.rows[0].n).toBe(3);
      }, wait);

      await h.settleArrivals();
      expect(h.calls).toHaveLength(1);
      expect(
        h.reactions.filter((call) =>
          [chatter, stranger].includes(call.timestamp ?? ''),
        ),
      ).toEqual([]);
    } finally {
      await h.close();
    }
  }, 30000);

  it('keeps the eyes reaction as the only reaction through the reply', async () => {
    // The turn runs for real time on real Postgres, so fake timers cannot be
    // used. A real six-second turn shows the reaction stays while it works.
    const h = await createSlackReplayRuntime('policy', undefined, {
      recordReactions: true,
      turnHoldMs: 6000,
    });
    try {
      const ts = slackTs(1);
      await h.live(message(ts, 'U1', '<@UBOT> hello'));
      await vi.waitFor(
        async () => {
          await h.drain();
          expect(h.calls).toHaveLength(1);
        },
        { timeout: 20000 },
      );

      const forMessage = h.reactions.filter((call) => call.timestamp === ts);
      expect(forMessage.length).toBeGreaterThan(0);
      expect(forMessage).toEqual(
        forMessage.map(() => ({
          method: 'reactions.add',
          channel: 'C2',
          timestamp: ts,
          name: 'eyes',
        })),
      );
    } finally {
      await h.close();
    }
  }, 40000);

  it('shows is thinking in the reply thread while the employee works and clears it at the end', async () => {
    const root = slackTs(1);
    const sawThinking = vi.fn();
    const h = await createSlackReplayRuntime('policy', undefined, {
      liveUx: true,
      beforeReply: async () => {
        // The turn is still running while Slack shows the line.
        await vi.waitFor(() => {
          expect(statusCalls(h)).toContainEqual({
            channel_id: 'D1',
            thread_ts: root,
            status: 'is thinking…',
          });
        }, wait);
        sawThinking();
      },
    });
    try {
      await h.live(dmThreadMessage(slackTs(2), root, 'plan this'));
      await vi.waitFor(async () => {
        await h.drain();
        expect(h.calls).toHaveLength(1);
      }, wait);
      expect(h.calls[0].prompt).toContain('plan this');
      expect(sawThinking).toHaveBeenCalledOnce();
      await vi.waitFor(
        () =>
          expect(statusCalls(h).at(-1)).toEqual({
            channel_id: 'D1',
            thread_ts: root,
            status: '',
          }),
        wait,
      );
    } finally {
      await h.close();
    }
  }, 30000);

  it('keeps eyes and the reply when Slack refuses the thinking status, and asks Slack only once', async () => {
    const root = slackTs(1);
    const h = await createSlackReplayRuntime('policy', undefined, {
      liveUx: true,
    });
    try {
      // The real WebClient throws a platform error when Slack answers ok:false.
      h.onApiCall((call) => {
        if (call.method !== 'assistant.threads.setStatus') return;
        throw Object.assign(new Error('An API error occurred: missing_scope'), {
          code: 'slack_webapi_platform_error',
          data: { ok: false, error: 'missing_scope' },
        });
      });
      const first = slackTs(2);
      const second = slackTs(3);
      for (const [ts, text] of [
        [first, 'first question'],
        [second, 'second question'],
      ] as const) {
        await h.live(dmThreadMessage(ts, root, text));
        await vi.waitFor(async () => {
          await h.drain();
          expect(h.calls.map((call) => call.prompt).join('\n')).toContain(text);
        }, wait);
      }
      expect(h.calls).toHaveLength(2);
      await h.settleArrivals();
      for (const ts of [first, second])
        expect(h.reactions).toContainEqual({
          method: 'reactions.add',
          channel: 'D1',
          timestamp: ts,
          name: 'eyes',
        });
      expect(statusCalls(h)).toHaveLength(1);
    } finally {
      await h.close();
    }
  }, 40000);
});
