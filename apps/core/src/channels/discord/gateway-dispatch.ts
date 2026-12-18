import type {
  ChannelOpts,
  MessageAttachmentsDeleted,
} from '../channel-provider.js';
import type { InboundEventCodec } from '../../domain/ports/inbound-events.js';
import type { DiscordConversationContextCache } from './conversation-context.js';
import { routeDiscordDeletion } from './message-deletion.js';
import type {
  DiscordGatewayPayload,
  DiscordInteraction,
  DiscordUser,
} from './types.js';

export async function routeDiscordGatewayDispatch(
  payload: Pick<DiscordGatewayPayload, 't' | 'd'>,
  input: {
    cache: DiscordConversationContextCache;
    opts: ChannelOpts;
    providerAccountIds: readonly string[];
    onReady: (ready: {
      user?: DiscordUser;
      session_id?: string;
      guilds?: Array<{ id?: string }>;
    }) => void;
    codec: InboundEventCodec;
    onInteraction: (interaction: DiscordInteraction) => Promise<void>;
    onMessageAttachmentsDeleted?: (
      event: MessageAttachmentsDeleted,
    ) => Promise<void>;
    onGuildCreate?: (guild: {
      id?: string;
      system_channel_id?: string | null;
      unavailable?: boolean;
    }) => Promise<void>;
  },
): Promise<void> {
  if (payload.t === 'READY') {
    input.onReady(
      payload.d as {
        user?: DiscordUser;
        session_id?: string;
        guilds?: Array<{ id?: string }>;
      },
    );
    return;
  }
  if (payload.t === 'MESSAGE_CREATE') {
    const { appId, inboundConnectionId, saveInboundEvent } = input.opts;
    if (!appId || !inboundConnectionId || !saveInboundEvent)
      throw new Error('Discord requires a bound inbox connection');
    const classified = input.codec.classify(payload.d, {
      appId,
      connectionId: inboundConnectionId,
      providerId: 'discord',
    });
    if (classified.outcome === 'unsupported') return;
    const result = await saveInboundEvent(classified.event, 'retry');
    if (result.outcome !== 'saved' && result.outcome !== 'duplicate')
      throw new Error('Discord inbox rejected the message');
    return;
  }
  if (payload.t === 'GUILD_CREATE') {
    await input.onGuildCreate?.(
      payload.d as {
        id?: string;
        system_channel_id?: string | null;
        unavailable?: boolean;
      },
    );
    return;
  }
  if (payload.t === 'INTERACTION_CREATE') {
    await input.onInteraction(payload.d as DiscordInteraction);
    return;
  }
  await routeDiscordDeletion(
    payload,
    input.cache,
    input.opts.conversationRoutes?.() ?? {},
    input.providerAccountIds,
    input.onMessageAttachmentsDeleted,
  );
}
