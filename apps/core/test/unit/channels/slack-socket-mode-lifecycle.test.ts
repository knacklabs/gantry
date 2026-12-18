import { describe, expect, it, vi } from 'vitest';
import { SocketModeClient } from '@slack/socket-mode';

import { SLACK_SOCKET_MODE_RECONNECT_EVENT } from '@core/channels/slack/channel-connect.js';

import { WebClient } from '@slack/web-api';
import { logger } from '@core/infrastructure/logging/logger.js';
import { SlackChannel } from '@core/channels/slack/channel-adapter.js';
import type { InboundArrival } from '@core/channels/channel-provider.js';
import type { ConversationRoute } from '@core/domain/types.js';
import type {
  InboundEvent,
  InboundEventSaver,
} from '@core/domain/ports/inbound-events.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';

describe('Slack Socket Mode lifecycle contract', () => {
  it('uses a transport event registered by the installed SDK client', () => {
    const client = new SocketModeClient({ appToken: 'xapp-test' });

    expect(client.eventNames()).toContain(SLACK_SOCKET_MODE_RECONNECT_EVENT);
  });
});

it('saves before Slack acknowledgement and keeps one identity across paired events and slash retries', async () => {
  const start = vi
    .spyOn(SocketModeClient.prototype, 'start')
    .mockResolvedValue({ ok: true });
  const api = vi
    .spyOn(WebClient.prototype, 'apiCall')
    .mockResolvedValue({ ok: true, user_id: 'U_BOT', bot_id: 'B' });
  const committed = Promise.withResolvers<void>();
  const save = vi.fn<InboundEventSaver>(async (event) => {
    await committed.promise;
    return { outcome: 'saved', event: event as InboundEvent };
  });
  const onMessageAttachmentsDeleted = vi.fn();
  const distrustHistoryCoverage = vi.fn();
  const routes = vi.fn(() => ({}));
  const channel = new SlackChannel('xoxb-local', 'xapp-local', {
    appId: 'app',
    inboundConnectionId: 'shared',
    providerAccountId: 'account',
    saveInboundEvent: save,
    onMessage: vi.fn(),
    onChatMetadata: vi.fn(),
    conversationRoutes: routes,
    onMessageAttachmentsDeleted,
    distrustHistoryCoverage,
  });
  try {
    await channel.connect();
    const client = start.mock.contexts[0]!;
    api.mockClear();
    const deliver = (
      body: unknown,
      ack: () => Promise<void>,
      envelope_id: string,
    ) =>
      Promise.all(
        client.listeners('slack_event').map((listener) =>
          listener({
            body,
            ack,
            envelope_id,
            type: 'event' in (body as object) ? 'events_api' : 'slash_commands',
          }),
        ),
      );
    const event = {
      type: 'message',
      channel: 'C1',
      ts: '123.45',
      thread_ts: '120.1',
      user: 'U1',
      text: '<@U_BOT> hello',
      subtype: 'file_share',
      files: [{ id: 'F1' }],
    };
    const ack = vi.fn(async () => {});
    const pending = deliver({ type: 'event_callback', event }, ack, 'one');
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'message',
        connectionId: 'shared',
        rawChannelId: 'C1',
        rawMessageId: '123.45',
        rawThreadId: '120.1',
      }),
    );
    expect(ack).not.toHaveBeenCalled();
    committed.resolve();
    await pending;
    expect(ack).toHaveBeenCalledOnce();
    save.mockResolvedValueOnce({
      outcome: 'duplicate',
      event: save.mock.calls[0]![0] as InboundEvent,
    });
    await deliver(
      {
        type: 'event_callback',
        event: { ...event, type: 'app_mention', subtype: undefined },
      },
      ack,
      'two',
    );
    expect(save.mock.calls[1]![0].eventKey).toEqual(
      save.mock.calls[0]![0].eventKey,
    );
    expect(ack).toHaveBeenCalledTimes(2);
    const slash = {
      command: '/gantry',
      channel_id: 'C1',
      user_id: 'U1',
      trigger_id: 'invoke',
      text: 'status',
    };
    await deliver(slash, ack, 'three');
    await deliver(slash, ack, 'four');
    expect(save.mock.calls[2]![0]).toMatchObject({
      kind: 'slash',
      rawMessageId: 'invoke',
    });
    expect(save.mock.calls[3]![0].eventKey).toBe(
      save.mock.calls[2]![0].eventKey,
    );
    expect(ack).toHaveBeenCalledTimes(4);
    const warning = vi.spyOn(logger, 'warn');
    save
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ outcome: 'invalid' });
    await deliver({ type: 'event_callback', event }, ack, 'five');
    await deliver(slash, ack, 'six');
    expect(save).toHaveBeenCalledTimes(6);
    expect(distrustHistoryCoverage).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      'Slack receipt failed. Slack can retry this event.',
    );
    expect(ack).toHaveBeenCalledTimes(4);
    expect(api).not.toHaveBeenCalled();
    expect(routes).not.toHaveBeenCalled();
    await deliver(
      {
        type: 'event_callback',
        team_id: 'T',
        event: {
          type: 'message',
          subtype: 'message_deleted',
          channel: 'C1',
          deleted_ts: event.ts,
        },
      },
      ack,
      'delete',
    );
    expect(onMessageAttachmentsDeleted).toHaveBeenCalledWith(
      expect.objectContaining({
        rawSource: { channelId: 'C1', messageIds: [event.ts] },
      }),
    );
    expect(save).toHaveBeenCalledTimes(6);
  } finally {
    committed.resolve();
    vi.restoreAllMocks();
  }
});

function route(folder: string, trigger: string): ConversationRoute {
  return {
    name: folder,
    folder,
    trigger,
    added_at: '2026-01-01T00:00:00.000Z',
    providerAccountId: 'account',
    requiresTrigger: false,
  };
}

