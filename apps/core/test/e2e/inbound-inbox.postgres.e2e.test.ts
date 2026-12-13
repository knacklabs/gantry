import '@core/channels/register-builtins.js';
import { PostgresRuntimeRepositoryBundle } from '@core/adapters/storage/postgres/schema/canonical-ops-repo.postgres.js';
import { PostgresOutboundDeliveryRepository } from '@core/adapters/storage/postgres/repositories/outbound-delivery-repository.postgres.js';
import { OutboundDeliveryService } from '@core/application/outbound-delivery/outbound-delivery-service.js';
import { runBoundedOutboundDeliveryRecovery } from '@core/jobs/outbound-delivery-recovery.js';
import { sha256Hex } from '@core/shared/stable-hash.js';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { PostgresInboundEventRepository } from '@core/adapters/storage/postgres/repositories/inbound-event-repository.postgres.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { DEFAULT_AGENT_ID } from '@core/adapters/storage/postgres/seeds.js';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import { createChannelInboundUnpackWiring } from '@core/app/bootstrap/inbound-unpack-wiring.js';
import type { ChannelOpts } from '@core/channels/channel-provider.js';
import { getTriggerPattern } from '@core/config/index.js';
import type { AppId } from '@core/domain/app/app.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type {
  ProviderAccountId,
  ProviderId,
} from '@core/domain/provider/provider.js';
import { logger } from '@core/infrastructure/logging/logger.js';
import { createInboundPersistence } from '@core/runtime/inbound-persistence.js';
import {
  processLiveAdmissionWorkItem,
  type MessageLoopDeps,
} from '@core/runtime/message-loop.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';
import { createFakeChannelRuntime } from '../harness/fake-channel.js';
import {
  createFakeInboundProvider,
  createInboundWireFixture,
} from '../harness/fake-inbound-provider.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

const providers = ['slack', 'telegram', 'discord', 'teams'] as const;
const boundaries = [
  'before decode',
  'after cached decode',
  'after first route',
  'after intake',
  'after first output',
] as const;
const wait = (check: () => unknown) => vi.waitFor(check, { timeout: 10000 });
function barrier() {
  let entered = false;
  const released = Promise.withResolvers<void>();
  return {
    entered: () => wait(() => expect(entered).toBe(true)),
    release: () => released.resolve(),
    async pause() {
      entered = true;
      await released.promise;
    },
  };
}

