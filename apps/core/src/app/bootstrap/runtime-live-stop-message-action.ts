import type { InboundEventRepository } from '../../domain/ports/inbound-events.js';
import type { LiveTurnCommandNotifier } from '../../domain/ports/live-turns.js';
import type { ConversationRoute } from '../../domain/types.js';
import { logger } from '../../infrastructure/logging/logger.js';
import { createInboundControl } from '../../runtime/inbound-control.js';
import type {
  ChannelWiring,
  ChannelWiringDeps,
} from './channel-wiring-types.js';

export function createRuntimeInboundWorker(
  getConversationRoutes: () => Record<string, ConversationRoute>,
  sendMessage: ChannelWiring['sendMessage'],
  routing: Pick<
    Parameters<typeof createInboundControl>[0],
    'bindings' | 'jidForProviderExternalId' | 'getTriggerPattern'
  >,
  openStorage: () => {
    repository: InboundEventRepository;
    controlRepository: InboundEventRepository;
    notifier: LiveTurnCommandNotifier;
    reclaim(
      removed: { messageId: string; storageRef: string }[],
    ): Promise<void>;
    close(): Promise<void>;
  },
) {
  let storage: ReturnType<typeof openStorage> | undefined;
  const getStorage = () => (storage ??= openStorage());
  const inboundUnpack: NonNullable<ChannelWiringDeps['inboundUnpack']> = {
    repository: () => getStorage().repository,
    worker(_scope, codec) {
      const accountIds = codec.boundAccountIds;
      if (!accountIds?.length)
        throw new Error('Missing bound inbound accounts');
      const { controlRepository, notifier, reclaim } = getStorage();
      return {
        controlRepository,
        control: createInboundControl({
          codec,
          accountIds,
          controlRepository,
          getConversationRoutes,
          ...routing,
          logger,
          notifier,
          async reply(
            { conversationId, threadId, providerAccountId, agentId },
            text,
          ) {
            await sendMessage(conversationId, text, {
              durability: 'best_effort',
              messageOptions: {
                providerAccountId,
                agentId,
                threadId: threadId ?? undefined,
              },
            });
          },
        }),
        async reclaim(result) {
          const message =
            result.outcome === 'message'
              ? result.value.message
              : result.outcome === 'question_reply'
                ? result.fallback
                : null;
          if (message?.attachments?.length)
            await reclaim(
              message.attachments.flatMap((a) =>
                a.storageRef
                  ? [{ storageRef: a.storageRef, messageId: message.id }]
                  : [],
              ),
            );
        },
        async handoff() {
          throw new Error('Saved question reply handling is unavailable');
        },
        warn: (message) => logger.warn(message),
      };
    },
  };
  return { inboundUnpack, close: async () => storage?.close() };
}
