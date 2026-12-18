import type {
  RuntimeChatMetadataRepository,
  RuntimeMessageRepository,
} from '../../domain/repositories/ops-repo.js';
import type { ArrivalReceiptDeps } from '../../runtime/arrival-receipt.js';
import { createInboundPersistence } from '../../runtime/inbound-persistence.js';
import type { RuntimeApp } from './runtime-app.js';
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
  runtimeSettings: () => BrainHarvestRuntimeSettings;
  addReaction: ArrivalReceiptDeps['addReaction'];
}

export function createChannelPersistenceHandlers({
  app,
  resolved,
  ops,
  runtimeSettings,
  addReaction,
}: ChannelPersistenceHandlerDeps) {
  const inboundPersistence = createInboundPersistence({
    appId: resolved.appId,
    getConversationRoutes: () => app.getConversationRoutes(),
    repository: ops,
    getTriggerPattern: resolved.getTriggerPattern,
    logger: resolved.logger,
    resolvePersonIdentity: resolved.resolvePersonIdentity,
    addReaction,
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
    acknowledgeArrival: inboundPersistence.acknowledgeArrival,
    ensureMessageRoute: inboundPersistence.ensureMessageRoute,
    onChatMetadata: async (
      chatJid: string,
      timestamp: string,
      name?: string,
      channel?: string,
      isGroup?: boolean,
      options?: { providerAccountId?: string },
    ) => {
      inboundPersistence.recordChatKind(chatJid, isGroup);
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
    },
  };
}
