import type { ChannelOpts } from '../channel-provider.js';
import type { ConversationRoute, NewMessage } from '../../domain/types.js';
import { logger } from '../../infrastructure/logging/logger.js';
import {
  buildTriggerPattern,
  triggerForRoute,
} from '../../shared/trigger-pattern.js';
import {
  findConversationRoutesForChat,
  parseAgentThreadQueueKey,
} from '../../shared/thread-queue-key.js';
import { nowIso } from '../../shared/time/datetime.js';
import { agentIdForFolder } from '../../domain/agent/agent-folder-id.js';
import type { SlackMessageLike } from './channel-state.js';
import type { InboundEventCodec } from '../../domain/ports/inbound-events.js';
import { stableSha256Json } from '../../shared/stable-hash.js';
import { asRecord, optionalString } from './canvas-support.js';
import { shouldLogUnregisteredChatDrop } from '../unregistered-chat-drop-log.js';
import { resolveInboundConversationIdentity } from '../inbound-conversation-identity.js';
import { routeSlackDeletion } from './slack-message-deletion.js';

type SlackIngestOpts = Pick<
  ChannelOpts,
  | 'onMessage'
  | 'onChatMetadata'
  | 'conversationRoutes'
  | 'providerAccountId'
  | 'inboundProviderAccountIds'
  | 'onMessageAttachmentsDeleted'
>;
type EnrichedSlackMessage = {
  text: string;
  attachments: NonNullable<NewMessage['attachments']>;
};
type SlackRouteMatch = [string, ConversationRoute, string | undefined];

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function leadingBotMentionPattern(botUserId: string): RegExp {
  return new RegExp(`^<@${escapeRegex(botUserId)}>[,:]?\\s*`);
}
function dedupeRouteAliases(matches: SlackRouteMatch[]): SlackRouteMatch[] {
  const byIdentity = new Map<
    string,
    { match: SlackRouteMatch; specificity: number }
  >();
  for (const match of matches) {
    const [key, route, providerAccountId] = match;
    const parsed = parseAgentThreadQueueKey(key);
    const agentId =
      parsed.agentId ?? route.agentId ?? agentIdForFolder(route.folder);
    const routeProviderAccountId =
      parsed.providerAccountId ??
      route.providerAccountId ??
      providerAccountId ??
      '';
    const routeThreadId = parsed.threadId ?? '';
    const identity = `${agentId}::${routeProviderAccountId}::${routeThreadId}`;
    const specificity =
      (parsed.agentId ? 1 : 0) +
      (parsed.providerAccountId ? 1 : 0) +
      (parsed.threadId ? 1 : 0);
    const existing = byIdentity.get(identity);
    if (!existing || specificity >= existing.specificity) {
      byIdentity.set(identity, { match, specificity });
    }
  }
  return [...byIdentity.values()].map(({ match }) => match);
}

export const classifySlackEvent: InboundEventCodec['classify'] = (
  payload,
  scope,
) => {
  const envelope = asRecord(payload);
  const body = asRecord(envelope?.body);
  const event = asRecord(body?.event);
  const slash = body?.command === '/gantry';
  if (
    !slash &&
    ((event?.type !== 'message' && event?.type !== 'app_mention') ||
      event.edited ||
      (event.subtype &&
        event.subtype !== 'file_share' &&
        event.subtype !== 'bot_message'))
  )
    return { outcome: 'unsupported' };
  const envelopeId = optionalString(envelope?.envelope_id);
  const channel = optionalString(slash ? body?.channel_id : event?.channel);
  const id = slash
    ? (optionalString(body?.trigger_id) ??
      optionalString(body?.command_id) ??
      envelopeId)
    : optionalString(event?.ts);
  const thread = optionalString(event?.thread_ts) ?? null;
  // Keep only command fields used on replay, never the response URL or token.
  const raw = slash
    ? {
        channel_id: channel ?? '',
        trigger_id: id ?? '',
        user_id: optionalString(body?.user_id) ?? '',
        user_name: optionalString(body?.user_name) ?? '',
        text: optionalString(body?.text) ?? '',
      }
    : event!;
  const base = {
    ...scope,
    rawChannelId: channel ?? '',
    rawThreadId: thread,
    rawMessageId: id ?? null,
    payload: raw,
  };
  if (!channel || !id || (!slash && !Number.isFinite(Number(id)))) {
    const reason = 'missing_identity';
    return {
      outcome: 'malformed',
      reason,
      event: {
        ...base,
        kind: 'malformed',
        reason,
        control: null,
        eventKey: envelopeId ?? stableSha256Json(raw),
      },
    };
  }
  const actorId = optionalString(slash ? body?.user_id : event?.user);
  const text = optionalString(raw.text) ?? '';
  const stop = slash
    ? /^(?:(@\S+|<@[^>]+>)\s+)?\/?stop$/.exec(text)
    : /^(?:(<@[^>]+>|@\S+)[,:]?\s+)?(?:[!/]stop|\/gantry\s+\/?stop)$/.exec(
        text,
      );
  return {
    outcome: 'supported',
    event: {
      ...base,
      kind: slash ? 'slash' : 'message',
      eventKey: slash ? id : JSON.stringify([channel, id]),
      control:
        stop && actorId && !event?.bot_id
          ? { actorId, text, entities: null, routeSelector: stop[1] ?? null }
          : null,
    },
  };
};

