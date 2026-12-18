import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSlackReplayRuntime } from '../harness/slack-replay-runtime.js';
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
});
