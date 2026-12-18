import type { InboundArrival } from '../domain/ports/inbound-events.js';
import type { AppId } from '../domain/app/app.js';
import type { ConversationRoute, NewMessage } from '../domain/types.js';
import type { RuntimeMessageRepository } from '../domain/repositories/ops-repo.js';
import type {
  IdentityResolveInput,
  IdentityResolveResult,
} from '../application/identity/person-identity-service.js';
import type { logger as runtimeLogger } from '../infrastructure/logging/logger.js';
import { decideBatch } from './group-trigger-policy.js';

export interface ArrivalReceiptDeps {
  appId: AppId;
  routesForChat(
    chatJid: string,
    threadId?: string | null,
    providerAccountId?: string,
  ): ConversationRoute[];
  getTriggerPattern(trigger: string): RegExp;
  repository(): Pick<RuntimeMessageRepository, 'hasSentBotMessage'>;
  resolvePersonIdentity?(
    input: IdentityResolveInput,
  ): Promise<IdentityResolveResult>;
  addReaction(
    jid: string,
    messageRef: string,
    emoji: string,
    options?: { providerAccountId?: string; threadId?: string },
  ): Promise<void>;
  logger: Pick<typeof runtimeLogger, 'debug'>;
}

/**
 * Adds the seen reaction to a saved message the employee will answer, before
 * any lookup or turn work. It asks the same rule the turn uses later, so a
 * message the employee ignores never gets it. Best effort: errors are logged.
 */
export function createArrivalReceipt(deps: ArrivalReceiptDeps) {
  const mayAnswer = async (
    arrival: InboundArrival,
    providerAccountId: string,
    route: ConversationRoute,
  ) => {
    const { chatJid, messageRef, threadId } = arrival;
    const preview: NewMessage = {
      id: messageRef,
      chat_jid: chatJid,
      sender: arrival.sender,
      sender_name: arrival.sender,
      content: arrival.content,
      timestamp: new Date().toISOString(),
      is_from_me: false,
      external_message_id: messageRef,
      providerAccountId,
      ...(threadId ? { thread_id: threadId } : {}),
      ...(threadId && threadId !== messageRef
        ? { reply_to_message_id: threadId }
        : {}),
    };
    return decideBatch({
      group: route,
      chatJid,
      threadId,
      triggerPattern: deps.getTriggerPattern(route.trigger),
      messages: [preview],
      receivedDuringTurn: new Set(),
      messageRepository: deps.repository(),
    });
  };

  // A service sender is dropped later, and a failed lookup cannot be judged.
  const isServiceSender = async (
    arrival: InboundArrival,
    providerAccountId: string,
  ) => {
    if (!deps.resolvePersonIdentity) return false;
    try {
      const identity = await deps.resolvePersonIdentity({
        appId: deps.appId,
        provider: arrival.provider,
        providerAccountId,
        externalUserId: arrival.sender,
        displayName: arrival.sender,
        evidenceType: 'provider_user',
        createIfMissing: false,
      });
      return Boolean(identity.isServicePerson);
    } catch (err) {
      deps.logger.debug({ err }, 'Arrival identity lookup failed');
      return true;
    }
  };

  return async function acknowledgeArrival(
    arrival: InboundArrival,
  ): Promise<void> {
    try {
      for (const providerAccountId of arrival.providerAccountIds) {
        if (await isServiceSender(arrival, providerAccountId)) continue;
        const routes = deps.routesForChat(
          arrival.chatJid,
          arrival.threadId,
          providerAccountId,
        );
        for (const route of routes) {
          if (!(await mayAnswer(arrival, providerAccountId, route))) continue;
          await deps.addReaction(arrival.chatJid, arrival.messageRef, 'seen', {
            providerAccountId,
            ...(arrival.threadId ? { threadId: arrival.threadId } : {}),
          });
          return;
        }
      }
    } catch (err) {
      deps.logger.debug(
        { err, chatJid: arrival.chatJid },
        'Arrival receipt failed',
      );
    }
  };
}
