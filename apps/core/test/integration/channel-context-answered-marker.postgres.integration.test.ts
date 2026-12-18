import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { NewMessage } from '@core/domain/types.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Fix: recent-channel-context-lists-earlier-top.
const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const chatJid = 'sl:C_ANSWERED_MARKER';
const providerAccountId = 'channel-providerAccount:default:slack';

function message(
  id: string,
  minute: number,
  overrides: Partial<NewMessage> = {},
): NewMessage {
  return {
    id,
    chat_jid: chatJid,
    sender: 'U1',
    sender_name: 'Alice',
    content: `content ${id}`,
    timestamp: `2026-12-01T00:0${minute}:00.000Z`,
    external_message_id: id,
    ...overrides,
  };
}

maybeDescribe('recent channel context answered marker (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'answered_marker',
    });
    await runtime.ops.storeChatMetadata(
      chatJid,
      '2026-12-01T00:00:00.000Z',
      'Answered marker',
      'slack',
      true,
    );
    // "asked" has an employee reply in its own thread; "plain" has none;
    // "talked" has only a human reply; "failed" has an undelivered reply.
    await runtime.ops.storeMessage(message('asked', 1, { thread_id: 'asked' }));
    await runtime.ops.storeMessage(
      message('asked-reply', 2, {
        thread_id: 'asked',
        sender: 'gantry',
        sender_name: 'Gantry',
        is_from_me: true,
        is_bot_message: true,
        delivery_status: 'sent',
      }),
    );
    await runtime.ops.storeMessage(message('plain', 3));
    await runtime.ops.storeMessage(
      message('talked', 4, { thread_id: 'talked' }),
    );
    await runtime.ops.storeMessage(
      message('talked-reply', 5, { thread_id: 'talked' }),
    );
    await runtime.ops.storeMessage(
      message('failed', 6, { thread_id: 'failed' }),
    );
    await runtime.ops.storeMessage(
      message('failed-reply', 7, {
        thread_id: 'failed',
        sender: 'gantry',
        sender_name: 'Gantry',
        is_from_me: true,
        is_bot_message: true,
        delivery_status: 'failed',
      }),
    );
  }, 60_000);

  afterAll(async () => {
    await runtime?.cleanup();
  });

  it('flags earlier top-level messages that have a delivered reply in their own thread', async () => {
    const window = await runtime.ops.getRecentTopLevelMessagesBefore(
      chatJid,
      { id: 'current', timestamp: '2026-12-01T00:09:00.000Z' },
      30,
      { providerAccountId },
    );

    const flags = Object.fromEntries(
      window.map((m) => [m.id, m.hasThreadReply === true]),
    );
    expect(flags).toMatchObject({
      asked: true,
      plain: false,
      talked: true,
      failed: false,
    });
    expect(window.map((m) => m.id)).not.toContain('asked-reply');
  });
});
