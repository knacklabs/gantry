import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PostgresCanonicalGraphRepository } from '@core/adapters/storage/postgres/repositories/canonical-graph-repository.postgres.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Fix: saving-a-chat-channel-calls-ensureconver.
const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const accountId = 'channel-providerAccount:default:slack';

maybeDescribe('saving a chat channel (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'conversation_save_agents',
    });
  });

  afterAll(async () => {
    await runtime?.cleanup();
  });

  it('keeps the owner of an existing provider account and adds no agent named after the provider', async () => {
    const graph = new PostgresCanonicalGraphRepository(runtime.service.db);
    await graph.ensureConversation('sl:C_SEED', {
      channel: 'slack',
      agentFolder: 'donna',
      providerAccountId: accountId,
    });
    const owner = async () =>
      (
        await runtime.service.pool.query(
          'select agent_id from provider_accounts where id = $1',
          [accountId],
        )
      ).rows[0]?.agent_id;
    const ownerBefore = await owner();
    expect(ownerBefore).toBeTruthy();

    await runtime.ops.storeChatMetadata(
      'sl:C_JOINED',
      '2026-12-01T00:00:00.000Z',
      'Joined channel',
      'slack',
      true,
      { providerAccountId: accountId },
    );

    expect(await owner()).toBe(ownerBefore);
    const stray = await runtime.service.pool.query(
      'select id from agents where id = $1',
      ['agent:slack'],
    );
    expect(stray.rows).toEqual([]);
  });
});
