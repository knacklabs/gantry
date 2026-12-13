import '@core/channels/register-builtins.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeInboundStopCutoffKey } from '@core/adapters/storage/postgres/repositories/canonical-router-state-repository.postgres.js';
import { PostgresInboundEventRepository } from '@core/adapters/storage/postgres/repositories/inbound-event-repository.postgres.js';
import { PostgresRuntimeRepositoryBundle } from '@core/adapters/storage/postgres/schema/canonical-ops-repo.postgres.js';
import { appsPostgres } from '@core/adapters/storage/postgres/schema/apps.js';
import { messageIdFor } from '@core/adapters/storage/postgres/repositories/canonical-message-repository.postgres.js';
import {
  type InboundDestination,
  type InboundEventInput,
  type InboundOrigin,
} from '@core/domain/ports/inbound-events.js';
import type { NewMessage } from '@core/domain/types.js';
import { DEFAULT_AGENT_ID } from '@core/adapters/storage/postgres/seeds.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import type {
  ProviderAccountId,
  ProviderId,
} from '@core/domain/provider/provider.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Authoring audit: these cases own the fused canonical/admission/receipt boundary.
// Closest: inbound-events and live-admission-work-items Postgres suites test each
// side independently, so neither catches a partial handoff or a stale part rewrite.
// Missing fences, transaction rollback or scope qualification cause these failures.
// All effects use the real runtime repository and Postgres; no production test seam.
// reason: Postgres integration tests require the CI-provided database.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'saved inbound route handoff',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let inbox: PostgresInboundEventRepository;
    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'handoff',
      });
      inbox = new PostgresInboundEventRepository(runtime.service.db);
      // Fan-out uses distinct configured identities, as real bound accounts do.
      // The implicit conversation seed deliberately cannot create two accounts
      // with the same active provider identity.
      for (const id of ['handoff-a', 'handoff-b']) {
        const now = new Date().toISOString();
        await runtime.repositories.providerAccounts.saveProviderAccount({
          id: id as ProviderAccountId,
          appId: 'default' as AppId,
          agentId: DEFAULT_AGENT_ID as AgentId,
          providerId: 'slack' as ProviderId,
          externalIdentityRef: { kind: 'provider_account', value: id },
          label: id,
          status: 'active',
          config: {},
          runtimeSecretRefs: {},
          createdAt: now,
          updatedAt: now,
        });
      }
      await runtime.service.db
        .insert(appsPostgres)
        .values({ id: 'other-app', slug: 'other-app', name: 'Other app' });
    });
    afterAll(async () => {
      await runtime?.cleanup();
    });

    function destination(
      message: NewMessage,
      providerAccountId = 'handoff-a',
      agentId = 'agent:reader',
    ): InboundDestination {
      return {
        providerAccountId,
        agentId,
        conversationId: message.chat_jid,
        threadId: message.thread_id ?? null,
      };
    }
    async function prepare(
      name: string,
      options: {
        raw?: Partial<InboundEventInput>;
        message?: Partial<NewMessage>;
        destinations?: (message: NewMessage) => InboundDestination[];
      } = {},
    ) {
      const raw: InboundEventInput = {
        appId: 'default',
        providerId: 'slack',
        connectionId: name,
        kind: 'message',
        eventKey: name,
        rawChannelId: 'C1',
        rawThreadId: 'raw-thread',
        rawMessageId: name,
        payload: { text: 'saved text' },
        control: null,
        ...options.raw,
      };
      const message: NewMessage = {
        id: name,
        chat_jid: `slack:${name}`,
        thread_id: 'thread',
        provider: raw.providerId,
        sender: 'sender',
        sender_name: 'Reader',
        content: 'saved text',
        timestamp: new Date().toISOString(),
        ...options.message,
      };
      const saved = await inbox.save(raw);
      expect(saved.outcome).toBe('saved');
      const [event] = await inbox.claimHeads({ scope: raw, limit: 1 });
      const origin: InboundOrigin = {
        appId: event.appId,
        providerId: event.providerId,
        connectionId: event.connectionId,
        rawChannelId: event.rawChannelId,
        rawThreadId: event.rawThreadId,
        eventId: event.id,
        seq: event.seq,
        claimToken: event.claimToken,
        deadlineAt: event.deadlineAt,
      };
      const destinations = options.destinations?.(message) ?? [
        destination(message),
      ];
      expect(
        await inbox.cacheUnpacked({
          ...origin,
          unpacked: {
            outcome: 'message',
            value: { chatJid: message.chat_jid, message, destinations },
          },
        }),
      ).toEqual({ outcome: 'applied' });
      return { raw, message, origin, destinations };
    }
    type Prepared = Awaited<ReturnType<typeof prepare>>;
    function handoff(
      prepared: Prepared,
      target = prepared.destinations[0],
      message = prepared.message,
      origin = prepared.origin,
    ) {
      return runtime.ops.storeMessageWithLiveAdmission(
        { ...message, providerAccountId: target.providerAccountId },
        {
          appId: origin.appId,
          agentId: target.agentId,
          providerAccountId: target.providerAccountId,
          sessionCommand: true,
          inboundOrigin: origin,
        },
      );
    }
    async function read(prepared: Prepared, target = prepared.destinations[0]) {
      return runtime.ops.getMessagesByIds(
        { appId: prepared.origin.appId, ...target },
        [
          messageIdFor(
            prepared.message.chat_jid,
            prepared.message.id,
            target.providerAccountId,
          ),
        ],
      );
    }

    it('commits each route atomically and preserves consumed input on restart and replay', async () => {
      const prepared = await prepare('atomic', {
        destinations: (message) => [
          destination(message),
          destination(message, 'handoff-b'),
        ],
      });
      // A real receipt-storage failure must roll back the preceding message and admission.
      await runtime.service.pool
        .query(`CREATE FUNCTION reject_handoff_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'receipt write failed'; END $$`);
      await runtime.service.pool
        .query(`CREATE TRIGGER reject_handoff_receipt BEFORE UPDATE OF route_receipts_json ON inbound_events
      FOR EACH ROW EXECUTE FUNCTION reject_handoff_receipt()`);
      try {
        await expect(handoff(prepared)).rejects.toThrow();
        expect(await read(prepared)).toEqual([]);
        expect(
          (
            await runtime.service.pool.query(
              'SELECT id FROM messages WHERE id=$1',
              [
                messageIdFor(
                  prepared.message.chat_jid,
                  prepared.message.id,
                  prepared.destinations[0].providerAccountId,
                ),
              ],
            )
          ).rows,
        ).toEqual([]);
        expect(
          (
            await runtime.service.pool.query(
              'SELECT id FROM live_admission_work_items WHERE inbound_event_id=$1',
              [prepared.origin.eventId],
            )
          ).rows,
        ).toEqual([]);
        expect(
          (await inbox.get(prepared.origin.eventId, 'default'))?.routeReceipts,
        ).toEqual([]);
      } finally {
        await runtime.service.pool.query(
          'DROP TRIGGER reject_handoff_receipt ON inbound_events',
        );
        await runtime.service.pool.query(
          'DROP FUNCTION reject_handoff_receipt()',
        );
      }
      const first = await handoff(prepared);
      expect(first?.outcome).toBe('enqueued');
      if (!first || first.outcome === 'overloaded')
        throw new Error('Expected admitted input');
      expect(first.item.inboundOrigin).toEqual({
        appId: prepared.origin.appId,
        eventId: prepared.origin.eventId,
        seq: prepared.origin.seq,
        providerId: prepared.origin.providerId,
        connectionId: prepared.origin.connectionId,
        rawChannelId: prepared.origin.rawChannelId,
        rawThreadId: prepared.origin.rawThreadId,
      });
      const scope = { appId: 'default', ...prepared.destinations[0] };
      expect(
        await runtime.repositories.liveTurns.takeInput({
          scope,
          consumedBy: 'turn:original',
          limit: 10,
        }),
      ).toMatchObject([{ id: first.item.id }]);
      expect(await inbox.settle(prepared.origin)).toEqual({
        outcome: 'incomplete_routes',
      });
      expect(await inbox.release(prepared.origin)).toEqual({
        outcome: 'applied',
      });
      inbox = new PostgresInboundEventRepository(runtime.service.db);
      const [reclaimed] = await inbox.claimHeads({
        scope: prepared.raw,
        limit: 1,
      });
      prepared.origin = {
        ...prepared.origin,
        claimToken: reclaimed.claimToken,
        deadlineAt: reclaimed.deadlineAt,
      };
      expect(
        await handoff(prepared, undefined, {
          ...prepared.message,
          content: 'changed replay',
        }),
      ).toBeUndefined();
      expect(await read(prepared)).toMatchObject([{ content: 'saved text' }]);
      expect(
        await runtime.repositories.liveTurns.takeInput({
          scope,
          consumedBy: 'turn:successor',
          limit: 10,
        }),
      ).toEqual([]);
      expect(
        (
          await runtime.service.pool.query(
            'SELECT consumed_by FROM live_admission_work_items WHERE id=$1',
            [first.item.id],
          )
        ).rows,
      ).toEqual([{ consumed_by: 'turn:original' }]);
      expect((await handoff(prepared, prepared.destinations[1]))?.outcome).toBe(
        'enqueued',
      );
      expect(await read(prepared, prepared.destinations[1])).toMatchObject([
        { content: 'saved text' },
      ]);
      expect(await inbox.settle(prepared.origin)).toEqual({
        outcome: 'applied',
      });
      expect(
        (await inbox.get(prepared.origin.eventId, 'default'))?.routeReceipts,
      ).toEqual(
        prepared.destinations.map((target) => ({
          ...target,
          outcome: 'admitted',
          targetTurnId: null,
          commandId: null,
        })),
      );
    });

    it('guards admission replay before replacing canonical parts for a second event identity', async () => {
      const original = await prepare('paired-message');
      const admitted = await handoff(original);
      expect(admitted?.outcome).toBe('enqueued');
      if (!admitted || admitted.outcome === 'overloaded')
        throw new Error('Expected original admission');
      expect(
        await runtime.repositories.liveTurns.takeInput({
          scope: { appId: 'default', ...original.destinations[0] },
          consumedBy: 'turn:paired',
          limit: 10,
        }),
      ).toMatchObject([{ messageId: admitted.item.messageId }]);
      const paired = await prepare('paired-mention', {
        message: {
          ...original.message,
          id: 'paired-mention',
          external_message_id: original.message.id,
          content: 'paired replay',
        },
      });
      const replay = await handoff(paired);
      expect(replay?.outcome).toBe('replayed');
      if (!replay || replay.outcome === 'overloaded')
        throw new Error('Expected original admission replay');
      expect(replay.item.consumedBy).toBe('turn:paired');
      expect(replay.item.receiveOrder).toBe(admitted.item.receiveOrder);
      expect(await read(original)).toMatchObject([{ content: 'saved text' }]);
      expect(
        (await inbox.get(paired.origin.eventId, 'default'))?.routeReceipts,
      ).toMatchObject([{ outcome: 'admitted' }]);
    });

    it.each(['lost claim', 'full backlog'] as const)(
      'keeps history only for a valid claim at capacity (%s)',
      async (failure) => {
        const prepared = await prepare(`rollback-${failure}`);
        let ops = runtime.ops;
        if (failure === 'full backlog') {
          ops = new PostgresRuntimeRepositoryBundle(
            runtime.service.pool,
            runtime.service.db,
            {
              runtimeEvents: runtime.storageRuntime.runtimeEvents,
              maxLiveAdmissionBacklog: 0,
            },
          );
        } else {
          // Expiry while saving is a different risk from an already stale caller.
          await runtime.service.pool
            .query(`CREATE FUNCTION expire_handoff_claim() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN UPDATE inbound_events SET claim_expires_at=clock_timestamp()-interval '1 second'
            WHERE id=NEW.inbound_event_id; RETURN NEW; END $$`);
          await runtime.service.pool
            .query(`CREATE TRIGGER expire_handoff_claim BEFORE INSERT ON live_admission_work_items
          FOR EACH ROW EXECUTE FUNCTION expire_handoff_claim()`);
        }
        try {
          const result = await ops.storeMessageWithLiveAdmission(
            prepared.message,
            {
              appId: 'default',
              agentId: prepared.destinations[0].agentId,
              providerAccountId: prepared.destinations[0].providerAccountId,
              inboundOrigin: prepared.origin,
            },
          );
          // Capacity now commits history and a terminal receipt. Losing the claim still rolls back both.
          const full = failure === 'full backlog';
          if (full) expect(result).toEqual({ outcome: 'overloaded' });
          else expect(result).toBeUndefined();
          expect(
            (
              await runtime.service.pool.query(
                'SELECT id FROM messages WHERE id=$1',
                [
                  messageIdFor(
                    prepared.message.chat_jid,
                    prepared.message.id,
                    prepared.destinations[0].providerAccountId,
                  ),
                ],
              )
            ).rows,
          ).toHaveLength(full ? 1 : 0);
          expect(
            (
              await runtime.service.pool.query(
                'SELECT id FROM live_admission_work_items WHERE inbound_event_id=$1',
                [prepared.origin.eventId],
              )
            ).rows,
          ).toEqual([]);
          expect(
            (await inbox.get(prepared.origin.eventId, 'default'))
              ?.routeReceipts,
          ).toEqual(
            full
              ? [
                  expect.objectContaining({
                    ...prepared.destinations[0],
                    outcome: 'dropped',
                  }),
                ]
              : [],
          );
        } finally {
          if (failure === 'lost claim') {
            await runtime.service.pool.query(
              'DROP TRIGGER expire_handoff_claim ON live_admission_work_items',
            );
            await runtime.service.pool.query(
              'DROP FUNCTION expire_handoff_claim()',
            );
          }
        }
      },
    );

    it('drops a paused stale decode after a committed held delete while preserving a committed account route', async () => {
      const prepared = await prepare('deleted', {
        destinations: (message) => [
          destination(message),
          destination(message, 'handoff-b'),
        ],
      });
      expect((await handoff(prepared))?.outcome).toBe('enqueued');
      let release!: () => void;
      const decoded = new Promise<void>((resolve) => {
        release = resolve;
      });
      const lateHandoff = decoded.then(() =>
        handoff(prepared, prepared.destinations[1]),
      );
      expect(
        await inbox.markHeldDeleted({
          ...prepared.raw,
          rawMessageIds: [prepared.message.id],
        }),
      ).toBe(1);
      inbox = new PostgresInboundEventRepository(runtime.service.db);
      release();
      expect(await lateHandoff).toBeUndefined();
      expect(await read(prepared, prepared.destinations[1])).toEqual([]);
      expect(await read(prepared)).toMatchObject([{ content: 'saved text' }]);
      expect(
        (await inbox.get(prepared.origin.eventId, 'default'))?.routeReceipts,
      ).toMatchObject([{ outcome: 'admitted' }, { outcome: 'dropped' }]);
      expect(await inbox.settle(prepared.origin)).toEqual({
        outcome: 'applied',
      });
    });

    it.each(['token', 'deadline'] as const)(
      'fences a stale %s before any handoff write',
      async (kind) => {
        const prepared = await prepare(`fenced-${kind}`);
        if (kind === 'token') {
          await inbox.release(prepared.origin);
          await inbox.claimHeads({ scope: prepared.raw, limit: 1 });
        } else {
          await runtime.service.pool.query(
            "UPDATE inbound_events SET deadline_at=clock_timestamp()-interval '1 second' WHERE id=$1",
            [prepared.origin.eventId],
          );
        }
        expect(await handoff(prepared)).toBeUndefined();
        expect(await read(prepared)).toEqual([]);
        expect(
          (await inbox.get(prepared.origin.eventId, 'default'))?.routeReceipts,
        ).toEqual([]);
      },
    );

    it('keeps cutoff predecessors as history after receipt expiry and qualifies every destination and raw scope', async () => {
      const prepared = await prepare('cutoff', {
        destinations: (message) => [
          destination(message),
          destination(message, 'handoff-b'),
          destination(message, 'handoff-a', 'agent:other'),
        ],
      });
      // T20 owns stop writes. This fixture commits its router-state output under
      // the same lock as intake; T6 proves only the durable cutoff read contract.
      const cutoff = prepared.origin.seq + 1;
      const key = makeInboundStopCutoffKey({
        ...prepared.origin,
        ...prepared.destinations[0],
      });
      const client = await runtime.service.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          'live_admission_active_backlog:default',
        ]);
        await client.query(
          'INSERT INTO router_state (key,value) VALUES ($1,$2)',
          [key, String(cutoff)],
        );
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      // Expire a completed stop receipt; the independent cutoff must still apply.
      const stopRaw = {
        ...prepared.raw,
        eventKey: 'stop',
        rawMessageId: 'stop',
        control: {
          actorId: 'sender',
          text: '/stop',
          entities: null,
          routeSelector: null,
        },
      };
      await inbox.save(stopRaw);
      const [stop] = await inbox.claimControls({ scope: stopRaw, limit: 1 });
      const stopGuard = {
        appId: stop.appId,
        eventId: stop.id,
        claimToken: stop.claimToken,
        deadlineAt: stop.deadlineAt,
      };
      expect(
        await inbox.recordRouteReceipt({
          ...stopGuard,
          receipt: {
            ...prepared.destinations[0],
            outcome: 'control',
            targetTurnId: null,
            commandId: null,
          },
        }),
      ).toMatchObject({ outcome: 'recorded' });
      expect(await inbox.settle(stopGuard)).toEqual({ outcome: 'applied' });
      await runtime.service.pool.query(
        "UPDATE inbound_events SET settled_at=clock_timestamp()-interval '31 days' WHERE id=$1",
        [stop.id],
      );
      expect(
        await inbox.sweepCompleted({
          appId: 'default',
          settledBefore: new Date(Date.now() - 30 * 86400000).toISOString(),
          limit: 100,
        }),
      ).toBe(1);
      expect(await inbox.get(stop.id, 'default')).toBeNull();
      const stopped = await handoff(prepared);
      expect(stopped?.outcome).toBe('enqueued');
      if (!stopped || stopped.outcome === 'overloaded')
        throw new Error('Expected stopped history');
      expect(stopped.item).toMatchObject({
        state: 'canceled',
        consumedBy: 'inbound_stop',
        inboundOrigin: { seq: prepared.origin.seq },
      });
      expect(stopped.item.consumedAt).not.toBeNull();
      expect(await read(prepared)).toMatchObject([{ content: 'saved text' }]);
      expect(
        await runtime.repositories.liveTurns.takeInput({
          scope: { appId: 'default', ...prepared.destinations[0] },
          consumedBy: 'turn:later',
          limit: 10,
        }),
      ).toEqual([]);
      for (const target of prepared.destinations.slice(1)) {
        const other = await handoff(prepared, target);
        expect(other?.outcome).toBe('enqueued');
        if (!other || other.outcome === 'overloaded')
          throw new Error('Expected other destination');
        expect(other.item.consumedAt).toBeNull();
      }
      expect(await inbox.settle(prepared.origin)).toEqual({
        outcome: 'applied',
      });
      // Distinct raw address, connection, conversation and destination thread all survive.
      for (const [index, overrides] of [
        { raw: { rawThreadId: 'sibling' } },
        { raw: { rawChannelId: 'C2' } },
        { raw: { connectionId: 'other-connection' } },
        { message: { chat_jid: 'slack:other-conversation' } },
        { message: { thread_id: 'other-thread' } },
        { raw: { providerId: 'discord' } },
        { raw: { appId: 'other-app' } },
      ].entries()) {
        const sibling = await prepare(`cutoff-sibling-${index}`, {
          message: {
            chat_jid: prepared.message.chat_jid,
            ...overrides.message,
          },
          raw: { connectionId: prepared.raw.connectionId, ...overrides.raw },
        });
        // Give each different scope a cutoff above its seq so the case detects
        // accidental omission of any one key field rather than seq ordering.
        const foreignKey = key;
        await runtime.service.pool.query(
          'UPDATE router_state SET value=$2 WHERE key=$1',
          [foreignKey, String(sibling.origin.seq + 1)],
        );
        const result = await handoff(sibling);
        expect(result?.outcome).toBe('enqueued');
        if (!result || result.outcome === 'overloaded')
          throw new Error('Expected live sibling');
        expect(result.item.consumedAt).toBeNull();
        expect(result.item.state).toBe('queued');
        await inbox.settle(sibling.origin);
      }
      const later = await prepare('after-stop', {
        raw: { connectionId: prepared.raw.connectionId },
        message: { chat_jid: prepared.message.chat_jid },
      });
      await runtime.service.pool.query(
        'UPDATE router_state SET value=$2 WHERE key=$1',
        [key, String(later.origin.seq)],
      );
      const laterResult = await handoff(later);
      expect(laterResult?.outcome).toBe('enqueued');
      if (!laterResult || laterResult.outcome === 'overloaded')
        throw new Error('Expected later input');
      expect(laterResult.item.consumedAt).toBeNull();
    });
  },
);
