import type { ConversationRoute, NewMessage } from '../domain/types.js';
import type { AppId } from '../domain/app/app.js';
import { agentIdForFolder } from '../domain/agent/agent-folder-id.js';
import type { RuntimeMessageRepository } from '../domain/repositories/ops-repo.js';
import type {
  InboundAttemptContext,
  InboundEventRepository,
  InboundUnpackedMessage,
  InboundWriteResult,
} from '../domain/ports/inbound-events.js';
import type {
  IdentityResolveInput,
  IdentityResolveResult,
} from '../application/identity/person-identity-service.js';
import { isSessionCommandText } from '../application/sessions/session-command-parse.js';
import type { logger as runtimeLogger } from '../infrastructure/logging/logger.js';
import {
  createArrivalReceipt,
  type ArrivalReceiptDeps,
} from './arrival-receipt.js';
import { createInboundRouting } from './inbound-routing.js';

interface InboundPersistenceDeps {
  appId: AppId;
  getConversationRoutes(): Record<string, ConversationRoute>;
  repository(): RuntimeMessageRepository;
  getTriggerPattern(trigger: string): RegExp;
  logger: Pick<typeof runtimeLogger, 'debug' | 'info' | 'warn' | 'error'>;
  resolvePersonIdentity?(
    input: IdentityResolveInput,
  ): Promise<IdentityResolveResult>;
  harvest?(message: NewMessage): Promise<void>;
  /** Live reaction path for the early seen receipt. Without it, none is sent. */
  addReaction?: ArrivalReceiptDeps['addReaction'];
}

