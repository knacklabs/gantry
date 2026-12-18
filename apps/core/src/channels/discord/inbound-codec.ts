import type { InboundEventCodec } from '../../domain/ports/inbound-events.js';
import type { NewMessage } from '../../domain/types.js';
import { stableSha256Json } from '../../shared/stable-hash.js';
import { findConversationRoutesForChat } from '../../shared/thread-queue-key.js';
import type { ChannelOpts } from '../channel-provider.js';
import { resolveInboundConversationIdentity } from '../inbound-conversation-identity.js';
import {
  discordMessageAttachments,
  discordMessageContent,
  isDiscordEphemeralMessage,
  type resolveDiscordConversationContext,
} from './conversation-context.js';
import { userName } from './http-helpers.js';
import { discordGantrySlashText } from './interaction-helpers.js';
import { captureLiveDiscordAttachments } from './live-attachment-capture.js';
import type { DiscordMessageChannelCache } from './message-channel-cache.js';
import type {
  DiscordInteraction,
  DiscordMessageCreate,
  DiscordUser,
} from './types.js';

export function createDiscordInboundCodec(
  opts: ChannelOpts,
  botId: () => string,
  resolveParent: (
    channelId: string,
    signal: AbortSignal,
  ) => ReturnType<typeof resolveDiscordConversationContext>,
  channels: DiscordMessageChannelCache,
): InboundEventCodec {
  return {
    classify(payload, scope) {
      const message = (payload ?? {}) as DiscordMessageCreate;
      const author = message.author ?? message.member?.user;
      if (
        isDiscordEphemeralMessage(message) ||
        author?.bot ||
        author?.id === botId()
      )
        return { outcome: 'unsupported' };
      const rawChannelId =
        typeof message.channel_id === 'string' ? message.channel_id.trim() : '';
      const rawMessageId =
        typeof message.id === 'string' ? message.id.trim() || null : null;
      const base = {
        ...scope,
        rawChannelId,
        rawMessageId,
        rawThreadId: null,
        payload: message,
      };
      if (
        !rawMessageId ||
        !rawChannelId ||
        typeof author?.id !== 'string' ||
        !author.id.trim()
      ) {
        const reason = !rawMessageId
          ? 'missing_identity'
          : !rawChannelId
            ? 'invalid_scope'
            : 'invalid_message';
        return {
          outcome: 'malformed',
          reason,
          event: {
            ...base,
            kind: 'malformed',
            reason,
            eventKey: stableSha256Json(message),
            control: null,
          },
        };
      }
      const text = message.content ?? '';
      return {
        outcome: 'supported',
        event: {
          ...base,
          kind: 'message',
          eventKey: rawChannelId + ':' + rawMessageId,
          control: /(?:^|\s)(?:[!/]stop|\/gantry\s+\/?stop)\s*$/i.test(text)
            ? { actorId: author.id, text, entities: null, routeSelector: null }
            : null,
        },
      };
    },
    readControl: (event) => event.control,
    async unpack(event, context) {
      if (event.kind === 'malformed') return { outcome: 'dropped' };
      const remaining = context.remainingMs();
      context.signal.throwIfAborted();
      if (remaining <= 0) throw new Error('Discord unpack deadline expired');
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(remaining),
      ]);
      const { conversationJid: chatJid, threadId } = await resolveParent(
        event.rawChannelId,
        signal,
      );
      signal.throwIfAborted();
      const slash =
        event.kind === 'slash'
          ? (event.payload as DiscordInteraction)
          : undefined;
      const raw = event.payload as DiscordMessageCreate & {
        mentions?: DiscordUser[];
      };
      const author = slash
        ? (slash.member?.user ?? slash.user)
        : (raw.author ?? raw.member?.user);
      const id = event.rawMessageId ?? event.eventKey;
      const attachments = slash ? [] : discordMessageAttachments(raw, chatJid);
      const accounts = opts.inboundProviderAccountIds?.length
        ? opts.inboundProviderAccountIds
        : [opts.providerAccountId];
      const routes = opts.conversationRoutes?.() ?? {};
      const matches = accounts.flatMap((account) =>
        findConversationRoutesForChat(routes, chatJid, threadId, account),
      );
      const identity = resolveInboundConversationIdentity({
        hasRegisteredRoute: matches.length > 0,
        name: matches[0]?.[1].name,
        isGroup: true,
      });
      const self = botId();
      const mentionsBot =
        self &&
        (raw.mentions?.some((user) => user.id === self) ||
          raw.content?.includes(`<@${self}>`) ||
          raw.content?.includes(`<@!${self}>`));
      const message: NewMessage = {
        id,
        chat_jid: chatJid,
        provider: 'discord',
        ...identity.messageIdentity,
        sender: author?.id || 'unknown',
        sender_name: raw.member?.nick || userName(author),
        content: slash
          ? discordGantrySlashText(slash)
          : discordMessageContent(raw),
        timestamp: raw.timestamp || event.receivedAt,
        is_from_me: false,
        is_bot_message: false,
        thread_id: threadId,
        external_message_id: id,
        reply_to_message_id: raw.referenced_message?.id,
        reply_to_message_content: raw.referenced_message?.content,
        reply_to_sender_name: userName(raw.referenced_message?.author, ''),
        ...(mentionsBot ? { mentionsBot: true } : {}),
        ...(attachments.length ? { attachments } : {}),
      };
      channels.remember(chatJid, id, event.rawChannelId);
      if (opts.ensureMessageRoute) {
        let admitted = false;
        for (const providerAccountId of accounts) {
          signal.throwIfAborted();
          if (
            await opts.ensureMessageRoute(chatJid, {
              ...message,
              providerAccountId,
            })
          ) {
            admitted = true;
            break;
          }
        }
        signal.throwIfAborted();
        if (!admitted) return { outcome: 'dropped' };
      }
      if (!slash && identity.needsStandaloneMetadataWrite) {
        const args = [
          chatJid,
          message.timestamp,
          message.name,
          'discord',
          true,
        ] as const;
        if (opts.providerAccountId)
          await opts.onChatMetadata(...args, {
            providerAccountId: opts.providerAccountId,
          });
        else await opts.onChatMetadata(...args);
        signal.throwIfAborted();
      }
      if (attachments.length)
        message.attachments = await captureLiveDiscordAttachments({
          message: raw,
          attachments,
          materialize: opts.materializeProviderAttachment,
          signal,
          remainingMs: () => context.remainingMs(),
        });
      // The bound worker selects all account routes and owns returned files.
      return {
        outcome: 'message',
        value: { chatJid, message, destinations: [] },
      };
    },
  };
}
