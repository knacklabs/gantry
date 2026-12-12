import { describe, expect, it, vi } from 'vitest';
import { SocketModeClient } from '@slack/socket-mode';

import { SLACK_SOCKET_MODE_RECONNECT_EVENT } from '@core/channels/slack/channel-connect.js';

import { WebClient } from '@slack/web-api';
import { logger } from '@core/infrastructure/logging/logger.js';
import { SlackChannel } from '@core/channels/slack/channel-adapter.js';
import type {
  InboundEvent,
  InboundEventSaver,
} from '@core/domain/ports/inbound-events.js';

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
