import type { NewMessage } from '../../domain/types.js';
import type {
  RuntimeChatMetadataRepository,
  RuntimeMessageRepository,
} from '../../domain/repositories/ops-repo.js';
import { createInboundPersistence } from '../../runtime/inbound-persistence.js';
import type { RuntimeApp } from './runtime-app.js';
import type { AsyncTaskQueue } from './async-task-queue.js';
import type { ChannelWiringDeps } from './channel-wiring-types.js';
import { createRuntimeProviderAttachmentMaterializer } from './runtime-services.js';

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

async function enqueueAndWait<T>(
  queue: AsyncTaskQueue,
  task: () => Promise<T>,
  onFull: () => void,
): Promise<T> {
  let resolveCompletion!: (value: T) => void;
  let rejectCompletion!: (err: unknown) => void;
  const completion = new Promise<T>((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  const wrapped = async () => {
    try {
      resolveCompletion(await task());
    } catch (err) {
      rejectCompletion(err);
    }
  };
  const admitted = queue.enqueue(wrapped);
  if (!admitted) {
    onFull();
    await queue.enqueueWhenAvailable(wrapped);
  }
  return completion;
}

export function createChannelPersistenceHandlers({
  app,
  resolved,
  ops,
  persistenceQueue,
  runtimeSettings,
}: ChannelPersistenceHandlerDeps) {
  const inboundPersistence = createInboundPersistence({
    appId: resolved.appId,
    getConversationRoutes: () => app.getConversationRoutes(),
    repository: ops,
    getTriggerPattern: resolved.getTriggerPattern,
    logger: resolved.logger,
    resolvePersonIdentity: resolved.resolvePersonIdentity,
    harvest: (message) =>
      resolved.brainHarvestTap?.harvest({
        appId: resolved.appId,
        message,
        settings: runtimeSettings(),
      }) ?? Promise.resolve(),
  });

  return {
    groupJoinOnboarding: resolved.groupJoinOnboarding,
    resolvePersonIdentity: resolved.resolvePersonIdentity,
    hasDirectConversationWithPerson: resolved.hasDirectConversationWithPerson,
    materializeProviderAttachment:
      createRuntimeProviderAttachmentMaterializer(app),
    inboundPersistence,
    ensureMessageRoute: inboundPersistence.ensureMessageRoute,
    // Temporary adapter callback; converted adapters use the runtime step directly.
    onMessage: (chatJid: string, msg: NewMessage) =>
      enqueueAndWait(
        persistenceQueue,
        () => inboundPersistence.onMessage(chatJid, msg),
        () =>
          resolved.logger.warn(
            { chatJid, queueSize: persistenceQueue.size() },
            'Persistence queue full; waiting to enqueue message persistence',
          ),
      ),
    onChatMetadata: async (
      chatJid: string,
      timestamp: string,
      name?: string,
      channel?: string,
      isGroup?: boolean,
      options?: { providerAccountId?: string },
    ) => {
      inboundPersistence.recordChatKind(chatJid, isGroup);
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