interface SlackMessageInput {
  event: SlackMessageLike;
  opts: SlackIngestOpts;
  botUserId: string | null;
  resolveChannelName: (channelId: string) => Promise<string>;
  resolveUserName: (userId?: string) => Promise<string>;
  isLikelyGroupConversation: (channelId: string) => boolean;
  enrichMessage: (
    jid: string,
    event: SlackMessageLike,
    targetFolder?: string,
  ) => Promise<EnrichedSlackMessage>;
  signal?: AbortSignal;
}
export async function ingestSlackMessage(
  input: SlackMessageInput,
): Promise<void> {
  const { event } = input;
  const deletionProviderAccountIds = input.opts.inboundProviderAccountIds
    ?.length
    ? input.opts.inboundProviderAccountIds
    : input.opts.providerAccountId
      ? [input.opts.providerAccountId]
      : [];
  if (
    await routeSlackDeletion(
      event,
      input.opts.conversationRoutes(),
      deletionProviderAccountIds,
      input.opts.onMessageAttachmentsDeleted,
    )
  ) {
    return;
  }
  const message = await decodeSlackMessage(input);
  if (message) await input.opts.onMessage(message.chat_jid, message);
}
export async function decodeSlackMessage(
  input: SlackMessageInput,
): Promise<NewMessage | undefined> {
  const { event } = input;
  if (!event.channel || !event.ts) return;
  if (event.bot_id) return;
  if (event.subtype && event.subtype !== 'file_share') return;
  if (event.subtype === 'message_changed') return;
  if (event.edited) return;
  const jid = `sl:${event.channel}`;
  const chatName = await input.resolveChannelName(event.channel);
  const isGroupConversation = input.isLikelyGroupConversation(event.channel);
  const routes = input.opts.conversationRoutes();
  const providerAccountIds =
    input.opts.inboundProviderAccountIds?.length && input.opts.providerAccountId
      ? input.opts.inboundProviderAccountIds
      : [input.opts.providerAccountId];
  const routeMatches = dedupeRouteAliases(
    providerAccountIds.flatMap((providerAccountId) =>
      findConversationRoutesForChat(
        routes,
        jid,
        event.thread_ts,
        providerAccountId,
      ).map((match) => [...match, providerAccountId] as SlackRouteMatch),
    ),
  );
  const identity = resolveInboundConversationIdentity({
    hasRegisteredRoute: routeMatches.length > 0,
    name: chatName,
    isGroup: isGroupConversation,
  });
  if (identity.needsStandaloneMetadataWrite) {
    await input.opts.onChatMetadata(
      jid,
      nowIso(),
      chatName,
      'slack',
      isGroupConversation,
      { providerAccountId: input.opts.providerAccountId },
    );
  }
  const singleRoute =
    routeMatches.length === 1 ? routeMatches[0]?.[1] : undefined;
  if (routeMatches.length < 1 && isGroupConversation) {
    if (shouldLogUnregisteredChatDrop('slack', jid)) {
      logger.info(
        {
          provider: 'slack',
          providerAccountId: input.opts.providerAccountId,
          chatId: event.channel,
          jid,
          chatName,
        },
        'Message from unregistered Slack conversation',
      );
    }
    return;
  }
  input.signal?.throwIfAborted();
  const normalize = (rawContent: string) =>
    input.botUserId && singleRoute
      ? rawContent.replace(
          leadingBotMentionPattern(input.botUserId),
          `${triggerForRoute(singleRoute)} `,
        )
      : input.botUserId && routeMatches.length > 1
        ? rawContent.replace(leadingBotMentionPattern(input.botUserId), '')
        : rawContent;
  const contentForRouting = normalize(event.text?.trim() ?? '');
  const triggeredRoutes =
    routeMatches.length > 1
      ? routeMatches.filter(([, route]) =>
          buildTriggerPattern(triggerForRoute(route)).test(
            contentForRouting.trim(),
          ),
        )
      : [];
  const group =
    singleRoute ??
    (triggeredRoutes.length === 1 ? triggeredRoutes[0]?.[1] : undefined);
  const selectedProviderAccountIds = new Set(
    (group
      ? routeMatches.filter(([, route]) => route === group)
      : routeMatches
    ).map(([, , providerAccountId]) => providerAccountId),
  );
  const messageProviderAccountId =
    selectedProviderAccountIds.size === 1
      ? [...selectedProviderAccountIds][0]
      : selectedProviderAccountIds.size > 1
        ? undefined
        : input.opts.providerAccountId;
  const sender = event.user || 'unknown';
  const senderName = await input.resolveUserName(event.user);
  const { text, attachments } = await input.enrichMessage(
    jid,
    event,
    group?.folder,
  );
  const content = normalize(text);
  if (!content) return;
  input.signal?.throwIfAborted();
  const threadId = event.thread_ts;
  return {
    id: event.ts,
    chat_jid: jid,
    ...identity.messageIdentity,
    provider: 'slack',
    ...(messageProviderAccountId
      ? { providerAccountId: messageProviderAccountId }
      : {}),
    sender,
    sender_name: senderName,
    content,
    timestamp: new Date(Math.round(Number(event.ts) * 1000)).toISOString(),
    is_from_me: input.botUserId ? sender === input.botUserId : false,
    external_message_id: event.ts,
    thread_id: threadId,
    attachments,
    reply_to_message_id:
      event.thread_ts && event.thread_ts !== event.ts
        ? event.thread_ts
        : undefined,
  };
}
