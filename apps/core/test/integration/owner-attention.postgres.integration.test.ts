import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OwnerAttentionService } from '@core/application/attention/owner-attention-service.js';
import type { AppId } from '@core/domain/app/app.js';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const APP_A = 'attention-app-a' as AppId;
const APP_B = 'attention-app-b' as AppId;
const T0 = '2026-12-22T08:00:00.000Z';
const T1 = '2026-12-22T09:00:00.000Z';

function item(appId: AppId, dedupeKey: string, now = T0) {
  return {
    appId,
    kind: 'access_refused' as const,
    agentId: 'agent:donna',
    conversationId: 'tg:100',
    summary: `Item ${dedupeKey}`,
    detail: { key: dedupeKey },
    dedupeKey,
    now,
  };
}

maybeDescribe('owner attention items Postgres', () => {
  let runtime: PostgresIntegrationRuntime;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'owner_attention',
    });
    for (const id of [APP_A, APP_B]) {
      await runtime.repositories.apps.saveApp({
        id,
        slug: id,
        name: id,
        status: 'active',
        createdAt: T0,
        updatedAt: T0,
      });
    }
  }, 60_000);

  afterAll(async () => {
    if (runtime) await runtime.cleanup();
  });

  it('counts a repeat on the open item and moves its last seen time', async () => {
    const repository = runtime.repositories.ownerAttention;
    const first = await repository.record(item(APP_A, 'repeat:one', T0));
    const second = await repository.record({
      ...item(APP_A, 'repeat:one', T1),
      summary: 'Refreshed summary',
    });

    expect(second.id).toBe(first.id);
    expect(second).toMatchObject({
      status: 'open',
      count: 2,
      createdAt: T0,
      lastSeenAt: T1,
      summary: 'Refreshed summary',
    });
    const open = await repository.listOpen({ appId: APP_A });
    expect(open.filter((row) => row.dedupeKey === 'repeat:one')).toEqual([
      expect.objectContaining({ count: 2, lastSeenAt: T1 }),
    ]);
  });

  it.each(['resolved', 'dismissed'] as const)(
    'reopens a %s item with count 1',
    async (closedAs) => {
      const repository = runtime.repositories.ownerAttention;
      const key = `reopen:${closedAs}`;
      const recorded = await repository.record(item(APP_A, key));
      await repository.record(item(APP_A, key));
      if (closedAs === 'resolved') {
        await expect(
          repository.resolveByKeyPrefix({ appId: APP_A, prefix: key }),
        ).resolves.toBe(1);
      } else {
        await expect(
          repository.dismiss({ appId: APP_A, id: recorded.id }),
        ).resolves.toBe(true);
      }
      expect(
        (await repository.listOpen({ appId: APP_A })).map(
          (row) => row.dedupeKey,
        ),
      ).not.toContain(key);

      const reopened = await repository.record(item(APP_A, key, T1));

      expect(reopened).toMatchObject({
        id: recorded.id,
        status: 'open',
        count: 1,
        resolvedAt: null,
        lastSeenAt: T1,
      });
    },
  );

  it('resolves by key prefix only whole-segment matches among open rows in one app', async () => {
    const repository = runtime.repositories.ownerAttention;
    const prefix = 'access_refused:agent:main_agent';
    await repository.record(item(APP_A, prefix));
    await repository.record(item(APP_A, `${prefix}:mcp:x:no_allowed_tools`));
    // `_` must not act as a LIKE wildcard, and `agent:main_agent2` is another
    // employee, not a longer segment of the same key.
    await repository.record(item(APP_A, 'accessXrefused:agent:main_agent'));
    await repository.record(item(APP_A, `${prefix}2:mcp:x:no_allowed_tools`));
    await repository.record(item(APP_B, `${prefix}:mcp:x:no_allowed_tools`));

    await expect(
      repository.resolveByKeyPrefix({ appId: APP_A, prefix }),
    ).resolves.toBe(2);

    const openA = (await repository.listOpen({ appId: APP_A })).map(
      (row) => row.dedupeKey,
    );
    expect(openA).toEqual(
      expect.arrayContaining([
        'accessXrefused:agent:main_agent',
        `${prefix}2:mcp:x:no_allowed_tools`,
      ]),
    );
    expect(openA).not.toContain(prefix);
    expect(openA).not.toContain(`${prefix}:mcp:x:no_allowed_tools`);
    expect(
      (await repository.listOpen({ appId: APP_B })).map((row) => row.dedupeKey),
    ).toContain(`${prefix}:mcp:x:no_allowed_tools`);
  });

  it('dismisses only an item in its own app and counts open items per app', async () => {
    const repository = runtime.repositories.ownerAttention;
    const before = {
      a: await repository.countOpen({ appId: APP_A }),
      b: await repository.countOpen({ appId: APP_B }),
    };
    const inB = await repository.record(item(APP_B, 'dismiss:scoped'));

    await expect(
      repository.dismiss({ appId: APP_A, id: inB.id }),
    ).resolves.toBe(false);
    expect(await repository.countOpen({ appId: APP_B })).toBe(before.b + 1);
    expect(await repository.countOpen({ appId: APP_A })).toBe(before.a);

    await expect(
      repository.dismiss({ appId: APP_B, id: inB.id }),
    ).resolves.toBe(true);
    expect(await repository.countOpen({ appId: APP_B })).toBe(before.b);
    expect(await repository.countOpen({ appId: APP_A })).toBe(before.a);
  });

  it('stores the summary and the agent reason with secret-like text removed', async () => {
    const service = new OwnerAttentionService(() => ({
      ownerAttention: runtime.repositories.ownerAttention,
    }));
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    await service.record({
      appId: APP_A,
      agentId: 'agent:redact',
      event: {
        kind: 'access_refused',
        refusal: 'server_not_attached',
        serverName: `api_key=${secret}`,
        tools: ['get_weather'],
      },
      agentReason: `Use bearer ${secret} please. ${'x'.repeat(900)}`,
    });

    const [row] = (
      await runtime.repositories.ownerAttention.listOpen({
        appId: APP_A,
      })
    ).filter((candidate) => candidate.agentId === 'agent:redact');
    expect(row).toBeDefined();
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(secret);
    expect(row!.summary).toContain('[REDACTED_SECRET]');
    expect(row!.summary).toContain('An employee asked to use');
    expect(String(row!.detail.reason)).toContain('[REDACTED_SECRET]');
    expect(String(row!.detail.reason).length).toBeLessThanOrEqual(500);
    expect(row!.dedupeKey).toBe(
      'access_refused:agent:redact:api_key=[REDACTED_SECRET]:server_not_attached',
    );
  });
});
