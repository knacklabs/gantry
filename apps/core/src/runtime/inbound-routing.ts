import type { ConversationRoute, NewMessage } from '../domain/types.js';
import { agentIdForFolder } from '../domain/agent/agent-folder-id.js';
import type { AppId } from '../domain/app/app.js';
import type {
  IdentityResolveInput,
  IdentityResolveResult,
} from '../application/identity/person-identity-service.js';
import type { logger as runtimeLogger } from '../infrastructure/logging/logger.js';
import {
  normalizeThreadQueueId,
  parseAgentThreadQueueKey,
} from '../shared/thread-queue-key.js';

interface InboundRoutingDeps {
  appId: AppId;
  getConversationRoutes: () => Record<string, ConversationRoute>;
  logger: Pick<typeof runtimeLogger, 'info' | 'warn'>;
  resolvePersonIdentity?: (
    input: IdentityResolveInput,
  ) => Promise<IdentityResolveResult>;
}

export function createInboundRouting({
  appId,
  getConversationRoutes,
  logger,
  resolvePersonIdentity,
}: InboundRoutingDeps) {
  const chatIsGroup = new Map<string, boolean>();

  const routesForChat = (
    chatJid: string,
    threadId?: string | null,
    providerAccountId?: string,
  ) => {
    const requestedProviderAccountId = providerAccountId?.trim();
    const normalizedThreadId = normalizeThreadQueueId(threadId);
    const wholeConversationRoutes: Array<[string, ConversationRoute]> = [];
    const threadRoutes: Array<[string, ConversationRoute]> = [];
    for (const entry of Object.entries(getConversationRoutes())) {
      const [key, route] = entry;
      const parsed = parseAgentThreadQueueKey(key);
      if (parsed.chatJid !== chatJid) continue;
      const routeProviderAccountId =
        parsed.providerAccountId ??
        (typeof route.providerAccountId === 'string'
          ? route.providerAccountId.trim() || undefined
          : undefined);
      if (
        requestedProviderAccountId &&
        routeProviderAccountId !== requestedProviderAccountId
      ) {
        continue;
      }
      if (parsed.threadId) {
        if (normalizedThreadId && parsed.threadId === normalizedThreadId) {
          threadRoutes.push(entry);
        }
        continue;
      }
      wholeConversationRoutes.push(entry);
    }
    const byAgent = new Map<string, [string, ConversationRoute]>();
    const candidateRoutes =
      threadRoutes.length > 0 ? threadRoutes : wholeConversationRoutes;
    for (const [key, route] of candidateRoutes) {
      const parsed = parseAgentThreadQueueKey(key);
      const agentId = route.agentId ?? agentIdForFolder(route.folder);
      if (!byAgent.has(agentId) || parsed.agentId)
        byAgent.set(agentId, [key, route]);
    }
    const routeEntries = [...byAgent.values()];
    if (!requestedProviderAccountId) {
      const accountIds = new Set(
        routeEntries
          .map(([key, route]) => {
            const parsed = parseAgentThreadQueueKey(key);
            return parsed.providerAccountId ?? route.providerAccountId;
          })
          .filter(Boolean),
      );
      if (accountIds.size > 1) return [];
    }
    return routeEntries.map(([, route]) => route);
  };

  const ensureConfiguredConversationRoute = async (
    chatJid: string,
    msg: NewMessage,
  ): Promise<boolean> => {
    const existingGroup = routesForChat(
      chatJid,
      msg.thread_id,
      msg.providerAccountId,
    )[0];
    const isKnownDirect =
      chatIsGroup.get(chatJid) === false ||
      existingGroup?.conversationKind === 'dm';
    if (!isKnownDirect) {
      if (!existingGroup && !msg.is_from_me && !msg.is_bot_message) {
        logger.warn(
          {
            chatJid,
            threadId: msg.thread_id,
            providerAccountId: msg.providerAccountId,
            sender: msg.sender,
          },
          'Dropping channel message without configured conversation route',
        );
      }
      return Boolean(existingGroup);
    }
    if (!existingGroup && !msg.is_from_me && !msg.is_bot_message) {
      logger.warn(
        { chatJid, sender: msg.sender },
        'Dropping direct message without configured conversation binding',
      );
    }
    return Boolean(existingGroup);
  };

  return {
    routesForChat,
    ensureMessageRoute: ensureConfiguredConversationRoute,
    acceptsMessage: async (
      chatJid: string,
      msg: NewMessage,
    ): Promise<boolean> => {
      if (!(await ensureConfiguredConversationRoute(chatJid, msg)))
        return false;
      if (!msg.is_from_me && !msg.is_bot_message && resolvePersonIdentity) {
        const provider = msg.provider ?? chatJid.split(':', 1)[0];
        try {
          const identity = await resolvePersonIdentity({
            appId,
            provider,
            providerAccountId: msg.providerAccountId,
            externalUserId: msg.sender,
            displayName: msg.sender_name,
            evidenceType: 'provider_user',
            createIfMissing: false,
          });
          if (identity.isServicePerson) {
            logger.info(
              {
                chatJid,
                providerAccountId: msg.providerAccountId,
                sender: msg.sender,
              },
              'Dropping inbound message from service identity',
            );
            return false;
          }
        } catch (err) {
          logger.warn(
            {
              err,
              chatJid,
              providerAccountId: msg.providerAccountId,
              sender: msg.sender,
            },
            'Dropping inbound message because service identity could not be resolved',
          );
          return false;
        }
      }
      return true;
    },
    recordChatKind: (chatJid: string, isGroup?: boolean) => {
      if (isGroup !== undefined) chatIsGroup.set(chatJid, Boolean(isGroup));
    },
  };
}