async function connectWithArrivalReceipt(
  routes: Record<string, ConversationRoute>,
  acknowledgeArrival: (arrival: InboundArrival) => Promise<void>,
) {
  const start = vi
    .spyOn(SocketModeClient.prototype, 'start')
    .mockResolvedValue({ ok: true });
  vi.spyOn(WebClient.prototype, 'apiCall').mockResolvedValue({
    ok: true,
    user_id: 'U_BOT',
    bot_id: 'B',
  });
  const order: string[] = [];
  const save = vi.fn<InboundEventSaver>(async (event) => {
    order.push('save');
    return { outcome: 'saved', event: event as InboundEvent };
  });
  const channel = new SlackChannel('xoxb-local', 'xapp-local', {
    appId: 'app',
    inboundConnectionId: 'shared',
    providerAccountId: 'account',
    saveInboundEvent: save,
    onMessage: vi.fn(),
    onChatMetadata: vi.fn(),
    conversationRoutes: () => routes,
    acknowledgeArrival: async (arrival) => {
      order.push('receipt');
      return acknowledgeArrival(arrival);
    },
  });
  await channel.connect();
  const client = start.mock.contexts[0]!;
  const deliver = async (event: object, envelope_id: string) => {
    const ack = vi.fn(async () => {
      order.push('ack');
    });
    await Promise.all(
      client.listeners('slack_event').map((listener) =>
        listener({
          body: { type: 'event_callback', event },
          ack,
          envelope_id,
          type: 'events_api',
        }),
      ),
    );
    return ack;
  };
  return { channel, save, order, deliver };
}

describe('Slack arrival receipt', () => {
  it('starts the arrival receipt after saving and acknowledging, without waiting for it', async () => {
    const neverSettles = new Promise<void>(() => {});
    const received: InboundArrival[] = [];
    const { channel, save, order, deliver } = await connectWithArrivalReceipt(
      {
        [makeAgentThreadQueueKey('sl:D1', 'main', null, 'account')]: route(
          'main',
          '@Main',
        ),
      },
      (arrival) => {
        received.push(arrival);
        return neverSettles;
      },
    );
    try {
      const message = {
        type: 'message',
        channel: 'D1',
        ts: '123.45',
        user: 'U1',
        text: 'hi',
      };

      const ack = await deliver(message, 'one');

      expect(ack).toHaveBeenCalledOnce();
      expect(order).toEqual(['save', 'ack', 'receipt']);
      expect(received).toEqual([
        {
          provider: 'slack',
          chatJid: 'sl:D1',
          messageRef: '123.45',
          sender: 'U1',
          content: 'hi',
          hasAttachments: false,
          providerAccountIds: ['account'],
        },
      ]);

      save.mockResolvedValueOnce({
        outcome: 'duplicate',
        event: save.mock.calls[0]![0] as InboundEvent,
      });
      await deliver({ ...message, type: 'app_mention' }, 'two');
      await deliver({ ...message, ts: '123.46', bot_id: 'B2' }, 'three');
      await deliver({ ...message, ts: '123.47', edited: { ts: '1' } }, 'four');
      expect(received).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
      await channel.disconnect();
    }
  });

  it('marks a thread processing again when a new message arrives after its turn ended', async () => {
    const { channel, deliver } = await connectWithArrivalReceipt(
      {
        [makeAgentThreadQueueKey('sl:D1', 'main', null, 'account')]: route(
          'main',
          '@Main',
        ),
      },
      async () => undefined,
    );
    const apiCall = vi.spyOn(WebClient.prototype, 'apiCall');
    const statuses = () =>
      apiCall.mock.calls
        .filter(([method]) => method === 'agents.sessions.setStatus')
        .map(([, input]) => (input as { status: string }).status);
    try {
      const options = { threadId: '1710000000.000111' };
      await channel.setTyping('sl:D1', true, options);
      await channel.sendProgressUpdate('sl:D1', 'Done.', {
        ...options,
        done: true,
      });
      await channel.setTyping('sl:D1', true, options);
      expect(statuses()).toEqual(['processing', 'active']);

      await deliver(
        {
          type: 'message',
          channel: 'D1',
          ts: '1710000000.000111',
          user: 'U1',
          text: 'hi',
        },
        'again',
      );
      await channel.setTyping('sl:D1', true, options);
      expect(statuses()).toEqual(['processing', 'active', 'processing']);
    } finally {
      vi.restoreAllMocks();
      await channel.disconnect();
    }
  });

  it('normalizes a leading bot mention in the arrival the same way as the decoded message', async () => {
    const message = {
      type: 'message',
      channel: 'C1',
      ts: '123.45',
      user: 'U1',
      text: '<@U_BOT> hello',
    };
    const contentWith = async (routes: Record<string, ConversationRoute>) => {
      const received: InboundArrival[] = [];
      const { channel, deliver } = await connectWithArrivalReceipt(
        routes,
        async (arrival) => void received.push(arrival),
      );
      try {
        await deliver(message, 'one');
        return received.map((arrival) => arrival.content);
      } finally {
        vi.restoreAllMocks();
        await channel.disconnect();
      }
    };

    expect(
      await contentWith({
        [makeAgentThreadQueueKey('sl:C1', 'main', null, 'account')]: route(
          'main',
          '@Main',
        ),
      }),
    ).toEqual(['@Main hello']);
    expect(
      await contentWith({
        [makeAgentThreadQueueKey('sl:C1', 'a', null, 'account')]: route(
          'a',
          '@A',
        ),
        [makeAgentThreadQueueKey('sl:C1', 'b', null, 'account')]: route(
          'b',
          '@B',
        ),
      }),
    ).toEqual(['hello']);
  });
});
