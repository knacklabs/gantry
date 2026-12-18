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
import type { SlackThreadAskers } from './thread-askers.js';
import type {
  InboundArrival,
  InboundEventCodec,
  InboundSaveableEvent,
} from '../../domain/ports/inbound-events.js';
import { stableSha256Json } from '../../shared/stable-hash.js';
import { asRecord, optionalString } from './canvas-support.js';
import { shouldLogUnregisteredChatDrop } from '../unregistered-chat-drop-log.js';
import { resolveInboundConversationIdentity } from '../inbound-conversation-identity.js';
import { routeSlackDeletion } from './slack-message-deletion.js';
import type { SlackThreadStatus } from './thread-progress-status.js';

type SlackIngestOpts = Pick<
  ChannelOpts,
  | 'onMessage'
  | 'acknowledgeArrival'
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

function slackInboundAccountIds(
  opts: Pick<
    SlackIngestOpts,
    'providerAccountId' | 'inboundProviderAccountIds'
  >,
): Array<string | undefined> {
  return opts.inboundProviderAccountIds?.length && opts.providerAccountId
    ? opts.inboundProviderAccountIds
    : [opts.providerAccountId];
}

/**
 * Route matching and leading-mention rewrite, shared by the decoder and the
 * early arrival check so the multi-route and mention rules cannot drift.
 */
export function slackRoutingView(input: {
  event: Pick<SlackMessageLike, 'channel' | 'thread_ts'>;
  routes: Record<string, ConversationRoute>;
  providerAccountIds: ReadonlyArray<string | undefined>;
  botUserId: string | null;
}) {
  const { event, botUserId } = input;
  const jid = `sl:${event.channel}`;
  const routeMatches = dedupeRouteAliases(
    input.providerAccountIds.flatMap((providerAccountId) =>
      findConversationRoutesForChat(
        input.routes,
        jid,
        event.thread_ts,
        providerAccountId,
      ).map((match) => [...match, providerAccountId] as SlackRouteMatch),
    ),
  );
  const singleRoute =
    routeMatches.length === 1 ? routeMatches[0]?.[1] : undefined;
  const normalize = (rawContent: string) =>
    botUserId && singleRoute
      ? rawContent.replace(
          leadingBotMentionPattern(botUserId),
          `${triggerForRoute(singleRoute)} `,
        )
      : botUserId && routeMatches.length > 1
        ? rawContent.replace(leadingBotMentionPattern(botUserId), '')
        : rawContent;
  return {
    routeMatches,
    normalize,
    /** The route the content is for, and the accounts that own it. */
    select(contentForRouting: string) {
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
      return { group, selectedProviderAccountIds };
    },
  };
}

/**
 * What a saved Slack event looks like before any lookup, or undefined when the
 * decoder would drop it or the early check cannot judge it. No Slack calls.
 */
export function slackArrival(input: {
  event: SlackMessageLike;
  kind: string;
  opts: SlackIngestOpts;
  botUserId: string | null;
  isLikelyGroupConversation: (channelId: string) => boolean;
}): InboundArrival | undefined {
  const { event, botUserId } = input;
  if (input.kind !== 'message' || !botUserId) return;
  if (!event.channel || !event.ts) return;
  if (event.bot_id || event.edited) return;
  if (event.subtype && event.subtype !== 'file_share') return;
  if (event.user === botUserId) return;
  const text = event.text?.trim() ?? '';
  if (!text && !event.files?.length) return;
  const view = slackRoutingView({
    event,
    routes: input.opts.conversationRoutes(),
    providerAccountIds: slackInboundAccountIds(input.opts),
    botUserId,
  });
  if (
    view.routeMatches.length < 1 &&
    input.isLikelyGroupConversation(event.channel)
  )
    return;
  const content = view.normalize(text);
  const { selectedProviderAccountIds } = view.select(content);
  const providerAccountIds = [...selectedProviderAccountIds].filter(
    (id): id is string => Boolean(id),
  );
  return {
    provider: 'slack',
    chatJid: `sl:${event.channel}`,
    messageRef: event.ts,
    ...(event.thread_ts ? { threadId: event.thread_ts } : {}),
    sender: event.user || 'unknown',
    content,
    hasAttachments: Boolean(event.files?.length),
    providerAccountIds,
  };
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
  /** Notes the person whose message a reply in this thread answers. */
  recordAsker?: SlackThreadAskers['record'];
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
  const view = slackRoutingView({
    event,
    routes: input.opts.conversationRoutes(),
    providerAccountIds: slackInboundAccountIds(input.opts),
    botUserId: input.botUserId,
  });
  const { routeMatches, normalize } = view;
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
  const { group, selectedProviderAccountIds } = view.select(
    normalize(event.text?.trim() ?? ''),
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
  // Only people whose message the employee will answer can be streamed to.
  if (event.user && event.user !== input.botUserId)
    input.recordAsker?.({
      channelId: event.channel,
      threadTs: event.thread_ts ?? event.ts,
      userId: event.user,
      teamId: event.user_team ?? event.team,
    });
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

/** The channel and thread a saved message from a person starts a turn in. */
export function slackTurnThread(
  event: InboundSaveableEvent,
  botUserId: string | null,
): { channelId: string; threadTs: string } | undefined {
  if (event.kind !== 'message') return;
  const message = event.payload as SlackMessageLike;
  if (!message.channel || !message.ts) return;
  if (message.bot_id || message.edited) return;
  if (message.subtype && message.subtype !== 'file_share') return;
  if (!message.user || message.user === botUserId) return;
  return {
    channelId: message.channel,
    threadTs: message.thread_ts ?? message.ts,
  };
}

/** Early seen reaction for a saved message the employee will answer. */
export async function acknowledgeSlackArrival(
  event: InboundSaveableEvent,
  input: Pick<
    SlackMessageInput,
    'opts' | 'botUserId' | 'isLikelyGroupConversation'
  >,
  threadStatus?: Pick<SlackThreadStatus, 'beginTurn'>,
): Promise<void> {
  const turn = threadStatus && slackTurnThread(event, input.botUserId);
  if (turn) threadStatus.beginTurn(turn.channelId, turn.threadTs);
  if (!input.opts.acknowledgeArrival) return;
  const arrival = slackArrival({
    ...input,
    event: event.payload as SlackMessageLike,
    kind: event.kind,
  });
  if (arrival) await input.opts.acknowledgeArrival(arrival);
}
