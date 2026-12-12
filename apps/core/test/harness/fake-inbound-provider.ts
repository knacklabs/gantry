import {
  classifySlackEvent,
  decodeSlackMessage,
} from '@core/channels/slack/channel-message-ingest.js';
import {
  classifyTelegramMessage,
  decodeTelegramText,
  type TelegramUpdate,
} from '@core/channels/telegram/text-message-handler.js';
import { decodeTelegramMedia } from '@core/channels/telegram/media-ingestion.js';
import { createDiscordInboundCodec } from '@core/channels/discord/inbound-codec.js';
import { DiscordMessageChannelCache } from '@core/channels/discord/message-channel-cache.js';
import { createTeamsInboundCodec } from '@core/channels/teams/conversation-context.js';
import type {
  ChannelAdapter,
  ChannelOpts,
} from '@core/channels/channel-provider.js';
import type { Provider } from '@core/channels/provider-registry.js';
import type { InboundEventCodec } from '@core/domain/ports/inbound-events.js';
import { createFakeChannelAdapter } from './fake-channel.js';

/** Only the external transport is fake: classification and saving are host code. */
export function createFakeInboundProvider(
  codec: InboundEventCodec,
  id = 'slack',
) {
  const connections: Array<{
    channel: ChannelAdapter;
    acknowledgements: unknown[];
    receive(payload: unknown): Promise<void>;
  }> = [];
  const provider: Provider = {
    id,
    label: id,
    jidPrefix: `${id}:`,
    folderPrefix: `${id}_`,
    formatting: 'none',
    isGroupJid: () => true,
    isEnabled: () => true,
    setup: { envKeys: [], describe: () => id, run: async () => undefined },
    async create(opts: ChannelOpts) {
      const channel = createFakeChannelAdapter(id);
      channel.inboundCodec = codec;
      const acknowledgements: unknown[] = [];
      connections.push({
        channel,
        acknowledgements,
        async receive(payload) {
          if (
            !opts.appId ||
            !opts.inboundConnectionId ||
            !opts.saveInboundEvent
          )
            throw new Error('Inbound transport has no bound saver');
          const classified = codec.classify(payload, {
            appId: opts.appId,
            providerId: id,
            connectionId: opts.inboundConnectionId,
          });
          if (classified.outcome !== 'unsupported') {
            const saved = await opts.saveInboundEvent(classified.event);
            if (saved.outcome !== 'saved' && saved.outcome !== 'duplicate')
              throw new Error('Inbound save was rejected');
          }
          acknowledgements.push(payload);
        },
      });
      return channel;
    },
  };
  return { provider, connections };
}

/** Wire fixtures use production classifiers/decoders; only provider reads are fake. */
export async function createInboundWireFixture(
  id: 'slack' | 'telegram' | 'discord' | 'teams',
  opts: ChannelOpts,
  downloadFile: Parameters<
    typeof decodeTelegramMedia
  >[0]['downloadFile'] = async () => null,
) {
  const jid = {
    slack: 'sl:C1',
    telegram: 'tg:-123',
    discord: 'dc:parent',
    teams: 'teams:inbox',
  }[id];
  let codec: InboundEventCodec;
  if (id === 'slack') {
    codec = {
      classify: classifySlackEvent,
      readControl: (event) => event.control,
      async unpack(event, context) {
        const message = await decodeSlackMessage({
          event: event.payload as Parameters<
            typeof decodeSlackMessage
          >[0]['event'],
          opts,
          botUserId: 'bot',
          signal: context.signal,
          resolveChannelName: async () => 'Inbox',
          resolveUserName: async () => 'Reader',
          isLikelyGroupConversation: () => true,
          enrichMessage: async (_jid, raw) => ({
            text: raw.text ?? '',
            attachments: [],
          }),
        });
        return message
          ? {
              outcome: 'message',
              value: { chatJid: message.chat_jid, message, destinations: [] },
            }
          : { outcome: 'dropped' };
      },
    };
  } else if (id === 'telegram') {
    codec = {
      classify: classifyTelegramMessage,
      readControl: (event) => event.control,
      async unpack(event, context) {
        const payload = event.payload as TelegramUpdate;
        const message =
          payload.message && 'text' in payload.message
            ? decodeTelegramText(payload)
            : await decodeTelegramMedia({
                payload,
                opts,
                context,
                downloadFile,
              });
        return message
          ? {
              outcome: 'message',
              value: { chatJid: message.chat_jid, message, destinations: [] },
            }
          : { outcome: 'dropped' };
      },
    };
  } else if (id === 'discord') {
    codec = createDiscordInboundCodec(
      opts,
      () => 'bot',
      async (channelId) => ({ conversationJid: jid, threadId: channelId }),
      new DiscordMessageChannelCache(),
    );
  } else {
    codec = createTeamsInboundCodec({
      start: async () => {},
      stop: async () => {},
      sendMessage: async () => ({}),
    });
  }
  function payload(
    n: number,
    thread = '7',
    text = `question-${n}`,
    photo = false,
  ): unknown {
    const timestamp = new Date().toISOString();
    if (id === 'slack')
      return {
        envelope_id: `envelope-${n}`,
        body: {
          event: {
            type: 'message',
            channel: 'C1',
            ts: `1760000000.${String(n).padStart(6, '0')}`,
            thread_ts: thread,
            user: 'reader',
            text,
          },
        },
      };
    if (id === 'telegram')
      return {
        update_id: n,
        message: {
          message_id: n,
          date: Math.floor(Date.now() / 1000),
          chat: { id: -123, type: 'supergroup', title: 'Inbox' },
          message_thread_id: Number(thread),
          from: { id: 5, is_bot: false, first_name: 'Reader' },
          ...(photo
            ? {
                caption: text,
                photo: [
                  {
                    file_id: `photo-${n}`,
                    file_unique_id: `photo-${n}`,
                    width: 1,
                    height: 1,
                  },
                ],
              }
            : { text }),
        },
      };
    if (id === 'discord')
      return {
        id: String(n),
        channel_id: thread,
        author: { id: 'reader', username: 'Reader' },
        content: text,
        timestamp,
      };
    return {
      id: String(n),
      conversationId: 'inbox',
      threadId: thread,
      senderId: 'reader',
      senderName: 'Reader',
      text,
      timestamp,
    };
  }
  return { jid, codec, payload };
}
