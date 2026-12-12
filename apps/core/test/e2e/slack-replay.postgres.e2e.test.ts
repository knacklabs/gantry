import { describe, expect, it, vi } from 'vitest';
import { createSlackReplayRuntime } from '../harness/slack-replay-runtime.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';

// reason: The nightly worker needs disposable Postgres for admission and consumption.
describe.skipIf(!hasPostgresIntegrationDatabase)('Slack recovery', () => {
  it('admits a Slack message once from live delivery and history', async () => {
    const h = await createSlackReplayRuntime();
    try {
      const timeline = { rawChannelId: 'C1', rawThreadId: null };
      await h.replay.reconcile([timeline], '1797070815.000000');
      for (const [index, type] of ['message', 'app_mention'].entries()) {
        const ts = '1797070815.' + (index === 0 ? '100010' : '100020');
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
});
