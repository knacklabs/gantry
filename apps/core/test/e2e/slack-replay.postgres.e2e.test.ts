import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSlackReplayRuntime,
  root,
} from '../harness/slack-replay-runtime.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';

const channel = { rawChannelId: 'C1', rawThreadId: null };
const wait = { timeout: 10000 };
type Runtime = Awaited<ReturnType<typeof createSlackReplayRuntime>>;
async function seeded(h: Runtime) {
  const seed = await vi.waitUntil(() => h.replay.read(channel), wait);
  // Place the messages a few microseconds after the observed checkpoint.
  await vi.waitUntil(() => Date.now() > Number(seed) * 1000 + 1, wait);
  return seed;
}
function message(seed: string, offset: number, text: string) {
  const [sec, fraction] = seed.split('.');
  const ts = sec + '.' + String(Number(fraction) + offset).padStart(6, '0');
  return { type: 'message', user: 'U1', ts, text };
}
function history(reply: (params: URLSearchParams) => Response) {
  const requests: URLSearchParams[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const params = new URLSearchParams(init.body as URLSearchParams);
    params.set('method', new URL(url).pathname);
    requests.push(params);
    return reply(params);
  });
  return requests;
}
afterEach(() => {
  vi.unstubAllGlobals();
});

// reason: The nightly worker needs disposable Postgres for admission and consumption.
describe.skipIf(!hasPostgresIntegrationDatabase)('Slack recovery', () => {
  it('admits a Slack message once from live delivery and history', async () => {
    const h = await createSlackReplayRuntime();
    try {
      const timeline = { rawChannelId: 'C1', rawThreadId: null };
      const seed = await seeded(h);
      for (const [index, type] of ['message', 'app_mention'].entries()) {
        const ts = seed.slice(0, -1) + (index + 1);
        const message = {
          type: 'message',
          ts,
          text: 'question-' + index,
          user: 'U1',
        };
        const live = () => h.live({ ...message, channel: 'C1', type });
        if (index === 0) await live();
        expect((await h.replay.save(timeline, message)).outcome).toBe(
          index === 0 ? 'duplicate' : 'saved',
        );
        if (index === 1) await live();
        await vi.waitFor(
          async () => {
            await h.drain();
            expect(h.calls).toHaveLength(2 * (index + 1));
          },
          { timeout: 10000 },
        );
        const { rows } = await h.db.service.pool.query(
          'SELECT id, state, raw_message_id, route_receipts_json FROM inbound_events ORDER BY seq',
        );
        expect(rows).toHaveLength(index + 1);
        expect(rows[index]).toMatchObject({
          state: 'completed',
          raw_message_id: ts,
        });
        expect(
          rows[index].route_receipts_json.map(
            (r: { outcome: string }) => r.outcome,
          ),
        ).toEqual(['admitted', 'admitted']);
        const admissions = await h.db.service.pool.query(
          'SELECT provider_account_id, consumed_by FROM live_admission_work_items WHERE inbound_event_id=$1 ORDER BY provider_account_id',
          [rows[index].id],
        );
        expect(admissions.rows).toEqual(
          ['first', 'second'].map((provider_account_id) => ({
            provider_account_id,
            consumed_by: expect.any(String),
          })),
        );
        const calls = h.calls.slice(index * 2);
        expect(calls.map((c) => c.account).sort()).toEqual(['first', 'second']);
        for (const call of calls) expect(call.prompt).toContain(message.text);
      }
    } finally {
      await h.close();
    }
  }, 30000);
  it('recovers missed Slack messages after reconnect from durable conversation cursors', async () => {
    const old = message(root, 1, 'before registration');
    const requests = history(() =>
      Response.json({ ok: true, messages: [old] }),
    );
    let h = await createSlackReplayRuntime('restart');
    try {
      const seed = await seeded(h);
      expect(requests).toHaveLength(0);
      expect(await h.replay.read({ ...channel, rawThreadId: root })).toBe(seed);
      expect(await h.replay.read({ ...channel, rawChannelId: 'D1' })).toBe(
        seed,
      );
      await h.stop();
      const corrected = {
        ...message(seed, 1, 'corrected plan'),
        edited: { user: 'U1', ts: message(seed, 5, '').ts },
      };
      const dm = message(seed, 2, 'private question');
      const reply = { ...message(seed, 3, 'routed answer'), thread_ts: root };
      const other = {
        ...message(seed, 4, 'unrouted answer'),
        thread_ts: old.ts,
      };
      const reads = history((p) =>
        Response.json({
          ok: true,
          messages: p.get('ts')
            ? [{ ...old, ts: root }, reply]
            : p.get('channel') === 'D1'
              ? [dm]
              : [other, reply, corrected],
        }),
      );
      h = await createSlackReplayRuntime('restart', h.db);
      await vi.waitFor(async () => {
        await h.drain();
        expect(h.calls).toHaveLength(5);
      }, wait);
      expect(
        reads
          .map((p) => [
            p.get('method'),
            p.get('channel'),
            p.get('ts'),
            p.get('oldest'),
          ])
          .sort(),
      ).toEqual([
        ['/api/conversations.history', 'C1', null, seed],
        ['/api/conversations.history', 'D1', null, seed],
        ['/api/conversations.replies', 'C1', root, seed],
      ]);
      const inbox = await h.db.service.pool.query(
        'SELECT raw_channel_id, raw_message_id, raw_thread_id FROM inbound_events ORDER BY raw_message_id',
      );
      expect(
        inbox.rows.map((r) => [
          r.raw_channel_id,
          r.raw_message_id,
          r.raw_thread_id,
        ]),
      ).toEqual([
        ['C1', corrected.ts, null],
        ['D1', dm.ts, null],
        ['C1', reply.ts, root],
      ]);
      const turns = await h.db.service.pool.query(
        'SELECT m.external_message_id, a.thread_id FROM live_admission_work_items a JOIN messages m ON m.id=a.message_id WHERE a.consumed_by IS NOT NULL ORDER BY m.external_message_id',
      );
      expect(
        turns.rows.map((r) => [r.external_message_id, r.thread_id]),
      ).toEqual([
        [corrected.ts, null],
        [corrected.ts, null],
        [dm.ts, null],
        [reply.ts, root],
        [reply.ts, root],
      ]);
      for (const m of [corrected, dm, reply])
        expect(h.calls.some((c) => c.prompt.includes(m.text))).toBe(true);
    } finally {
      await h.close();
    }
  }, 30000);

  it('resumes a partial Slack history scan and applies live sender and trigger rules', async () => {
    const h = await createSlackReplayRuntime('policy');
    try {
      const seed = await seeded(h);
      h.socket.emit('close');
      const newer = message(seed, 4, '<@UBOT> first page');
      const older = message(seed, 1, '@Main missed input');
      const blocked = { ...message(seed, 3, '@Main blocked'), user: 'U2' };
      const quiet = message(seed, 2, 'no mention');
      let resume = false;
      const reads = history((p) => {
        if (p.get('channel') === 'C2')
          return Response.json({ ok: true, messages: [blocked, quiet] });
        if (!p.has('cursor'))
          return Response.json({
            ok: true,
            messages: [newer],
            has_more: true,
            response_metadata: { next_cursor: 'next' },
          });
        if (!resume) return new Response(null, { status: 503 });
        return Response.json({ ok: true, messages: [older] });
      });
      h.socket.emit('connected');
      h.socket.emit('connected');
      await vi.waitFor(async () => {
        expect(reads.some((p) => p.get('cursor') === 'next')).toBe(true);
        await h.drain();
        expect(h.calls).toHaveLength(1);
        expect(h.calls[0].prompt).toContain('first page');
      }, wait);
      expect(await h.replay.read(channel)).toBe(seed);
      resume = true;
      await vi.waitFor(async () => {
        await h.drain();
        expect(await h.replay.read(channel)).toBe(reads[0].get('latest'));
        expect(h.calls).toHaveLength(2);
        expect(h.calls[1].prompt).toContain('missed input');
        const result = await h.db.service.pool.query(
          "SELECT raw_message_id FROM inbound_events WHERE state='completed' ORDER BY raw_message_id",
        );
        expect(result.rows.map((r) => r.raw_message_id)).toEqual([
          older.ts,
          quiet.ts,
          blocked.ts,
          newer.ts,
        ]);
      }, wait);
      await h.drain();
      expect(h.calls).toHaveLength(2);
      expect(reads[0].get('latest')).not.toBe(seed);
    } finally {
      await h.close();
    }
  }, 30000);
});