// Audit: new lifecycle owners; closest inbound-handoff integration tests stop at
// the admission transaction, and provider-account-channel-connect uses fake storage.
// Regressions: replay consumed input, decode duplicates, or let text pass a photo.
// Production codecs, FIFO, workers, admission, consumption and output remain real.
async function fixture(
  provider: (typeof providers)[number],
  download?: Parameters<typeof createInboundWireFixture>[2],
  options: { requiresTrigger?: boolean; maxLiveAdmissionBacklog?: number } = {},
) {
  const db = await createPostgresIntegrationRuntime({
    schemaPrefix: 'inbox_owner',
  });
  _setRuntimeStorageForTest(db.storageRuntime);
  const accounts = ['first', 'second'];
  const scope = {
    appId: 'default',
    providerId: provider,
    connectionId: 'shared',
  };
  const channel = createFakeChannelRuntime(() => true);
  const inputs: Array<{ account: string | undefined; prompt: string }> = [];
  const newApp = () => {
    const instance = createRuntimeApp({
      opsRepository: db.ops,
      ensureCredentialBinding: async () => ({ created: false }),
      runAgent: async (group, input, _process, onOutput) => {
        inputs.push({ account: group.providerAccountId, prompt: input.prompt });
        const output = {
          status: 'success' as const,
          result: `answer-${group.providerAccountId}-${inputs.length}`,
        };
        await onOutput?.(output);
        return output;
      },
    });
    instance.setChannelRuntime({
      ...channel.runtime,
      sendStreamingChunk: async (...args) =>
        (await channel.runtime.sendStreamingChunk(...args)) ?? false,
    });
    return instance;
  };
  let app = newApp();
  const opts: ChannelOpts = {
    appId: 'default',
    providerAccountId: 'first',
    inboundProviderAccountIds: accounts,
    conversationRoutes: () => app.getConversationRoutes(),
    onMessage: async () => {
      throw new Error('Inbox bypassed');
    },
    onChatMetadata: (...args) => db.ops.storeChatMetadata(...args),
  };
  const wire = await createInboundWireFixture(provider, opts, download);
  const unpack = vi.spyOn(wire.codec, 'unpack');
  const now = new Date().toISOString();
  for (const id of accounts) {
    await db.repositories.providerAccounts.saveProviderAccount({
      id: id as ProviderAccountId,
      appId: 'default' as AppId,
      agentId: DEFAULT_AGENT_ID as AgentId,
      providerId: provider as ProviderId,
      externalIdentityRef: { kind: 'provider_account', value: id },
      label: id,
      status: 'active',
      config: {},
      runtimeSecretRefs: {},
      createdAt: now,
      updatedAt: now,
    });
    await app.registerGroup(
      makeAgentThreadQueueKey(wire.jid, DEFAULT_AGENT_ID, null, id),
      {
        name: 'Main',
        folder: 'main_agent',
        agentId: DEFAULT_AGENT_ID,
        providerAccountId: id,
        trigger: '@Main',
        added_at: now,
        requiresTrigger: options.requiresTrigger ?? false,
      },
    );
  }
  const inboxes = [0, 1].map(
    () => new PostgresInboundEventRepository(db.service.db),
  );
  const workers: ReturnType<typeof createChannelInboundUnpackWiring>[] = [];
  function worker(index: number) {
    const ops =
      options.maxLiveAdmissionBacklog === undefined
        ? db.ops
        : new PostgresRuntimeRepositoryBundle(db.service.pool, db.service.db, {
            runtimeEvents: db.storageRuntime.runtimeEvents,
            maxLiveAdmissionBacklog: options.maxLiveAdmissionBacklog,
          });
    const persistence = createInboundPersistence({
      appId: 'default' as AppId,
      getConversationRoutes: () => app.getConversationRoutes(),
      getTriggerPattern,
      logger,
      repository: () => ops,
    });
    const unexpected = async (): Promise<never> => {
      throw new Error('Unexpected control');
    };
    const wiring = createChannelInboundUnpackWiring(
      {
        repository: () => inboxes[index],
        worker: () => ({
          controlRepository: db.createInboundControlRepository(),
          handoff: unexpected,
          control: unexpected,
          reclaim: async () => {},
          warn: (text) => logger.warn(text),
        }),
      },
      persistence,
    );
    workers.push(wiring);
    return wiring.bind(scope, accounts);
  }
  let connections = [worker(0), worker(1)];
  const transport = createFakeInboundProvider(wire.codec, provider);
  await transport.provider.create({
    ...opts,
    inboundConnectionId: scope.connectionId,
    saveInboundEvent: (event, policy) => connections[0].save(event, policy),
  });
  const receive = async (payload: unknown) => {
    await transport.connections[0].receive(payload);
    // Host recovery wakes both owners, including one without a transport callback.
    await Promise.all(connections.map((connection) => connection.recover()));
  };
  async function rows() {
    return (
      await db.service.pool.query(
        'SELECT id, state, seq, route_receipts_json FROM inbound_events ORDER BY seq',
      )
    ).rows;
  }
  async function completed(count = 1) {
    await wait(async () => {
      const events = await rows();
      expect(events).toHaveLength(count);
      expect(events.map((e) => e.state)).toEqual(
        Array(count).fill('completed'),
      );
    });
  }
  async function drain(limit = 100) {
    await db.service.pool.query(
      "UPDATE live_admission_work_items SET defer_until = clock_timestamp() - interval '1 second' WHERE state='deferred' AND deferred_reason='quiet_window'",
    );
    const deps: MessageLoopDeps = {
      getConversationRoutes: app.getConversationRoutes,
      getTriggerPattern,
      hasChannel: channel.runtime.hasChannel,
      setTyping: channel.runtime.setTyping,
      sendProgressUpdate: channel.runtime.sendProgressUpdate,
      queue: app.queue,
      opsRepository: db.ops,
    };
    // Limit the pre-crash drain to one route; leave its sibling unfinished.
    const items = await db.repositories.liveTurns.claimLiveAdmissionWorkItems({
      appId: 'default',
      workerInstanceId: 'owner',
      claimToken: randomUUID(),
      claimExpiresAt: new Date(Date.now() + 60000).toISOString(),
      limit,
    });
    for (const item of items) {
      expect(await processLiveAdmissionWorkItem(deps, item)).toBe('completed');
      await app.processGroupMessages(item.queueJid, {
        admissionAppId: 'default',
      });
    }
  }
  async function consumed() {
    return (
      await db.service.pool.query(
        'SELECT id, consumed_by FROM live_admission_work_items WHERE consumed_by IS NOT NULL ORDER BY id',
      )
    ).rows;
  }
  return {
    db,
    wire,
    inboxes,
    inputs,
    channel,
    unpack,
    receive,
    rows,
    completed,
    drain,
    consumed,
    start(count = 2) {
      connections.slice(0, count).forEach((c) => c.start(wire.codec));
    },
    async stop() {
      await Promise.all(connections.map((c) => c.shutdown()));
    },
    async restart() {
      await this.stop();
      await app.queue.shutdown(0);
      app = newApp();
      await app.loadState();
      connections = [worker(0), worker(1)];
      this.start();
    },
    async close() {
      await Promise.all(workers.map((w) => w.shutdown()));
      await app.queue.shutdown(0);
      vi.restoreAllMocks();
      await db.cleanup();
    },
  };
}

