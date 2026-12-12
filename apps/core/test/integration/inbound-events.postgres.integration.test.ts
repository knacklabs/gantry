import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { renderRuntimeSettingsYaml } from '@core/config/settings/runtime-settings-renderer.js';
import type {
  InboundEventInput,
  SlackTimeline,
  InboundClaimedEvent,
  InboundRouteReceipt,
  InboundClassification,
  InboundUnpackResult,
} from '@core/domain/ports/inbound-events.js';
import { PostgresInboundEventRepository } from '@core/adapters/storage/postgres/repositories/inbound-event-repository.postgres.js';
import { appsPostgres } from '@core/adapters/storage/postgres/schema/apps.js';
import { stableSha256Json } from '@core/shared/stable-hash.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Missing uniqueness, ordering or edge validation breaks these storage contracts.
// Existing canonical tests cannot observe raw events before decode; no test seam is added.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'durable inbound event crossing',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let inbox: PostgresInboundEventRepository;
    const event = (
      overrides: Partial<InboundEventInput> = {},
    ): InboundEventInput => ({
      appId: 'inbox-app',
      providerId: 'slack',
      connectionId: 'shared-connection',
      kind: 'message',
      eventKey: 'C1:100.1',
      rawChannelId: 'C1',
      rawThreadId: null,
      rawMessageId: '100.1',
      payload: { text: 'hello' },
      control: null,
      ...overrides,
    });
    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'inbox',
      });
      inbox = new PostgresInboundEventRepository(runtime.service.db);
      await runtime.service.db
        .insert(appsPostgres)
        .values(
          ['inbox-app', 'other-app'].map((id) => ({ id, slug: id, name: id })),
        );
    });
    afterAll(async () => {
      await runtime?.cleanup();
    });

    it('recovers pending thread heads after restart and fences stale settlements', async () => {
      const scope = {
        appId: 'inbox-app',
        providerId: 'teams',
        connectionId: 'teams-recovery',
      };
      const first = await inbox.save(event({ ...scope, eventKey: 'first' }));
      await inbox.save(event({ ...scope, eventKey: 'second' }));
      await inbox.save(event({ ...scope, connectionId: 'another-bot' }));
      if (first.outcome !== 'saved') throw new Error('Expected saved event');
      const restarted = new PostgresInboundEventRepository(runtime.service.db);
      const [claimed] = await restarted.claimHeads({ scope, limit: 4 });
      expect(claimed.id).toBe(first.event.id);
      expect(await restarted.claimHeads({ scope, limit: 4 })).toEqual([]);
      const guard = {
        appId: scope.appId,
        eventId: claimed.id,
        claimToken: claimed.claimToken,
        deadlineAt: claimed.deadlineAt,
      };
      expect(await restarted.settle({ ...guard, claimToken: 'stale' })).toEqual(
        {
          outcome: 'stale_claim',
        },
      );
      expect(await restarted.release(guard)).toEqual({ outcome: 'applied' });
      const [reclaimed] = await restarted.claimHeads({ scope, limit: 4 });
      expect(reclaimed.id).toBe(claimed.id);
      expect(reclaimed.claimToken).not.toBe(claimed.claimToken);
      expect(await restarted.settle(guard)).toEqual({ outcome: 'stale_claim' });
      expect(
        await restarted.cacheUnpacked({
          ...guardFor(reclaimed),
          unpacked: { outcome: 'dropped' },
        }),
      ).toEqual({ outcome: 'applied' });
      expect(
        await restarted.settle({
          ...guard,
          claimToken: reclaimed.claimToken,
        }),
      ).toEqual({ outcome: 'applied' });
      expect(await restarted.get(claimed.id, scope.appId)).toMatchObject({
        state: 'completed',
        payload: null,
      });
      expect(
        await restarted.save(event({ ...scope, eventKey: 'first' })),
      ).toMatchObject({
        outcome: 'duplicate',
        event: { state: 'completed', unpacked: null },
      });
      const [next] = await restarted.claimHeads({ scope, limit: 4 });
      expect(next.eventKey).toBe('second');
    });

    // Test audit: these cases own storage lifecycle contracts, not provider effects.
    // Credible regressions: renewed deadlines, stale writes, head-of-line controls,
    // lost receipts, and deletion/cache races. Existing save/restart tests cannot
    // observe those transitions. All exercise the real repository, with SQL only
    // to advance persisted clocks or hold database locks; no production seam.
    const guardFor = (row: InboundClaimedEvent) => ({
      appId: row.appId,
      eventId: row.id,
      claimToken: row.claimToken,
      deadlineAt: row.deadlineAt,
    });
    const destination = (agentId = 'agent'): InboundRouteReceipt => ({
      providerAccountId: 'account',
      agentId,
      conversationId: 'conversation',
      threadId: null,
      outcome: 'admitted',
      targetTurnId: null,
      commandId: null,
    });
    const messageResult = (): InboundUnpackResult => ({
      outcome: 'message',
      value: {
        chatJid: 'slack:C1',
        message: {
          id: 'message',
          chat_jid: 'slack:C1',
          sender: 'actor',
          sender_name: 'Sender',
          content: 'private text',
          timestamp: '2026-10-02T00:00:00.000Z',
        },
        destinations: [destination(), destination('second-agent')],
      },
    });

    it('claims four independent heads across workers while controls bypass blocked heads', async () => {
      const scope = {
        appId: 'inbox-app',
        providerId: 'slack',
        connectionId: 'lanes',
      };
      for (let i = 0; i < 6; i++)
        await inbox.save(
          event({
            ...scope,
            eventKey: `lane-${i}`,
            rawThreadId: `thread-${i}`,
          }),
        );
      await inbox.save(
        event({ ...scope, eventKey: 'behind', rawThreadId: 'thread-0' }),
      );
      const control = await inbox.save(
        event({
          ...scope,
          eventKey: 'stop',
          rawThreadId: 'thread-0',
          control: {
            actorId: 'actor',
            text: '/stop',
            entities: null,
            routeSelector: null,
          },
        }),
      );
      if (control.outcome !== 'saved') throw new Error('Expected control');
      const restarted = new PostgresInboundEventRepository(runtime.service.db);
      const claims = (
        await Promise.all([
          inbox.claimHeads({ scope, limit: 4 }),
          restarted.claimHeads({ scope, limit: 4 }),
        ])
      ).flat();
      expect(claims).toHaveLength(4);
      expect(new Set(claims.map((row) => row.rawThreadId)).size).toBe(4);
      expect(claims.map((row) => row.eventKey)).not.toContain('behind');
      const [stop] = await restarted.claimControls({ scope, limit: 1 });
      expect(stop.id).toBe(control.event.id);
      expect(await inbox.claimControls({ scope, limit: 1 })).toEqual([]);
    });

    it('keeps the first deadline and fences expired claims before releasing the next head', async () => {
      const scope = {
        appId: 'inbox-app',
        providerId: 'discord',
        connectionId: 'deadlines',
      };
      await inbox.save(event({ ...scope, eventKey: 'expired' }));
      await inbox.save(event({ ...scope, eventKey: 'next' }));
      const [first] = await inbox.claimHeads({ scope, limit: 4 });
      await runtime.service.pool.query(
        "UPDATE inbound_events SET claim_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
        [first.id],
      );
      expect(await inbox.renew(guardFor(first))).toBeNull();
      expect(
        await inbox.cacheUnpacked({
          ...guardFor(first),
          unpacked: { outcome: 'dropped' },
        }),
      ).toEqual({ outcome: 'stale_claim' });
      expect(
        await inbox.recordRouteReceipt({
          ...guardFor(first),
          receipt: destination(),
        }),
      ).toEqual({ outcome: 'stale_claim' });
      const [reclaimed] = await inbox.claimHeads({ scope, limit: 4 });
      expect(reclaimed.deadlineAt).toBe(first.deadlineAt);
      expect(reclaimed.claimToken).not.toBe(first.claimToken);
      expect(await inbox.settle(guardFor(first))).toEqual({
        outcome: 'stale_claim',
      });
      const renewed = await inbox.renew(guardFor(reclaimed));
      expect(renewed?.deadlineAt).toBe(first.deadlineAt);
      await runtime.service.pool.query(
        "UPDATE inbound_events SET deadline_at = date_trunc('milliseconds', clock_timestamp()) + interval '10 seconds' WHERE id = $1",
        [first.id],
      );
      const short = await inbox.get(first.id, scope.appId);
      if (!short?.deadlineAt) throw new Error('Expected short deadline');
      const clipped = await inbox.renew({
        ...guardFor(reclaimed),
        deadlineAt: short.deadlineAt,
      });
      expect(clipped).not.toBeNull();
      expect(clipped?.claimExpiresAt).toBe(short.deadlineAt);
      await runtime.service.pool.query(
        "UPDATE inbound_events SET deadline_at = date_trunc('milliseconds', clock_timestamp()) - interval '1 second' WHERE id = $1",
        [first.id],
      );
      const expired = await inbox.get(first.id, scope.appId);
      if (!expired?.deadlineAt) throw new Error('Expected deadline');
      const expiredGuard = {
        ...guardFor(reclaimed),
        deadlineAt: expired.deadlineAt,
      };
      expect(await inbox.settle(expiredGuard)).toEqual({
        outcome: 'stale_claim',
      });
      expect(
        await inbox.cacheUnpacked({
          ...expiredGuard,
          unpacked: { outcome: 'dropped' },
        }),
      ).toEqual({ outcome: 'stale_claim' });
      const [next] = await new PostgresInboundEventRepository(
        runtime.service.db,
      ).claimHeads({ scope, limit: 4 });
      expect(next.eventKey).toBe('next');
      expect(await inbox.get(first.id, scope.appId)).toMatchObject({
        state: 'set_aside',
        claimToken: null,
        failedOperation: 'deadline_expired',
        deadlineAt: expired.deadlineAt,
      });
    });

    it('bounds retries and set-aside transitions without letting late tokens write', async () => {
      const scope = {
        appId: 'inbox-app',
        providerId: 'teams',
        connectionId: 'retries',
      };
      await inbox.save(event({ ...scope, eventKey: 'retry' }));
      let [claimed] = await inbox.claimHeads({ scope, limit: 1 });
      const deadline = claimed.deadlineAt;
      for (let attempt = 1; attempt <= 6; attempt++) {
        expect(claimed.attempts).toBe(attempt);
        expect(claimed.deadlineAt).toBe(deadline);
        const beforeRetry = await runtime.service.pool.query(
          'SELECT clock_timestamp() AS now',
        );
        expect(
          await inbox.retryLater({
            ...guardFor(claimed),
            nextAttemptAt: new Date(Date.now() + 300_000).toISOString(),
            failedOperation: 'sender_lookup',
          }),
        ).toEqual({ outcome: 'applied' });
        const waiting = await inbox.get(claimed.id, scope.appId);
        if (attempt < 6) {
          const afterRetry = await runtime.service.pool.query(
            'SELECT clock_timestamp() AS now',
          );
          const gap = [1000, 4000, 10000, 25000, 40000][attempt - 1];
          expect(Date.parse(waiting!.nextAttemptAt!)).toBeGreaterThanOrEqual(
            Math.min(
              Date.parse(deadline),
              new Date(beforeRetry.rows[0].now).getTime() + gap,
            ),
          );
          expect(Date.parse(waiting!.nextAttemptAt!)).toBeLessThanOrEqual(
            Math.min(
              Date.parse(deadline),
              new Date(afterRetry.rows[0].now).getTime() + gap,
            ),
          );
        } else expect(waiting?.nextAttemptAt).toBeNull();
        expect(await inbox.claimHeads({ scope, limit: 1 })).toEqual([]);
        if (attempt < 6) {
          await runtime.service.pool.query(
            "UPDATE inbound_events SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE id = $1",
            [claimed.id],
          );
          [claimed] = await inbox.claimHeads({ scope, limit: 1 });
        }
      }
      expect(await inbox.get(claimed.id, scope.appId)).toMatchObject({
        state: 'set_aside',
        claimToken: null,
      });
      expect(await inbox.settle(guardFor(claimed))).toEqual({
        outcome: 'stale_claim',
      });
      await inbox.save(event({ ...scope, eventKey: 'manual-aside' }));
      const [manual] = await inbox.claimHeads({ scope, limit: 1 });
      expect(
        await inbox.setAside({
          ...guardFor(manual),
          failedOperation: 'sender_lookup',
        }),
      ).toEqual({ outcome: 'applied' });
      expect(
        await inbox.setAside({
          ...guardFor(manual),
          failedOperation: 'sender_lookup',
        }),
      ).toEqual({ outcome: 'stale_claim' });
    });

    it('counts only set-aside messages across connections in the selected runtime home and app', async () => {
      const appId = 'default';
      for (const [owner, providerId, connectionId] of [
        [appId, 'slack', 'first'],
        [appId, 'slack', 'second'],
        [appId, 'discord', 'third'],
        ['other-app', 'slack', 'first'],
      ]) {
        const scope = { appId: owner, providerId, connectionId };
        await inbox.save(event(scope));
        const [claim] = await inbox.claimHeads({ scope, limit: 1 });
        await inbox.setAside({
          ...guardFor(claim),
          failedOperation: 'sender_lookup',
        });
        await inbox.save(event({ ...scope, eventKey: 'waiting' }));
      }
      const home = runtime.artifactRoot;
      const settings = createDefaultRuntimeSettings();
      settings.storage.postgres.urlEnv = 'GANTRY_TEST_DATABASE_URL';
      settings.storage.postgres.schema = runtime.schemaName;
      fs.writeFileSync(
        path.join(home, 'settings.yaml'),
        renderRuntimeSettingsYaml(settings),
      );
      vi.stubEnv('GANTRY_HOME', path.join(home, 'other-home'));
      vi.stubEnv('HOME', home);
      vi.stubEnv('XDG_CONFIG_HOME', home);
      try {
        const { collectRuntimeStatus } = await import('@core/cli/status.js');
        const status = await collectRuntimeStatus(import.meta.url, home);
        expect(status.setAsideCounts).toMatchObject({ slack: 2, discord: 1 });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('retains a compact Slack receipt until its replay cursor passes it', async () => {
      const scope = {
        appId: 'replay',
        providerId: 'slack',
        connectionId: 'bot',
      };
      await runtime.service.db
        .insert(appsPostgres)
        .values({ id: scope.appId, slug: scope.appId, name: scope.appId });
      const top = { rawChannelId: 'C1', rawThreadId: null };
      const root = '1797070815.10000001';
      const thread = { ...top, rawThreadId: root };
      const seed = '1797070815.10000000';
      const reply = '1797070815.10000002';
      const message = (ts: string, timeline: SlackTimeline = top) =>
        event({
          ...scope,
          ...timeline,
          rawMessageId: ts,
          eventKey: JSON.stringify([timeline.rawChannelId, ts]),
        });
      await inbox.reconcileSlackReplay(scope, [top, thread, top], seed);
      await inbox.reconcileSlackReplay(scope, [top, thread], reply);
      expect(await inbox.readSlackReplay(scope, top)).toBe(seed);
      expect(
        await inbox.readSlackReplay({ ...scope, appId: 'other-app' }, top),
      ).toBeNull();
      expect(await inbox.save(message(reply, thread), undefined, top)).toEqual({
        outcome: 'invalid',
      });
      const complete = async (input: InboundEventInput) => {
        expect((await inbox.save(input)).outcome).toBe('saved');
        const [claim] = await inbox.claimHeads({ scope: input, limit: 1 });
        expect(await inbox.settle(guardFor(claim))).toEqual({
          outcome: 'applied',
        });
        return claim.id;
      };
      const rootId = await complete(message(root, thread));
      const replyId = await complete(message(reply, thread));
      for (const change of [
        { connectionId: 'other' },
        { providerId: 'teams' },
        { kind: 'slash' as const },
      ])
        await complete({ ...message(reply), ...change });
      await complete(message(reply, { ...top, rawChannelId: 'C2' }));
      await complete(
        message('1797070815.10000003', {
          ...top,
          rawThreadId: '1797070814.000000',
        }),
      );
      const sweep = {
        appId: scope.appId,
        settledBefore: new Date().toISOString(),
        limit: 10,
      };
      await runtime.service.pool.query(
        "UPDATE inbound_events SET settled_at = now() - interval '31 days' WHERE app_id=$1",
        [scope.appId],
      );
      expect(await inbox.sweepCompleted(sweep)).toBe(5);
      expect(await inbox.get(rootId, scope.appId)).toMatchObject({
        state: 'completed',
        payload: null,
        control: null,
        unpacked: null,
      });
      expect(
        (await inbox.save(message(reply, thread), undefined, thread)).outcome,
      ).toBe('duplicate');
      expect(await inbox.advanceSlackReplay(scope, top, seed, root)).toBe(true);
      expect(await inbox.advanceSlackReplay(scope, top, seed, reply)).toBe(
        false,
      );
      expect(await inbox.advanceSlackReplay(scope, top, root, seed)).toBe(
        false,
      );
      expect(await inbox.sweepCompleted(sweep)).toBe(1);
      expect(await inbox.get(rootId, scope.appId)).toBeNull();
      expect((await inbox.save(message(root), undefined, top)).outcome).toBe(
        'covered',
      );
      expect(await inbox.get(replyId, scope.appId)).toMatchObject({
        state: 'completed',
      });
      await inbox.reconcileSlackReplay(scope, [top], reply);
      expect(await inbox.readSlackReplay(scope, thread)).toBeNull();
      expect(await inbox.sweepCompleted(sweep)).toBe(1);
      expect(
        (await inbox.save(message(reply, thread), undefined, thread)).outcome,
      ).toBe('inactive');
    });

    it('expires completed and dropped identities in batches after 30 days from settlement', async () => {
      const appId = 'retention';
      await runtime.service.db
        .insert(appsPostgres)
        .values({ id: appId, slug: appId, name: appId });
      const scope = { appId, providerId: 'slack', connectionId: 'retention' };
      const pool = runtime.service.pool;
      const {
        rows: [clock],
      } = await pool.query("SELECT now() - interval '30 days' AS cutoff");
      const sweep = {
        appId,
        settledBefore: clock.cutoff.toISOString(),
        limit: 2,
      };
      for (const eventKey of [
        'completed',
        'dropped',
        'third',
        'recent',
        'aside',
        'claimed',
        'pending',
      ]) {
        await inbox.save(event({ ...scope, eventKey }));
        if (eventKey === 'pending') continue;
        const [claim] = await inbox.claimHeads({ scope, limit: 1 });
        const guard = guardFor(claim);
        if (eventKey === 'claimed') continue;
        if (eventKey === 'aside') {
          await inbox.setAside({ ...guard, failedOperation: 'sender_lookup' });
          continue;
        }
        if (eventKey === 'dropped') {
          await inbox.cacheUnpacked({
            ...guard,
            unpacked: { outcome: 'dropped' },
          });
        }
        expect(await inbox.settle(guard)).toEqual({ outcome: 'applied' });
      }
      await pool.query(
        `UPDATE inbound_events SET received_at = $2::timestamptz - interval '2 days',
           settled_at = CASE WHEN state = 'completed' THEN $2::timestamptz +
             CASE WHEN event_key = 'recent' THEN interval '1 second' ELSE interval '-1 second' END END
         WHERE app_id = $1`,
        [appId, sweep.settledBefore],
      );
      await inbox.save(
        event({ ...scope, appId: 'other-app', eventKey: 'foreign' }),
      );
      await pool.query(
        `UPDATE inbound_events SET state='completed', payload=NULL,
        settled_at=$1::timestamptz - interval '1 day' WHERE app_id='other-app' AND event_key='foreign'`,
        [sweep.settledBefore],
      );
      expect(await inbox.sweepCompleted(sweep)).toBe(2);
      expect(await inbox.sweepCompleted(sweep)).toBe(1);
      expect(await inbox.sweepCompleted(sweep)).toBe(0);
      const remaining = await pool.query(
        'SELECT event_key FROM inbound_events WHERE connection_id = $1 ORDER BY event_key',
        [scope.connectionId],
      );
      expect(remaining.rows.map((row) => row.event_key)).toEqual([
        'aside',
        'claimed',
        'foreign',
        'pending',
        'recent',
      ]);
    });

    it('rechecks state and settlement time when a locked identity changes during expiry', async () => {
      const appId = 'recheck';
      await runtime.service.db
        .insert(appsPostgres)
        .values({ id: appId, slug: appId, name: appId });
      const pool = runtime.service.pool;
      for (const eventKey of ['changed-state', 'changed-time']) {
        await inbox.save(event({ appId, eventKey }));
      }
      const newlyRouted = event({ appId, connectionId: 'newly-routed' });
      await inbox.save(newlyRouted);
      await pool.query(
        "UPDATE inbound_events SET state='completed', settled_at=now()-interval '31 days' WHERE app_id=$1",
        [appId],
      );
      const gate = await pool.connect();
      let sweep: Promise<number> | undefined;
      try {
        await gate.query('BEGIN');
        await gate.query(
          `UPDATE inbound_events SET
          state=CASE WHEN event_key='changed-state' THEN 'set_aside' ELSE state END,
          settled_at=CASE WHEN event_key='changed-time' THEN now() ELSE settled_at END
          WHERE app_id=$1`,
          [appId],
        );
        sweep = inbox.sweepCompleted({
          appId,
          settledBefore: new Date(Date.now() - 30 * 86400000).toISOString(),
          limit: 3,
        });
        await expect
          .poll(
            async () =>
              (
                await gate.query(
                  'SELECT EXISTS (SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting',
                )
              ).rows[0].waiting,
          )
          .toBe(true);
        await inbox.reconcileSlackReplay(newlyRouted, [newlyRouted], '100.0');
        await gate.query('COMMIT');
        expect(await sweep).toBe(0);
      } finally {
        await gate.query('ROLLBACK');
        gate.release();
        await sweep;
      }
      expect(
        (
          await pool.query('SELECT id FROM inbound_events WHERE app_id=$1', [
            appId,
          ])
        ).rows,
      ).toHaveLength(3);
    });

    it('pins cached destinations and route receipts across restart before settlement', async () => {
      const scope = {
        appId: 'inbox-app',
        providerId: 'slack',
        connectionId: 'receipts',
      };
      await inbox.save(event({ ...scope, eventKey: 'fanout' }));
      const [claimed] = await inbox.claimHeads({ scope, limit: 1 });
      const guard = guardFor(claimed);
      expect(
        await inbox.cacheUnpacked({ ...guard, unpacked: messageResult() }),
      ).toEqual({ outcome: 'applied' });
      expect(
        await inbox.cacheUnpacked({
          ...guard,
          unpacked: { outcome: 'dropped' },
        }),
      ).toEqual({ outcome: 'applied' });
      expect((await inbox.get(claimed.id, scope.appId))?.unpacked).toEqual(
        messageResult(),
      );
      expect(await inbox.settle(guard)).toEqual({
        outcome: 'incomplete_routes',
      });
      const receipt = { ...destination(), targetTurnId: 'original-turn' };
      expect(await inbox.recordRouteReceipt({ ...guard, receipt })).toEqual({
        outcome: 'recorded',
        receipt,
      });
      await inbox.release(guard);
      const restarted = new PostgresInboundEventRepository(runtime.service.db);
      const [resumed] = await restarted.claimHeads({ scope, limit: 1 });
      expect(resumed.routeReceipts).toEqual([receipt]);
      expect(
        await restarted.recordRouteReceipt({
          ...guardFor(resumed),
          receipt: { ...receipt, targetTurnId: 'successor' },
        }),
      ).toEqual({ outcome: 'duplicate', receipt });
      expect(await restarted.settle(guardFor(resumed))).toEqual({
        outcome: 'incomplete_routes',
      });
      await restarted.recordRouteReceipt({
        ...guardFor(resumed),
        receipt: { ...destination('second-agent'), outcome: 'dropped' },
      });
      expect(await restarted.settle(guardFor(resumed))).toEqual({
        outcome: 'applied',
      });
      expect(
        await restarted.save(event({ ...scope, eventKey: 'fanout' })),
      ).toMatchObject({
        outcome: 'duplicate',
        event: { state: 'completed', unpacked: null, payload: null },
      });
    });

    it('settles controls without retaining incoming content', async () => {
      const scope = {
        appId: 'inbox-app',
        providerId: 'discord',
        connectionId: 'control-content',
      };
      const input = event({
        ...scope,
        kind: 'slash',
        eventKey: 'command',
        payload: { text: '/rename secret', arguments: ['private'] },
        control: {
          actorId: 'private-actor',
          text: '/rename secret',
          entities: { arguments: 'private' },
          routeSelector: 'private-selector',
        },
      });
      await inbox.save(input);
      const [claimed] = await inbox.claimControls({ scope, limit: 1 });
      const receipt = {
        ...destination(),
        outcome: 'control' as const,
        targetTurnId: 'turn',
        commandId: 'command',
      };
      // Extra runtime fields must never cross the compact receipt boundary.
      await inbox.recordRouteReceipt({
        ...guardFor(claimed),
        receipt: {
          ...receipt,
          ...{ text: 'secret', actor: 'private', arguments: ['private'] },
        },
      });
      expect(await inbox.settle(guardFor(claimed))).toEqual({
        outcome: 'applied',
      });
      const restarted = new PostgresInboundEventRepository(runtime.service.db);
      const completed = await restarted.get(claimed.id, scope.appId);
      expect(completed).toMatchObject({
        payload: null,
        unpacked: null,
        control: null,
        routeReceipts: [receipt],
        state: 'completed',
      });
      expect(await restarted.save(input)).toEqual({
        outcome: 'duplicate',
        event: completed,
      });
      expect((await restarted.get(claimed.id, scope.appId))?.settledAt).toBe(
        completed?.settledAt,
      );
      expect(await restarted.claimControls({ scope, limit: 4 })).toEqual([]);
      expect(await restarted.claimHeads({ scope, limit: 4 })).toEqual([]);
    });

    it('guards held deletes against claimed caching across restart and raw source scopes', async () => {
      const scope = {
        appId: 'inbox-app',
        providerId: 'slack',
        connectionId: 'delete-crossing',
      };
      for (const [eventKey, overrides] of [
        ['claimed', {}],
        ['pending', { rawThreadId: 'other-thread' }],
        ['aside', { rawThreadId: 'aside-thread' }],
        ['other-channel', { rawChannelId: 'C2' }],
        ['other-source', { connectionId: 'another-source' }],
        ['other-app', { appId: 'other-app' }],
        ['other-provider', { providerId: 'discord' }],
      ] as const)
        await inbox.save(event({ ...scope, eventKey, ...overrides }));
      const [claimed] = await inbox.claimHeads({ scope, limit: 1 });
      expect(
        await inbox.cacheUnpacked({
          ...guardFor(claimed),
          unpacked: messageResult(),
        }),
      ).toEqual({ outcome: 'applied' });
      await runtime.service.pool.query(
        "UPDATE inbound_events SET state = 'set_aside' WHERE event_key = 'aside' AND connection_id = $1",
        [scope.connectionId],
      );
      const deleted = await inbox.markHeldDeleted({
        ...scope,
        rawChannelId: 'C1',
        rawMessageIds: ['missing', '100.1', '100.1'],
      });
      expect(deleted).toBe(3);
      const restarted = new PostgresInboundEventRepository(runtime.service.db);
      expect(
        await restarted.cacheUnpacked({
          ...guardFor(claimed),
          unpacked: messageResult(),
        }),
      ).toEqual({ outcome: 'deleted' });
      expect(
        await restarted.markHeldDeleted({
          ...scope,
          rawChannelId: 'C1',
          rawMessageIds: ['100.1'],
        }),
      ).toBe(3);
      const rows = await runtime.service.pool.query(
        'SELECT event_key, deleted FROM inbound_events WHERE connection_id = $1 OR event_key = $2',
        [scope.connectionId, 'other-source'],
      );
      expect(
        rows.rows
          .filter((row) => row.deleted)
          .map((row) => row.event_key)
          .sort(),
      ).toEqual(['aside', 'claimed', 'pending']);
      for (const receipt of [destination(), destination('second-agent')]) {
        expect(
          await restarted.recordRouteReceipt({ ...guardFor(claimed), receipt }),
        ).toEqual({
          outcome: 'recorded',
          receipt: { ...receipt, outcome: 'dropped' },
        });
      }
      expect(await restarted.settle(guardFor(claimed))).toEqual({
        outcome: 'applied',
      });
      expect(
        await restarted.save(event({ ...scope, eventKey: 'claimed' })),
      ).toMatchObject({
        outcome: 'duplicate',
        event: { state: 'completed', deleted: true },
      });
      expect(
        await restarted.markHeldDeleted({
          ...scope,
          rawChannelId: 'C1',
          rawMessageIds: [],
        }),
      ).toBe(0);
      expect(
        await restarted.markHeldDeleted({
          ...scope,
          rawChannelId: 'C1',
          rawMessageIds: ['future'],
        }),
      ).toBe(0);
      const future = await restarted.save(
        event({ ...scope, eventKey: 'future', rawMessageId: 'future' }),
      );
      expect(future).toMatchObject({
        outcome: 'saved',
        event: { deleted: false },
      });
    });

    it('saves typed messages and slash events once across shared-account restart', async () => {
      const first = await inbox.save(event());
      expect(first.outcome).toBe('saved');
      if (first.outcome !== 'saved') throw new Error('Expected saved event');
      const restarted = new PostgresInboundEventRepository(runtime.service.db);
      const duplicate = await restarted.save(
        event({ payload: { text: 'redelivery' } }),
      );
      expect(duplicate).toEqual({ outcome: 'duplicate', event: first.event });
      const slash = await inbox.save(
        event({ kind: 'slash', eventKey: 'interaction-1', rawMessageId: null }),
      );
      expect(slash.outcome).toBe('saved');
      if (slash.outcome !== 'saved') throw new Error('Expected saved slash');
      expect(slash.event.seq).toBeGreaterThan(first.event.seq);
      expect(first.event).toMatchObject({
        state: 'pending',
        attempts: 0,
        deadlineAt: null,
        deleted: false,
        payload: { text: 'hello' },
      });
      expect(first.event.receivedAt).toMatch(/^\d{4}-.*Z$/);
      for (const overrides of [
        { appId: 'other-app' },
        { connectionId: 'other-connection' },
        { providerId: 'discord' as const },
      ]) {
        expect((await inbox.save(event(overrides))).outcome).toBe('saved');
      }
    });

    it('keeps overlapping saves behind an uncommitted earlier save', async () => {
      const scope = {
        appId: 'inbox-app',
        providerId: 'slack',
        connectionId: 'overlap',
      };
      const gate = await runtime.service.pool.connect();
      const lock = 'inbox-overlap-' + runtime.schemaName;
      let first: ReturnType<typeof inbox.save> | undefined;
      let second: ReturnType<typeof inbox.save> | undefined;
      let secondFinished = false;
      try {
        await gate.query('BEGIN');
        await gate.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lock]);
        // Pause the real saver after sequence allocation but before its commit.
        await runtime.service.pool
          .query(`CREATE FUNCTION pause_inbox_save() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN IF NEW.connection_id = 'overlap' AND NEW.event_key = 'first' THEN
          PERFORM pg_advisory_xact_lock(hashtext('${lock}')); END IF; RETURN NEW; END $$`);
        await runtime.service.pool.query(
          'CREATE TRIGGER pause_inbox_save BEFORE INSERT ON inbound_events FOR EACH ROW EXECUTE FUNCTION pause_inbox_save()',
        );
        first = inbox.save(event({ ...scope, eventKey: 'first' }));
        await expect
          .poll(
            async () =>
              (
                await runtime.service.pool.query(
                  "SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = ((hashtext($1)::bigint & 4294967295)::oid)",
                  [lock],
                )
              ).rows[0].count,
          )
          .toBe(1);
        second = inbox
          .save(event({ ...scope, eventKey: 'second' }))
          .then((result) => {
            secondFinished = true;
            return result;
          });
        const saveLock = JSON.stringify([
          'inbound-save',
          scope.appId,
          scope.providerId,
          scope.connectionId,
        ]);
        await expect
          .poll(
            async () =>
              secondFinished ||
              (
                await runtime.service.pool.query(
                  "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = ((hashtextextended($1, 0) & 4294967295)::oid)) AS waiting",
                  [saveLock],
                )
              ).rows[0].waiting,
          )
          .toBe(true);
        expect(secondFinished).toBe(false);
        // Neither the uncommitted event nor its successor can escape to a worker.
        expect(await inbox.claimHeads({ scope, limit: 4 })).toEqual([]);
      } finally {
        await gate.query('ROLLBACK');
        gate.release();
        await Promise.allSettled([first, second]);
        await runtime.service.pool.query(
          'DROP TRIGGER IF EXISTS pause_inbox_save ON inbound_events',
        );
        await runtime.service.pool.query(
          'DROP FUNCTION IF EXISTS pause_inbox_save()',
        );
      }
      const [savedFirst, savedSecond] = await Promise.all([first, second]);
      if (savedFirst?.outcome !== 'saved' || savedSecond?.outcome !== 'saved')
        throw new Error('Expected overlapping saves');
      expect(savedFirst.event.seq).toBeLessThan(savedSecond.event.seq);
      const [head] = await inbox.claimHeads({ scope, limit: 4 });
      expect(head.id).toBe(savedFirst.event.id);
    });

    it('serializes a committed held-delete guard before a waiting cache write', async () => {
      const scope = {
        appId: 'inbox-app',
        providerId: 'discord',
        connectionId: 'delete-race',
      };
      await inbox.save(event({ ...scope, eventKey: 'race' }));
      const [claimed] = await inbox.claimHeads({ scope, limit: 1 });
      const gate = await runtime.service.pool.connect();
      const lock = `live_admission_active_backlog:${scope.appId}`;
      let deletion: Promise<number> | undefined;
      let cache: ReturnType<typeof inbox.cacheUnpacked> | undefined;
      try {
        await gate.query('BEGIN');
        await gate.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lock]);
        deletion = inbox.markHeldDeleted({
          ...scope,
          rawChannelId: 'C1',
          rawMessageIds: ['100.1'],
        });
        await expect
          .poll(
            async () =>
              (
                await runtime.service.pool.query(
                  "SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = ((hashtext($1)::bigint & 4294967295)::oid)",
                  [lock],
                )
              ).rows[0].count,
          )
          .toBe(1);
        cache = inbox.cacheUnpacked({
          ...guardFor(claimed),
          unpacked: messageResult(),
        });
      } finally {
        await gate.query('ROLLBACK');
        gate.release();
        await Promise.allSettled([deletion, cache]);
      }
      expect(await deletion).toBe(1);
      expect(await cache).toEqual({ outcome: 'deleted' });
      const restarted = new PostgresInboundEventRepository(runtime.service.db);
      expect(await restarted.get(claimed.id, scope.appId)).toMatchObject({
        deleted: true,
        unpacked: null,
      });
    });

    it('allocates unique received positions and deduplicates concurrent saves', async () => {
      const saved = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          inbox.save(
            event({ eventKey: `ordered-${i}`, connectionId: 'ordered' }),
          ),
        ),
      );
      const sequences = saved.map((result) => {
        if (result.outcome !== 'saved') throw new Error('Expected saved event');
        return result.event.seq;
      });
      expect(new Set(sequences).size).toBe(8);
      const duplicate = await Promise.all(
        Array.from({ length: 4 }, () =>
          inbox.save(event({ eventKey: 'concurrent-duplicate' })),
        ),
      );
      expect(
        duplicate.filter((result) => result.outcome === 'saved'),
      ).toHaveLength(1);
      expect(
        new Set(
          duplicate.map((result) =>
            'event' in result ? result.event.id : null,
          ),
        ).size,
      ).toBe(1);
    });

    it('preserves raw held-delete scope without depending on thread or account lookups', async () => {
      const input = event({ eventKey: 'held-delete', rawThreadId: null });
      const result = await inbox.save(input);
      if (result.outcome !== 'saved') throw new Error('Expected saved event');
      expect(await inbox.get(result.event.id, input.appId)).toMatchObject({
        appId: input.appId,
        providerId: 'slack',
        connectionId: 'shared-connection',
        rawChannelId: 'C1',
        rawThreadId: null,
        rawMessageId: '100.1',
      });
      expect(await inbox.get(result.event.id, 'other-app')).toBeNull();
    });

    it('retains malformed supported envelopes with unknown scope across restart and replay', async () => {
      const payload = { message: { text: 'unreadable supported message' } };
      const classification: InboundClassification = {
        outcome: 'malformed',
        reason: 'invalid_message',
        event: {
          ...event(),
          kind: 'malformed',
          rawChannelId: '',
          rawMessageId: null,
          eventKey: stableSha256Json(payload),
          payload,
          reason: 'invalid_message',
        },
      };
      if (classification.outcome !== 'malformed')
        throw new Error('Expected malformed classification');
      const input = classification.event;
      const saved = await inbox.save(input);
      expect(saved.outcome).toBe('saved');
      if (saved.outcome !== 'saved')
        throw new Error('Expected saved malformed envelope');
      const restarted = new PostgresInboundEventRepository(runtime.service.db);
      expect(await restarted.get(saved.event.id, 'inbox-app')).toMatchObject({
        kind: 'malformed',
        rawChannelId: '',
        payload,
        failedOperation: 'invalid_message',
        state: 'pending',
      });
      expect(await restarted.save(input)).toEqual({
        outcome: 'duplicate',
        event: saved.event,
      });
      expect(
        await inbox.save({ ...input, reason: payload.message.text }),
      ).toEqual({ outcome: 'invalid' });
    });

    it('retains a qualified question candidate and ordinary fallback in cached unpacking', async () => {
      const saved = await inbox.save(
        event({
          eventKey: 'question-reply',
          providerId: 'telegram',
          connectionId: 'bot-connection',
          rawChannelId: 'chat',
          rawThreadId: 'topic',
        }),
      );
      if (saved.outcome !== 'saved') throw new Error('Expected saved reply');
      const unpacked: InboundUnpackResult = {
        outcome: 'question_reply',
        reply: {
          appId: 'inbox-app',
          providerId: 'telegram',
          connectionId: 'bot-connection',
          rawChannelId: 'chat',
          rawThreadId: 'topic',
          providerAccountId: 'bot-account',
          promptMessageId: 'prompt',
          promptAuthorId: 'bot',
          promptAuthorIsBot: true,
          referenceAlias: 'question-alias',
          actorId: 'sender',
          answer: 'answer',
        },
        fallback: {
          id: 'reply',
          chat_jid: 'tg:chat',
          sender: 'sender',
          sender_name: 'Sender',
          content: 'answer',
          timestamp: '2026-10-02T00:00:00.000Z',
        },
      };
      // Storage crossing only; T11 owns executing the durable answer handler.
      const [claimed] = await inbox.claimHeads({
        scope: {
          appId: 'inbox-app',
          providerId: 'telegram',
          connectionId: 'bot-connection',
        },
        limit: 1,
      });
      expect(
        await inbox.cacheUnpacked({ ...guardFor(claimed), unpacked }),
      ).toEqual({ outcome: 'applied' });
      const restarted = new PostgresInboundEventRepository(runtime.service.db);
      expect(
        (await restarted.get(saved.event.id, 'inbox-app'))?.unpacked,
      ).toEqual(unpacked);
    });

    it('rejects raw content without an owning app', async () => {
      await expect(
        inbox.save(event({ appId: 'missing-app' })),
      ).rejects.toMatchObject({
        cause: { code: '23503' },
      });
    });

    it('does not save unsupported classifications or invalid repository inputs', async () => {
      const before = await runtime.service.pool.query(
        'SELECT count(*)::int AS count FROM inbound_events',
      );
      expect(await inbox.save({ outcome: 'unsupported' })).toEqual({
        outcome: 'unsupported',
      });
      for (const input of [
        event({ eventKey: '' }),
        event({ rawChannelId: '' }),
        { ...event(), providerId: 'unknown' },
        { ...event(), providerId: 'app' },
        { ...event(), payload: undefined },
        { ...event(), providerAccountId: 'account' },
      ]) {
        expect(await inbox.save(input)).toEqual({ outcome: 'invalid' });
      }
      const after = await runtime.service.pool.query(
        'SELECT count(*)::int AS count FROM inbound_events',
      );
      expect(after.rows[0].count).toBe(before.rows[0].count);
    });
  },
);