/** One persistence step for saved inbox work and adapters awaiting conversion. */
export function createInboundPersistence(deps: InboundPersistenceDeps) {
  const routing = createInboundRouting(deps);
  const { addReaction } = deps;
  const acknowledgeArrival = addReaction
    ? createArrivalReceipt({
        appId: deps.appId,
        routesForChat: routing.routesForChat,
        getTriggerPattern: deps.getTriggerPattern,
        repository: deps.repository,
        resolvePersonIdentity: deps.resolvePersonIdentity,
        addReaction,
        logger: deps.logger,
      })
    : async () => {};

  async function isServiceMessage(chatJid: string, msg: NewMessage) {
    if (msg.is_from_me || msg.is_bot_message || !deps.resolvePersonIdentity)
      return false;
    // A failed lookup must escape to the caller's retry owner, never become a drop.
    const identity = await deps.resolvePersonIdentity({
      appId: deps.appId,
      provider: msg.provider ?? chatJid.split(':', 1)[0],
      providerAccountId: msg.providerAccountId,
      externalUserId: msg.sender,
      displayName: msg.sender_name,
      evidenceType: 'provider_user',
      createIfMissing: false,
    });
    if (identity.isServicePerson) {
      deps.logger.info(
        {
          chatJid,
          providerAccountId: msg.providerAccountId,
          sender: msg.sender,
        },
        'Dropping inbound message from service identity',
      );
    }
    return Boolean(identity.isServicePerson);
  }

  function admission(route: ConversationRoute, msg: NewMessage) {
    return {
      appId: deps.appId,
      agentId: route.agentId ?? agentIdForFolder(route.folder),
      providerAccountId: route.providerAccountId,
      triggerDecision: {
        source: 'channel_persistence',
        requiresTrigger: route.requiresTrigger !== false,
        conversationKind: route.conversationKind ?? null,
      },
      sessionCommand: isSessionCommandText(
        msg.content,
        deps.getTriggerPattern(route.trigger),
      ),
    };
  }

  async function harvest(chatJid: string, msg: NewMessage) {
    if (msg.is_from_me || msg.is_bot_message) return;
    await deps
      .harvest?.(msg)
      .catch((err) =>
        deps.logger.warn({ err, chatJid }, 'Brain channel harvest failed'),
      );
  }

  return {
    ...routing,
    acknowledgeArrival,
    // Direct entry: the inbox worker must never wait for the compatibility queue.
    async handoff(
      value: InboundUnpackedMessage,
      context: InboundAttemptContext,
      inbox: Pick<InboundEventRepository, 'get' | 'recordRouteReceipt'>,
    ): Promise<InboundWriteResult> {
      const live = () => !context.signal.aborted && context.remainingMs() > 0;
      if (!live()) return { outcome: 'stale_claim' };
      const repository = deps.repository();
      if (!repository.storeMessageWithLiveAdmission)
        throw new Error('Saved inbound messages require guarded admission');
      const { chatJid, message, destinations } = value;
      if (chatJid !== message.chat_jid || context.origin.appId !== deps.appId)
        throw new Error('Saved inbound message scope does not match');
      const saved = await inbox.get(context.origin.eventId, deps.appId);
      if (
        !live() ||
        saved?.state !== 'claimed' ||
        saved.claimToken !== context.origin.claimToken ||
        saved.deadlineAt !== context.origin.deadlineAt
      )
        return { outcome: 'stale_claim' };
      // Use cached destinations, not a fresh fan-out which could add new routes.
      for (const destination of destinations) {
        if (!live()) return { outcome: 'stale_claim' };
        if (
          destination.conversationId !== chatJid ||
          destination.threadId !== (message.thread_id ?? null)
        )
          throw new Error('Saved inbound destination scope does not match');
        // Completed routes need no identity read or current route lookup on recovery.
        if (
          saved.routeReceipts.some(
            (receipt) =>
              receipt.providerAccountId === destination.providerAccountId &&
              receipt.agentId === destination.agentId &&
              receipt.conversationId === destination.conversationId &&
              receipt.threadId === destination.threadId,
          )
        )
          continue;
        const msg = {
          ...message,
          providerAccountId: destination.providerAccountId,
        };
        const service =
          !saved.deleted && (await isServiceMessage(chatJid, msg));
        if (!live()) return { outcome: 'stale_claim' };
        if (saved.deleted || service || msg.is_from_me || msg.is_bot_message) {
          const result = await inbox.recordRouteReceipt({
            ...context.origin,
            receipt: {
              ...destination,
              outcome: 'dropped',
              targetTurnId: null,
              commandId: null,
            },
          });
          if (result.outcome === 'stale_claim') return result;
          continue;
        }
        const route = routing
          .routesForChat(chatJid, msg.thread_id, msg.providerAccountId)
          .find(
            (candidate) =>
              (candidate.agentId ?? agentIdForFolder(candidate.folder)) ===
              destination.agentId,
          );
        if (!route)
          throw new Error('Saved inbound destination has no configured route');
        const result = await repository.storeMessageWithLiveAdmission(msg, {
          ...admission(route, msg),
          agentId: destination.agentId,
          providerAccountId: destination.providerAccountId,
          inboundOrigin: context.origin,
        });
        if (!live()) return { outcome: 'stale_claim' };
        if (result?.outcome === 'enqueued') await harvest(chatJid, msg);
      }
      return { outcome: 'applied' };
    },
    async onMessage(chatJid: string, msg: NewMessage) {
      if (!(await routing.ensureMessageRoute(chatJid, msg)))
        return 'dropped' as const;
      if (await isServiceMessage(chatJid, msg)) return 'dropped' as const;
      const routes = routing.routesForChat(
        chatJid,
        msg.thread_id,
        msg.providerAccountId,
      );
      const repository = deps.repository();
      try {
        if (
          routes.length &&
          !msg.is_from_me &&
          !msg.is_bot_message &&
          repository.storeMessageWithLiveAdmission
        ) {
          for (const route of routes)
            await repository.storeMessageWithLiveAdmission(
              msg,
              admission(route, msg),
            );
        } else {
          await repository.storeMessage(msg);
        }
        await harvest(chatJid, msg);
      } catch (err) {
        deps.logger.error({ err, chatJid }, 'Failed to store message');
        throw err;
      }
      return 'stored' as const;
    },
  };
}