// reason: These nightly runtime cases require a disposable Postgres database.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'saved incoming messages',
  () => {
    it.each(['<@bot>', '<@!bot>'])(
      'a real Discord mention %s starts a turn in a mention-required group',
      async (mention) => {
        const h = await fixture('discord', undefined, {
          requiresTrigger: true,
        });
        try {
          h.start();
          await h.receive(h.wire.payload(1, '7', 'Hello <@other>'));
          await h.completed();
          await h.drain();
          expect(h.inputs).toEqual([]);
          await h.receive(h.wire.payload(2, '8', 'Please help ' + mention));
          await h.completed(2);
          await h.drain();
          expect(h.inputs.map((input) => input.account).sort()).toEqual([
            'first',
            'second',
          ]);
          for (const input of h.inputs)
            expect(input.prompt).toContain('Please help');
        } finally {
          await h.close();
        }
      },
    );

    it.each(providers)(
      'an overloaded backlog on %s sends one busy notice per conversation in five minutes across workers',
      async (provider) => {
        const h = await fixture(provider, undefined, {
          maxLiveAdmissionBacklog: 0,
        });
        const { pool, db } = h.db.service;
        const service = new OutboundDeliveryService({
          repository: new PostgresOutboundDeliveryRepository(db),
          profiles: { resolve: () => undefined },
          now: () => new Date().toISOString(),
          createId: randomUUID,
          hashSha256Hex: sha256Hex,
        });
        const sent: string[] = [];
        const deliver = () =>
          Promise.all(
            ['one', 'two'].map((claimerId) =>
              runBoundedOutboundDeliveryRecovery({
                service,
                claimerId,
                appId: 'default' as AppId,
                dispatch: async ({ delivery, item }) => {
                  const target = await service.resolveDestination(delivery);
                  sent.push(
                    [
                      target?.providerAccountId,
                      target?.conversationJid,
                      target?.threadId,
                      item.canonicalText,
                    ].join('|'),
                  );
                  return { status: 'sent', providerMessageId: randomUUID() };
                },
              }),
            ),
          );
        const expected = ['first', 'second'].map((account) =>
          [
            account,
            h.wire.jid,
            '7',
            'The agent is busy. Please resend in a moment.',
          ].join('|'),
        );
        try {
          h.start();
          await h.receive(h.wire.payload(1));
          await h.completed();
          await h.restart();
          await deliver();
          expect(sent.sort()).toEqual(expected);
          await pool.query(
            "UPDATE outbound_deliveries SET settled_at = clock_timestamp() - interval '4 minutes', created_at = clock_timestamp() - interval '6 minutes'",
          );
          await Promise.all([
            h.receive(h.wire.payload(2, '8')),
            h.receive(h.wire.payload(3, '9')),
          ]);
          await h.completed(3);
          await deliver();
          expect(sent.sort()).toEqual(expected);
          await pool.query(
            "UPDATE outbound_deliveries SET settled_at = clock_timestamp() - interval '5 minutes'",
          );
          await Promise.all([
            h.receive(h.wire.payload(4)),
            h.receive(h.wire.payload(5)),
          ]);
          await h.completed(5);
          await deliver();
          expect(sent.sort()).toEqual([...expected, ...expected].sort());
          expect(
            (
              await pool.query(
                "SELECT id FROM messages WHERE direction='inbound'",
              )
            ).rows,
          ).toHaveLength(10);
          expect(
            (await pool.query('SELECT id FROM live_admission_work_items')).rows,
          ).toEqual([]);
        } finally {
          await h.close();
        }
      },
    );

    it.each(
      providers.flatMap((provider) =>
        boundaries.map((boundary) => ({ provider, boundary })),
      ),
    )(
      'recovers each saved route once through every handoff boundary ($provider, $boundary)',
      async ({ provider, boundary }) => {
        const h = await fixture(provider);
        const gate = barrier();
        const releaseGate = barrier();
        const release = h.inboxes[0].release.bind(h.inboxes[0]);
        // A lost process cannot release its lease. Hold that write until recovery
        // has fenced the old token, then let the real repository reject it.
        const delayedRelease = vi
          .spyOn(h.inboxes[0], 'release')
          .mockImplementationOnce(async (input) => {
            await releaseGate.pause();
            return release(input);
          });
        try {
          if (boundary === 'before decode') {
            const decode = h.unpack.getMockImplementation()!;
            h.unpack.mockImplementationOnce(async (...args) => {
              await gate.pause();
              return decode(...args);
            });
          } else if (boundary === 'after cached decode') {
            const cache = h.inboxes[0].cacheUnpacked.bind(h.inboxes[0]);
            vi.spyOn(h.inboxes[0], 'cacheUnpacked').mockImplementationOnce(
              async (input) => {
                const result = await cache(input);
                await gate.pause();
                return result;
              },
            );
          } else if (boundary === 'after first route') {
            const store = h.db.ops.storeMessageWithLiveAdmission.bind(h.db.ops);
            vi.spyOn(
              h.db.ops,
              'storeMessageWithLiveAdmission',
            ).mockImplementationOnce(async (...args) => {
              const result = await store(...args);
              await gate.pause();
              return result;
            });
          } else {
            const settle = h.inboxes[0].settle.bind(h.inboxes[0]);
            vi.spyOn(h.inboxes[0], 'settle').mockImplementationOnce(
              async (input) => {
                await gate.pause();
                return settle(input);
              },
            );
          }
          await h.receive(h.wire.payload(1));
          // Both workers contend after restart; only the first reaches the crash gate.
          h.start(1);
          await gate.entered();
          if (
            boundary === 'after first route' ||
            boundary === 'after first output'
          )
            await h.drain(1);
          const saved = await h.inboxes[0].get(
            (await h.rows())[0].id,
            'default',
          );
          expect(saved?.state).toBe('claimed');
          expect(saved?.unpacked !== null).toBe(boundary !== 'before decode');
          expect(saved?.routeReceipts).toHaveLength(
            boundary === 'after first route'
              ? 1
              : boundary === 'after intake' || boundary === 'after first output'
                ? 2
                : 0,
          );
          const preserved = await h.consumed();
          if (
            boundary === 'after first route' ||
            boundary === 'after first output'
          )
            expect(preserved).toHaveLength(1);
          await h.stop();
          await releaseGate.entered();
          gate.release();
          expect((await h.rows())[0].state).toBe('claimed');
          // Advance only lease time, keeping cached routes, input and consumption.
          await h.db.service.pool.query(
            "UPDATE inbound_events SET claim_expires_at=clock_timestamp() - interval '1 second'",
          );
          await h.restart();
          await h.completed();
          await h.drain();
          expect(h.inputs.map((input) => input.account).sort()).toEqual([
            'first',
            'second',
          ]);
          for (const input of h.inputs)
            expect(input.prompt).toContain('question-1');
          expect(
            h.channel.outbound
              .filter((m) => m.text.startsWith('answer-'))
              .map((m) => m.options?.providerAccountId)
              .sort(),
          ).toEqual(['first', 'second']);
          expect(await h.consumed()).toEqual(expect.arrayContaining(preserved));
          expect(await h.consumed()).toHaveLength(2);
          expect(h.unpack).toHaveBeenCalledTimes(
            boundary === 'before decode' ? 2 : 1,
          );
        } finally {
          gate.release();
          releaseGate.release();
          await Promise.allSettled(
            delayedRelease.mock.results.map((r) => r.value),
          );
          await h.close();
        }
      },
      30000,
    );

    it.each(providers)(
      'unpacks a redelivered event once and replies once on each eligible account route (%s)',
      async (provider) => {
        const h = await fixture(provider);
        const gate = barrier();
        try {
          const payload = h.wire.payload(1);
          const paired =
            provider === 'slack'
              ? {
                  ...(payload as object),
                  body: {
                    event: {
                      ...(payload as { body: { event: object } }).body.event,
                      type: 'app_mention',
                    },
                  },
                }
              : payload;
          await Promise.all([h.receive(payload), h.receive(paired)]); // pending
          expect(await h.rows()).toHaveLength(1);
          const decode = h.unpack.getMockImplementation()!;
          h.unpack.mockImplementationOnce(async (...args) => {
            await gate.pause();
            return decode(...args);
          });
          h.start();
          await gate.entered();
          await h.receive(paired); // claimed
          expect(h.unpack).toHaveBeenCalledTimes(1);
          gate.release();
          await h.completed();
          await h.drain();
          await h.restart();
          await h.receive(payload); // completed, after restart
          await h.completed();
          await h.drain();
          expect(h.unpack).toHaveBeenCalledTimes(1);
          expect(h.inputs.map((i) => i.account).sort()).toEqual([
            'first',
            'second',
          ]);
          for (const input of h.inputs)
            expect(input.prompt).toContain('question-1');
          expect(
            h.channel.outbound
              .filter((m) => m.text.startsWith('answer-'))
              .map((m) => m.options?.providerAccountId)
              .sort(),
          ).toEqual(['first', 'second']);
          expect(await h.consumed()).toHaveLength(2);
        } finally {
          gate.release();
          await h.close();
        }
      },
      30000,
    );

    it('delivers a slow photo and later text in receive order while another thread answers', async () => {
      const photo = barrier();
      const late = barrier();
      const h = await fixture('telegram', async (id) => {
        await (id === 'photo-1' ? photo : late).pause();
        return null;
      });
      const blocker = await h.db.service.pool.connect();
      const saves: Promise<void>[] = [];
      try {
        await blocker.query('BEGIN');
        const {
          rows: [{ pid: blockerPid }],
        } = await blocker.query('SELECT pg_backend_pid() AS pid');
        await blocker.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [JSON.stringify(['inbound-save', 'default', 'telegram', 'shared'])],
        );
        h.start();
        const first = h.receive(h.wire.payload(1, '7', 'slow-photo', true));
        const second = h.receive(h.wire.payload(2, '7', 'later-text'));
        saves.push(first, second);
        // Observe an actual blocked save, rather than a delay after its commit.
        await wait(async () =>
          expect(
            (
              await h.db.service.pool.query(
                'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
                [blockerPid],
              )
            ).rowCount,
          ).toBeGreaterThan(0),
        );
        expect(await h.rows()).toEqual([]);
        await blocker.query('COMMIT');
        await Promise.all([first, second]);
        await photo.entered();
        await h.receive(h.wire.payload(3, '8', 'other-thread'));
        await wait(async () =>
          expect((await h.rows()).map((e) => e.state)).toEqual([
            'claimed',
            'pending',
            'completed',
          ]),
        );
        await h.drain();
        expect(h.inputs).toHaveLength(2);
        for (const input of h.inputs) {
          expect(input.prompt).toContain('other-thread');
          expect(input.prompt).not.toContain('later-text');
        }
        photo.release();
        await h.completed(3);
        await h.drain();
        const ordered = h.inputs.filter((i) => i.prompt.includes('later-text'));
        expect(ordered).toHaveLength(2);
        for (const input of ordered) {
          expect(input.prompt).toContain('slow-photo');
          expect(input.prompt.indexOf('slow-photo')).toBeLessThan(
            input.prompt.indexOf('later-text'),
          );
        }
        expect(
          h.channel.outbound.filter((m) => m.text.startsWith('answer-')),
        ).toHaveLength(4);
        await h.receive(h.wire.payload(4, '7', 'expired-photo', true));
        await late.entered();
        const lateDecode = h.unpack.mock.results.at(-1)!.value;
        await h.receive(h.wire.payload(5, '7', 'after-expiry'));
        await h.stop();
        await wait(async () =>
          expect((await h.rows())[3].state).toBe('pending'),
        );
        await h.db.service.pool.query(
          "UPDATE inbound_events SET deadline_at=clock_timestamp() - interval '1 second' WHERE raw_message_id='4'",
        );
        await h.restart();
        await wait(async () =>
          expect((await h.rows()).map((e) => e.state)).toEqual([
            'completed',
            'completed',
            'completed',
            'set_aside',
            'completed',
          ]),
        );
        late.release();
        await Promise.allSettled([lateDecode]);
        await h.drain();
        expect(
          h.inputs.filter((i) => i.prompt.includes('after-expiry')),
        ).toHaveLength(2);
        for (const input of h.inputs)
          expect(input.prompt).not.toContain('expired-photo');
        expect(await h.consumed()).toHaveLength(8);
        expect(
          h.channel.outbound.filter((m) => m.text.startsWith('answer-')),
        ).toHaveLength(6);
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
        await Promise.allSettled(saves);
        photo.release();
        late.release();
        await h.close();
      }
    }, 30000);
  },
);
