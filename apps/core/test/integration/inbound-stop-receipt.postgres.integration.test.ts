import '@core/channels/register-builtins.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresInboundEventRepository } from '@core/adapters/storage/postgres/repositories/inbound-event-repository.postgres.js';
import { makeInboundStopCutoffKey } from '@core/adapters/storage/postgres/repositories/canonical-router-state-repository.postgres.js';
import { DEFAULT_AGENT_ID } from '@core/adapters/storage/postgres/seeds.js';
import type {
  InboundEventInput,
  InboundOrigin,
  InboundStopInput,
} from '@core/domain/ports/inbound-events.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Test audit: owns atomic stop receipt/cutoff/command and waiting cancellation.
// Closest: inbound-handoff proves message/admission atomicity, not stop writes.
// A separate commit, re-resolving a duplicate, or an unqualified target breaks
// these cases. All use the public storage boundary and real Postgres, with no
// production-only test seam. Runtime cancellation/replay remains T9's proof.
// reason: CI supplies the disposable Postgres database.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'pinned inbound stop transaction',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let inbox: PostgresInboundEventRepository;
    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'stop_receipt',
      });
      inbox = new PostgresInboundEventRepository(runtime.service.db);
    });
    afterAll(async () => {
      await runtime?.cleanup();
    });

    async function save(name: string, key: string, control = false) {
      const raw: InboundEventInput = {
        appId: 'default',
        providerId: 'telegram',
        connectionId: name,
        kind: 'message',
        eventKey: key,
        rawChannelId: name,
        rawThreadId: null,
        rawMessageId: key,
        payload: { text: control ? '/stop' : key },
        control: control
          ? {
              actorId: 'reader',
              text: '/stop',
              entities: null,
              routeSelector: null,
            }
          : null,
      };
      const saved = await inbox.save(raw);
      if (!('event' in saved)) throw new Error('Event was not saved');
      return { raw, event: saved.event };
    }
    async function prepare(
      name: string,
      key = 'stop',
      providerAccountId?: string,
    ) {
      const { raw } = await save(name, key, true);
      const [event] = await inbox.claimControls({ scope: raw, limit: 1 });
      const origin: InboundOrigin = {
        ...raw,
        eventId: event.id,
        seq: event.seq,
        claimToken: event.claimToken,
        deadlineAt: event.deadlineAt,
      };
      const context = await runtime.ops.getAgentTurnContext({
        agentFolder: 'main_agent',
        executionProviderId: 'anthropic:claude-agent-sdk',
        conversationJid: `tg:${name}`,
        providerAccountId,
        hydrateMemory: false,
      });
      if (!context) throw new Error('Session was not created');
      // Read the bound account created by the real session route, not a guessed id.
      const { rows } = await runtime.service.pool.query(
        'SELECT provider_account_id FROM conversations c JOIN agent_sessions s ON s.conversation_id=c.id WHERE s.id=$1',
        [context.agentSessionId],
      );
      const scope: InboundStopInput['scope'] = {
        ...raw,
        conversationId: `tg:${name}`,
        threadId: null,
        providerAccountId: rows[0].provider_account_id,
        agentId: context.agentId,
      };
      return { origin, scope, context };
    }
    type Prepared = Awaited<ReturnType<typeof prepare>>;
    async function start(prepared: Prepared, id: string) {
      const turn = await runtime.repositories.liveTurns.claimLiveTurn({
        id,
        stopAliasJids: [prepared.scope.rawChannelId],
        workerInstanceId: 'worker-stop',
        scope: {
          appId: 'default',
          agentSessionId: prepared.context.agentSessionId,
          conversationId: prepared.scope.conversationId,
          threadId: prepared.scope.threadId,
        },
      });
      expect(turn?.id).toBe(id);
      return id;
    }
    async function cutoff(prepared: Prepared) {
      const result = await runtime.service.pool.query(
        'SELECT value FROM router_state WHERE key=$1',
        [makeInboundStopCutoffKey(prepared.scope)],
      );
      return result.rows[0]?.value;
    }
    async function commands(id: string) {
      return (
        await runtime.service.pool.query(
          'SELECT id, live_turn_id, command_type FROM live_turn_commands WHERE live_turn_id=$1',
          [id],
        )
      ).rows;
    }

    async function admit(p: Prepared, saved: Awaited<ReturnType<typeof save>>) {
      const [event] = await inbox.claimHeads({ scope: saved.raw, limit: 1 });
      expect(event.id).toBe(saved.event.id);
      const origin: InboundOrigin = {
        ...saved.raw,
        eventId: event.id,
        seq: event.seq,
        claimToken: event.claimToken,
        deadlineAt: event.deadlineAt,
      };
      const destination = {
        providerAccountId: p.scope.providerAccountId!,
        agentId: DEFAULT_AGENT_ID,
        conversationId: p.scope.conversationId,
        threadId: null,
      };
      const message = {
        id: saved.raw.eventKey,
        chat_jid: destination.conversationId,
        sender: 'reader',
        sender_name: 'Reader',
        content: saved.raw.eventKey,
        provider: 'telegram',
        timestamp: new Date().toISOString(),
      };
      await inbox.cacheUnpacked({
        ...origin,
        unpacked: {
          outcome: 'message',
          value: {
            chatJid: message.chat_jid,
            message,
            destinations: [destination],
          },
        },
      });
      const result = await runtime.ops.storeMessageWithLiveAdmission(
        { ...message, providerAccountId: destination.providerAccountId },
        {
          appId: 'default',
          agentId: destination.agentId,
          providerAccountId: destination.providerAccountId,
          sessionCommand: true,
          inboundOrigin: origin,
        },
      );
      expect(result?.outcome).toBe('enqueued');
      await inbox.settle(origin);
      return result;
    }

    it('rolls back cutoff, waiting cancellation and command if the receipt cannot commit', async () => {
      const earlier = await save('rollback-stop', 'waiting');
      const p = await prepare('rollback-stop');
      const admission = await admit(p, earlier);
      if (!admission || admission.outcome === 'overloaded')
        throw new Error('Missing admission');
      const turn = await start(p, 'turn-rollback-stop');
      await runtime.service.pool
        .query(`CREATE FUNCTION reject_stop_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'receipt failed'; END $$`);
      await runtime.service.pool
        .query(`CREATE TRIGGER reject_stop_receipt BEFORE UPDATE OF route_receipts_json ON inbound_events
      FOR EACH ROW EXECUTE FUNCTION reject_stop_receipt()`);
      try {
        await expect(inbox.recordStop(p)).rejects.toThrow();
        expect(await cutoff(p)).toBeUndefined();
        expect(
          (await inbox.get(p.origin.eventId, 'default'))?.routeReceipts,
        ).toEqual([]);
        expect(await commands(turn)).toEqual([]);
        expect(
          (
            await runtime.service.pool.query(
              'SELECT consumed_at FROM live_admission_work_items WHERE id=$1',
              [admission.item.id],
            )
          ).rows,
        ).toEqual([{ consumed_at: null }]);
      } finally {
        await runtime.service.pool.query(
          'DROP TRIGGER reject_stop_receipt ON inbound_events',
        );
        await runtime.service.pool.query('DROP FUNCTION reject_stop_receipt()');
      }
      const result = await inbox.recordStop(p);
      expect(result).toMatchObject({
        outcome: 'recorded',
        receipt: { targetTurnId: turn, outcome: 'control' },
      });
      if (!('receipt' in result)) throw new Error('Missing receipt');
      expect(await commands(turn)).toEqual([
        {
          id: result.receipt.commandId,
          live_turn_id: turn,
          command_type: 'stop',
        },
      ]);
      expect(await cutoff(p)).toBe(String(p.origin.seq));
    });

    it.each([true, false])(
      'concurrent duplicates pin the original turn or null (active=%s)',
      async (active) => {
        const p = await prepare(`duplicate-${active}`);
        const target = active ? await start(p, 'turn-original') : null;
        const results = await Promise.all([
          inbox.recordStop(p),
          inbox.recordStop(p),
        ]);
        expect(results.map((r) => r.outcome).sort()).toEqual([
          'duplicate',
          'recorded',
        ]);
        const receipts = results.map((r) =>
          'receipt' in r ? r.receipt : null,
        );
        expect(receipts[0]).toEqual(receipts[1]);
        expect(receipts[0]).toMatchObject({
          outcome: 'control',
          targetTurnId: target,
        });
        if (active) {
          expect(await commands(target!)).toEqual([
            {
              id: receipts[0]?.commandId,
              live_turn_id: target,
              command_type: 'stop',
            },
          ]);
          await runtime.repositories.liveTurns.transitionLiveTurnState({
            id: target!,
            fromStates: ['claimed'],
            toState: 'completed',
          });
        } else expect(receipts[0]?.commandId).toBeNull();
        const successor = await start(p, `successor-${active}`);
        const restarted = new PostgresInboundEventRepository(
          runtime.service.db,
        );
        expect(await restarted.recordStop(p)).toEqual({
          outcome: 'duplicate',
          receipt: receipts[0],
        });
        expect(await commands(successor)).toEqual([]);
        expect(receipts[0]).not.toHaveProperty('actorId');
        expect(receipts[0]).not.toHaveProperty('text');
      },
    );

    // Both session routes are valid: the account lives on the conversation row,
    // whether or not its id contains the account. Reconstructing the id misses
    // the default-account turn; dropping account qualification hits other scopes.
    it.each([undefined, 'qualified-account'])(
      'qualifies the target by destination account, agent and thread even when an alias matches (account=%s)',
      async (providerAccountId) => {
        const name = `qualified-stop-${providerAccountId ?? 'default'}`;
        const p = await prepare(name, 'stop', providerAccountId);
        const turn = await start(p, `turn-${name}`);
        for (const different of [
          { providerAccountId: 'another-account' },
          { agentId: 'agent:another' },
          { threadId: 'another-thread' },
          { conversationId: 'tg:another' },
        ]) {
          expect(
            await inbox.recordStop({
              ...p,
              scope: { ...p.scope, ...different },
            }),
          ).toMatchObject({
            outcome: 'recorded',
            receipt: { targetTurnId: null, commandId: null },
          });
        }
        expect(await commands(turn)).toEqual([]);
        expect(await inbox.recordStop(p)).toMatchObject({
          receipt: { targetTurnId: turn },
        });
      },
    );

    it('refuses a deleted control and rejects mismatched source scope without a cutoff or command', async () => {
      const p = await prepare('refused-stop');
      const turn = await start(p, 'turn-refused');
      await expect(
        inbox.recordStop({
          ...p,
          scope: { ...p.scope, connectionId: 'another' },
        }),
      ).rejects.toThrow('scope');
      await inbox.markHeldDeleted({ ...p.origin, rawMessageIds: ['stop'] });
      expect(await inbox.recordStop(p)).toMatchObject({
        outcome: 'recorded',
        receipt: { outcome: 'refused', targetTurnId: null, commandId: null },
      });
      expect(await cutoff(p)).toBeUndefined();
      expect(await commands(turn)).toEqual([]);
    });

    it('keeps a monotonic cutoff after receipt expiry and consumes only qualified waiting predecessors', async () => {
      const name = 'waiting-stop';
      const earlier = await save(name, 'earlier');
      const held = await save(name, 'held');
      const afterExpiry = await save(name, 'held-after-expiry');
      const olderStop = await prepare(name, 'older-stop');
      const p = await prepare(name);
      const later = await save(name, 'later');
      const admitted = await admit(p, earlier);
      const other = await admit(p, await save('another-source', 'unrelated'));
      if (!other || other.outcome === 'overloaded')
        throw new Error('Missing unrelated admission');
      // Pause before waiting cancellation. A competing take must obey the
      // admission lock even though its candidate rows are not locked yet.
      const gate = await runtime.service.pool.connect();
      await gate.query('SELECT pg_advisory_lock(491207)');
      await runtime.service.pool
        .query(`CREATE FUNCTION pause_stop_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(491207); RETURN NEW; END $$`);
      await runtime.service.pool
        .query(`CREATE TRIGGER pause_stop_receipt BEFORE INSERT ON router_state
        FOR EACH ROW EXECUTE FUNCTION pause_stop_receipt()`);
      const stopped = inbox.recordStop(p);
      const operations: Promise<unknown>[] = [stopped];
      try {
        await expect
          .poll(
            async () =>
              (
                await runtime.service.pool.query(
                  "SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=491207 AND NOT granted",
                )
              ).rowCount,
            { timeout: 5000 },
          )
          .toBe(1);
        const taken = runtime.repositories.liveTurns.takeInput({
          scope: p.scope,
          consumedBy: 'next-turn',
          limit: 10,
        });
        const late = admit(p, held);
        operations.push(taken, late);
        await expect
          .poll(
            async () =>
              (
                await runtime.service.pool.query(
                  "SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted",
                )
              ).rows[0].n,
            { timeout: 5000 },
          )
          .toBeGreaterThanOrEqual(2);
        await gate.query('SELECT pg_advisory_unlock(491207)');
        expect(await stopped).toMatchObject({ outcome: 'recorded' });
        expect(await taken).toMatchObject([{ id: other.item.id }]);
        const history = await late;
        if (!history || history.outcome === 'overloaded')
          throw new Error('Missing history');
        expect(history.item).toMatchObject({
          state: 'canceled',
          consumedBy: 'inbound_stop',
        });
      } finally {
        await gate.query('SELECT pg_advisory_unlock_all()');
        await Promise.allSettled(operations);
        gate.release();
        await runtime.service.pool.query(
          'DROP TRIGGER pause_stop_receipt ON router_state',
        );
        await runtime.service.pool.query('DROP FUNCTION pause_stop_receipt()');
      }
      if (!admitted || admitted.outcome === 'overloaded')
        throw new Error('Missing admission');
      expect(
        (
          await runtime.service.pool.query(
            'SELECT state, consumed_by FROM live_admission_work_items WHERE id=$1',
            [admitted.item.id],
          )
        ).rows,
      ).toEqual([{ state: 'canceled', consumed_by: 'inbound_stop' }]);
      await inbox.settle(p.origin);
      await inbox.recordStop(olderStop);
      await inbox.settle(olderStop.origin);
      expect(await cutoff(p)).toBe(String(p.origin.seq));
      await inbox.sweepCompleted({
        appId: 'default',
        settledBefore: new Date(Date.now() + 1000).toISOString(),
        limit: 100,
      });
      expect(await inbox.get(p.origin.eventId, 'default')).toBeNull();
      expect(await cutoff(p)).toBe(String(p.origin.seq));
      const expiredHistory = await admit(p, afterExpiry);
      expect(expiredHistory).toMatchObject({
        item: { state: 'canceled', consumedBy: 'inbound_stop' },
      });
      await admit(p, later);
      expect(
        await runtime.repositories.liveTurns.takeInput({
          scope: p.scope,
          consumedBy: 'next-turn',
          limit: 10,
        }),
      ).toMatchObject([{ inboundOrigin: { seq: later.event.seq } }]);
    });
  },
);
