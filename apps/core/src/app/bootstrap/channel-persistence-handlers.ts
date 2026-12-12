import type { NewMessage } from '../../domain/types.js';
import { agentIdForFolder } from '../../domain/agent/agent-folder-id.js';
import type {
  RuntimeChatMetadataRepository,
  RuntimeMessageRepository,
} from '../../domain/repositories/ops-repo.js';
import { createInboundRouting } from '../../runtime/inbound-routing.js';
import type { RuntimeApp } from './runtime-app.js';
import type { AsyncTaskQueue } from './async-task-queue.js';
import type { ChannelWiringDeps } from './channel-wiring-types.js';
import { createRuntimeProviderAttachmentMaterializer } from './runtime-services.js';
import { isSessionCommandText } from '../../application/sessions/session-command-parse.js';

type ChannelPersistenceRepository = RuntimeChatMetadataRepository &
  RuntimeMessageRepository;
type BrainHarvestRuntimeSettings = Parameters<
  NonNullable<ChannelWiringDeps['brainHarvestTap']>['harvest']
>[0]['settings'];

interface ChannelPersistenceHandlerDeps {
  app: RuntimeApp;
  resolved: ChannelWiringDeps;
  ops: () => ChannelPersistenceRepository;
  persistenceQueue: AsyncTaskQueue;
  runtimeSettings: () => BrainHarvestRuntimeSettings;
}

async function enqueueAndWait(
  queue: AsyncTaskQueue,
  task: () => Promise<void>,
  onFull: () => void,
): Promise<void> {
  let resolveCompletion!: () => void;
  let rejectCompletion!: (err: unknown) => void;
  const completion = new Promise<void>((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  const wrapped = async () => {
    try {
      await task();
      resolveCompletion();
    } catch (err) {
      rejectCompletion(err);
    }
  };
  const admitted = queue.enqueue(wrapped);
  if (!admitted) {
    onFull();
    await queue.enqueueWhenAvailable(wrapped);
  }
  await completion;
}

export function createChannelPersistenceHandlers({
  app,
  resolved,
  ops,
  persistenceQueue,
  runtimeSettings,
}: ChannelPersistenceHandlerDeps) {
  const inboundRouting = createInboundRouting({
    appId: resolved.appId,
    getConversationRoutes: () => app.getConversationRoutes(),
    logger: resolved.logger,
    resolvePersonIdentity: resolved.resolvePersonIdentity,
  });

  return {
    groupJoinOnboarding: resolved.groupJoinOnboarding,
    resolvePersonIdentity: resolved.resolvePersonIdentity,
    hasDirectConversationWithPerson: resolved.hasDirectConversationWithPerson,
    materializeProviderAttachment:
      createRuntimeProviderAttachmentMaterializer(app),
    ensureMessageRoute: inboundRouting.ensureMessageRoute,
    onMessage: async (chatJid: string, msg: NewMessage) => {
      if (!(await inboundRouting.acceptsMessage(chatJid, msg)))
        return 'dropped' as const;
      const routes = inboundRouting.routesForChat(
        chatJid,
        msg.thread_id,
        msg.providerAccountId,
      );

      const persistMessage = async () => {
        try {
          const repository = ops();
          const shouldEnqueueLiveAdmission =
            routes.length > 0 && !msg.is_from_me && !msg.is_bot_message;
          let stored = false;
          if (
            shouldEnqueueLiveAdmission &&
            repository.storeMessageWithLiveAdmission
          ) {
            for (const route of routes) {
              await repository.storeMessageWithLiveAdmission(msg, {
                appId: resolved.appId,
                agentId: route.agentId ?? agentIdForFolder(route.folder),
                providerAccountId: route.providerAccountId,
                triggerDecision: {
                  source: 'channel_persistence',
                  requiresTrigger: route.requiresTrigger !== false,
                  conversationKind: route.conversationKind ?? null,
                },
                sessionCommand: isSessionCommandText(
                  msg.content,
                  resolved.getTriggerPattern(route.trigger),
                ),
              });
            }
            stored = true;
          } else {
            await repository.storeMessage(msg);
            stored = true;
          }
          if (stored && !msg.is_from_me && !msg.is_bot_message) {
            // Awaited inside the persistence queue so same-thread harvest
            // read-modify-writes stay serialized; failures only warn and
            // never break message persistence.
            await resolved.brainHarvestTap
              ?.harvest({
                appId: resolved.appId,
                message: msg,
                settings: runtimeSettings(),
              })
              .catch((err) =>
                resolved.logger.warn(
                  { err, chatJid },
                  'Brain channel harvest failed',
                ),
              );
          }
        } catch (err) {
          resolved.logger.error({ err, chatJid }, 'Failed to store message');
          throw err;
        }
      };
      await enqueueAndWait(persistenceQueue, persistMessage, () =>
        resolved.logger.warn(
          { chatJid, queueSize: persistenceQueue.size() },
          'Persistence queue full; waiting to enqueue message persistence',
        ),
      );
      return 'stored' as const;
    },
    onChatMetadata: async (
      chatJid: string,
      timestamp: string,
      name?: string,
      channel?: string,
      isGroup?: boolean,
      options?: { providerAccountId?: string },
    ) => {
      inboundRouting.recordChatKind(chatJid, isGroup);
      const persistMetadata = async () => {
        try {
          await ops().storeChatMetadata(
            chatJid,
            timestamp,
            name,
            channel,
            isGroup,
            options,
          );
        } catch (err) {
          resolved.logger.error(
            { err, chatJid },
            'Failed to store chat metadata',
          );
          throw err;
        }
      };
      await enqueueAndWait(persistenceQueue, persistMetadata, () =>
        resolved.logger.warn(
          { chatJid, queueSize: persistenceQueue.size() },
          'Persistence queue full; waiting to enqueue chat metadata persistence',
        ),
      );
    },
  };
}
