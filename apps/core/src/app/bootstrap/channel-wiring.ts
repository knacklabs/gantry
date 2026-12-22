import {
  notificationLiveTurnRequired,
  sendNotification,
} from '../../application/core-tools/send-notification.js';
import type { ProviderAccountId } from '../../domain/provider/provider.js';
import type { StreamingChunkResult } from '../../domain/messages/streaming-chunk-result.js';
import { RuntimeSettings } from '../../config/settings/runtime-settings.js';
import { logger } from '../../infrastructure/logging/logger.js';
import {
  MessageDeliveryResult,
  MessageSendOptions,
  StreamingChunkOptions,
} from '../../domain/types.js';
import { stripInternalTagsPreserveWhitespace } from '../../messaging/router.js';
import {
  isSenderControlAllowed,
  isSenderAllowed,
  loadSenderControlAllowlist,
  loadSenderAllowlist,
  shouldLogDenied,
} from '../../platform/sender-allowlist.js';
import {
  getPartialMessageDeliveryMetadata,
  isPartialMessageDeliveryError,
} from '../../domain/messages/partial-delivery.js';
import { AmbiguousDurableDeliveryError } from '../../domain/messages/durable-delivery.js';
import { persistBotMessage } from '../../application/messages/bot-message-persistence.js';
// prettier-ignore
import { getRuntimeRepositories, getRuntimeStorage, tryAcquireRuntimeAdvisoryLease } from '../../adapters/storage/postgres/runtime-store.js';
import { EnvRuntimeSecretProvider } from '../../adapters/credentials/env-runtime-secret-provider.js';
// prettier-ignore
import { OwnerAttentionService, recordUndeliveredApprovalCards } from '../../application/attention/owner-attention-service.js';
import { ConversationHistoryCoverageDistrust } from './conversation-history-coverage-distrust.js';
import { RuntimeApp } from './runtime-app.js';
import { RuntimeSecretConversationMembershipValidator } from '../../channels/conversation-membership-validation.js';
import type { AppId } from '../../domain/app/app.js';
// prettier-ignore
import { asAgentTodoSurface, asPermissionApprovalSurface, asRichInteractionSurface, asContentCanvasSurface, asStreamingSink, asStreamingStateSink, asUserQuestionSurface } from './channel-capability-ports.js';
import { prepareProviderPermissionCardSend } from './channel-wiring-permission-card.js';
import {
  listChannelProviders,
  normalizeProviderId,
  providerForJid,
  providerIdForJid,
} from '../../channels/provider-registry.js';
import type {
  ChannelWiring,
  ChannelWiringDeps,
  DurableOutboundAttemptFactory,
  RecoveryDispatchPermit,
  RetryTailRecoveryEnqueue,
} from './channel-wiring-types.js';
import { createChannelPersistenceHandlers } from './channel-persistence-handlers.js';
import {
  createAgentTodoRenderer,
  createRichInteractionRenderer,
  createUserQuestionResponder,
} from './channel-wiring-interactions.js';
import {
  assertRecoveryDispatchPermit,
  createRecoveryDispatchPermit,
  sanitizeDeliveryError,
} from './channel-wiring-delivery-guards.js';
import { createConversationOutboundProjection } from './conversation-outbound-projection.js';
import { sanitizeRetryTailForCanonicalDestination } from './runtime-services-destination-hints.js';
import { nowIso } from '../../shared/time/datetime.js';
import type { RuntimeLease } from '../../domain/ports/runtime-lease.js';
import {
  createControlApproverAuthorizer,
  createControlApproverPrincipalResolver,
  resolveControlApproverContext,
} from './channel-wiring-approver.js';
import { createChannelMessageActionRouter } from './channel-message-action-router.js';
import { createChannelProgressSender } from './channel-progress-sender.js';
import { hydrateChannelConversationContext } from './channel-wiring-conversation-context.js';
import { createChannelWiringStreamReset } from './channel-wiring-stream-reset.js';
import { createChannelWiringLiveUx } from './channel-wiring-live-ux.js';
import {
  connectEnabledProviderAccountChannels,
  disconnectProviderAccountChannels,
  disconnectAllChannels,
  type BoundProviderAccountChannel,
} from '../../channels/provider-account-channel-connect.js';
import { createPermissionApprovalRequester } from '../../channels/permission-approval-requester.js';
import * as routeProviderAccount from './channel-wiring-route-provider-account.js';
import { syncChannelGroups } from './channel-wiring-group-sync.js';
import { fetchHistoricalAttachmentFromChannel } from './channel-wiring-historical-attachments.js';
import { createChannelAttachmentDeletionHandler } from './channel-wiring-attachment-deletion.js';
import { createChannelInboundWiring } from './inbound-unpack-wiring.js';
const PROVIDER_INBOUND_LEASE_PREFIX = 'runtime:provider-inbound';
type BoundChannel = BoundProviderAccountChannel['channel'];
export function createChannelWiring(
  app: RuntimeApp,
  deps: Partial<ChannelWiringDeps> &
    Pick<ChannelWiringDeps, 'getTriggerPattern'>,
): ChannelWiring {
  app.setProviderIdNormalizer?.(normalizeProviderId);
  const resolved: ChannelWiringDeps = {
    appId: 'default' as AppId,
    providerIds: listChannelProviders(),
    loadSenderAllowlist,
    loadSenderControlAllowlist,
    isSenderAllowed,
    isSenderControlAllowed,
    shouldLogDenied,
    logger,
    runtimeSecrets: new EnvRuntimeSecretProvider(),
    ...deps,
  };
  const connectedChannels: BoundProviderAccountChannel[] = [];
  const connectedChannelLeases = new Map<string, RuntimeLease>();
  let enqueueRetryTailRecovery: RetryTailRecoveryEnqueue | undefined;
  let durableOutboundAttemptFactory: DurableOutboundAttemptFactory | undefined;
  const messageActionRouter = createChannelMessageActionRouter();
  const ops = () => resolved.opsRepository ?? getRuntimeRepositories();
  // prettier-ignore
  const historyDistrust = new ConversationHistoryCoverageDistrust(() => resolved.historyCoverage ?? getRuntimeStorage().repositories.conversationHistoryCoverage, resolved.logger);
  if (resolved.historyCoverage)
    app.setConversationHistoryCoverageRepository(resolved.historyCoverage);
  if (typeof app.setHistoryCoverageDistrustEpochReader === 'function') {
    app.setHistoryCoverageDistrustEpochReader((providerAccountId) =>
      historyDistrust.readEpoch(providerAccountId),
    );
  }
  const optionalOps = () => {
    try {
      return ops();
    } catch (err) {
      resolved.logger.debug(
        { err },
        'Runtime storage unavailable; skipping outbound message persistence',
      );
      return undefined;
    }
  };
  let currentRuntimeSettings: RuntimeSettings;
  function findBoundChannel(
    jid: string,
    providerAccountId?: string,
  ): BoundChannel | undefined {
    // prettier-ignore
    return routeProviderAccount.findBoundChannelForProviderAccount(connectedChannels, jid, providerAccountId);
  }
  const findBoundChannelForRequest = (
    jid: string,
    providerAccountId?: string,
    request?: routeProviderAccount.RouteRequest,
  ) =>
    // prettier-ignore
    routeProviderAccount.findBoundChannelForRequest(app, connectedChannels, jid, providerAccountId, request);
  const streamReset = createChannelWiringStreamReset({
    findBoundChannel,
    asStreamingStateSink,
    asPermissionApprovalSurface,
    asUserQuestionSurface,
  });
  const liveUx = createChannelWiringLiveUx({
    findBoundChannel,
    findBinding: (jid, accountId) => {
      const bound = routeProviderAccount.findProviderAccountBinding(
        connectedChannels,
        jid,
        accountId,
      );
      return bound ? { channel: bound.channel, identity: bound } : undefined;
    },
    canStreamToJid: (jid) =>
      providerForJid(jid)?.canStreamToJid?.(jid) !== false,
    logger: resolved.logger,
  });
  const approverRepositories = () => {
    const repos = getRuntimeStorage().repositories;
    return {
      providerAccounts: repos.providerAccounts,
      conversations: repos.conversations,
    };
  };
  const isControlApproverAllowed = createControlApproverAuthorizer({
    appId: resolved.appId,
    routes: () => app.getConversationRoutes(),
    repositories: approverRepositories,
    membershipValidator: () =>
      new RuntimeSecretConversationMembershipValidator(resolved.runtimeSecrets),
    logger: resolved.logger,
  });
  const resolveControlApproverPrincipal =
    createControlApproverPrincipalResolver({
      appId: resolved.appId,
      routes: () => app.getConversationRoutes(),
      providerIdForJid,
      repositories: approverRepositories,
      membershipValidator: () =>
        new RuntimeSecretConversationMembershipValidator(
          resolved.runtimeSecrets,
        ),
      logger: resolved.logger,
    });
  // prettier-ignore
  const requestPermissionApproval = recordUndeliveredApprovalCards(createPermissionApprovalRequester({
    findBoundChannel: (jid, providerAccountId, request) => findBoundChannelForRequest(jid, providerAccountId, request),
    asPermissionApprovalSurface: (channel) => streamReset.asPermissionApprovalSurface(channel as BoundChannel),
    interactionLifecycle: { logger: resolved.logger },
  }), new OwnerAttentionService(() => getRuntimeStorage().repositories), { appId: resolved.appId });
  const userQuestionResponder = createUserQuestionResponder({
    findBoundChannel: (jid, request) =>
      findBoundChannelForRequest(jid, undefined, request),
    asUserQuestionSurface: (channel) =>
      streamReset.asUserQuestionSurface(channel as BoundChannel),
    interactionLifecycle: { logger: resolved.logger },
  });
  const agentTodoRenderer = createAgentTodoRenderer({
    findBoundChannel,
    asAgentTodoSurface: (channel) =>
      asAgentTodoSurface(channel as BoundChannel),
    logger: resolved.logger,
  });
  const richInteractionRenderer = createRichInteractionRenderer({
    findBoundChannel,
    asRichInteractionSurface: (channel) =>
      asRichInteractionSurface(channel as BoundChannel),
    sendMessage: (jid, text, options) =>
      sendMessage(jid, text, {
        durability: 'best_effort',
        messageOptions: options,
      }),
    logger: resolved.logger,
  });
  const sendProgressUpdate = createChannelProgressSender({
    findBoundChannel,
    messageActionRouter,
    logger: resolved.logger,
  });
  // prettier-ignore
  const persistenceHandlers = createChannelPersistenceHandlers({ app, resolved, ops, runtimeSettings: () => currentRuntimeSettings, addReaction: liveUx.addReaction });
  const durableInbound = createChannelInboundWiring({
    appId: resolved.appId,
    accounts: () => currentRuntimeSettings.providerAccounts,
    providerForJid,
    repository: () => getRuntimeStorage().repositories.inboundEvents,
    processMessage: persistenceHandlers.inboundPersistence.onMessage,
    warn: (context, message) => resolved.logger.warn(context, message),
    unpack: resolved.inboundUnpack,
    persistence: persistenceHandlers.inboundPersistence,
  });
  const channelOpts = {
    ...persistenceHandlers,
    onMessage: (...args: Parameters<typeof durableInbound.onMessage>) =>
      durableInbound.onMessage(...args).then(() => undefined),
    conversationRoutes: () => app.getConversationRoutes(),
    runtimeSettings: () => currentRuntimeSettings,
    runtimeLease: { tryAcquire: tryAcquireRuntimeAdvisoryLease },
    distrustHistoryCoverage: historyDistrust.distrust,
    setHistoryCoverageInboundActive: historyDistrust.setInboundActive,
    onMessageAttachmentsDeleted: createChannelAttachmentDeletionHandler(
      resolved.appId,
      () =>
        resolved.messageAttachments ??
        getRuntimeStorage().repositories.messageAttachments,
      { warn: (context, message) => resolved.logger.warn(context, message) },
    ),
    // prettier-ignore
    get runtimeSecrets() { return resolved.runtimeSecrets; },
    isControlApproverAllowed,
    onMessageAction: messageActionRouter.handle,
  };
  async function connectEnabledChannels(
    runtimeSettings: RuntimeSettings,
    options?: { providerInbound?: boolean },
  ): Promise<void> {
    currentRuntimeSettings = runtimeSettings;
    providerInbound = options?.providerInbound;
    await connectEnabledProviderAccountChannels({
      providers: resolved.providerIds,
      appId: resolved.appId,
      runtimeSettings,
      channelOpts,
      providerInbound: options?.providerInbound,
      connectedChannels,
      connectedChannelLeases,
      inboundLeasePrefix: PROVIDER_INBOUND_LEASE_PREFIX,
      logger: resolved.logger,
      onDurableInboundConnected: durableInbound.track,
      bindInboundConnection: durableInbound.bind,
    });
  }
  const describeDestinationJid = (jid: string) =>
    routeProviderAccount.describeProviderDestination(
      providerForJid(jid),
      resolved.appId,
    );
  const hasChannel = (jid: string, options?: { providerAccountId?: string }) =>
    findBoundChannel(jid, options?.providerAccountId) !== undefined;
  async function sendMessage(
    jid: string,
    rawText: string,
    options: {
      durability: 'required' | 'best_effort';
      throwOnMissing?: boolean;
      messageOptions?: MessageSendOptions;
    },
  ): Promise<void> {
    await sendProviderMessageInternal(jid, rawText, {
      ...options,
      projectPendingMessage: true,
    });
  }
  async function sendProviderMessage(
    jid: string,
    rawText: string,
    options: {
      permit: RecoveryDispatchPermit;
      throwOnMissing?: boolean;
      messageOptions?: MessageSendOptions;
    },
  ): Promise<MessageDeliveryResult | undefined> {
    assertRecoveryDispatchPermit(options.permit, {
      jid,
      rawText,
      threadId: options.messageOptions?.threadId,
    });
    return sendProviderMessageInternal(jid, rawText, {
      durability: 'best_effort',
      ...options,
      projectPendingMessage: false,
    });
  }
  async function sendProviderMessageInternal(
    jid: string,
    rawText: string,
    options: {
      durability: 'required' | 'best_effort';
      throwOnMissing?: boolean;
      messageOptions?: MessageSendOptions;
      projectPendingMessage: boolean;
    },
  ): Promise<MessageDeliveryResult | undefined> {
    const { providerAccountId, requireProviderReceipt, threadId, agentId } =
      options.messageOptions ?? {};
    const channel = requireProviderReceipt
      ? findBoundChannel(jid, providerAccountId)
      : findBoundChannelForRequest(jid, providerAccountId, {
          threadId,
          agentId,
        });
    if (!channel || (requireProviderReceipt && !channel.isConnected())) {
      if (options.throwOnMissing) {
        throw new Error(`No channel for JID: ${jid}`);
      }
      resolved.logger.warn({ jid }, 'No channel owns JID, cannot send message');
      return;
    }
    const projection = createConversationOutboundProjection({
      rawText,
      channelName: channel.name,
      preserveText: requireProviderReceipt,
      providerId: providerForJid(jid)?.id ?? channel.name,
      conversationJid: jid,
      ...options.messageOptions,
      providerAccountId:
        options.messageOptions?.providerAccountId ??
        connectedChannels.find(
          (bound) => bound.channel === channel && bound.channel.ownsJid(jid),
        )?.providerAccountId,
      appId: resolved.appId,
      publishRuntimeEvent: resolved.publishRuntimeEvent,
      logger: resolved.logger,
    });
    if (!projection) return;
    const {
      formatted,
      provider,
      baseMessage,
      publishEvent: publishConversationOutboundEvent,
    } = projection;
    let durableAttempt:
      | Awaited<ReturnType<DurableOutboundAttemptFactory>>
      | undefined;
    if (options.durability === 'required') {
      if (!durableOutboundAttemptFactory) {
        throw new Error(
          `Durable outbound delivery is required before sending to ${jid}, but outbound delivery storage is unavailable.`,
        );
      }
      try {
        durableAttempt = await durableOutboundAttemptFactory({
          appId: resolved.appId,
          runId: options.messageOptions?.runId,
          chatJid: jid,
          threadId: options.messageOptions?.threadId,
          providerAccountId: baseMessage.providerAccountId,
          sourceMessageId: baseMessage.id,
          provider,
          canonicalText: formatted,
        });
      } catch (err) {
        throw new Error(
          `Failed to initialize durable outbound delivery before sending to ${jid}; refusing provider send.`,
          { cause: err },
        );
      }
    }
    const outboundOps = optionalOps();
    try {
      if (options.projectPendingMessage) {
        await outboundOps?.storeMessage({
          ...baseMessage,
          delivery_status: 'pending',
        });
      }
    } catch (err) {
      resolved.logger.warn(
        { err, jid },
        'Outbound pending message-row projection persistence failed; continuing with provider send',
      );
    }

    let result: MessageDeliveryResult | undefined;
    try {
      // Working notes and steps are saved for Gantry only; adapters never see them.
      const adapterOptions = options.messageOptions
        ? withoutWorkingRecord(options.messageOptions)
        : undefined;
      const delivery = adapterOptions
        ? await channel.sendMessage(jid, formatted, adapterOptions)
        : await channel.sendMessage(jid, formatted);
      result = delivery as MessageDeliveryResult | undefined;
      if (requireProviderReceipt && !result?.externalMessageId?.trim())
        throw new Error('Provider did not confirm the notification.');
    } catch (err) {
      const providerPartial = isPartialMessageDeliveryError(err);
      const partial = requireProviderReceipt || providerPartial;
      const partialMetadata =
        !requireProviderReceipt && providerPartial
          ? getPartialMessageDeliveryMetadata(err)
          : undefined;
      const retryTail = partialMetadata?.retryTail;
      const sanitizedRetryTail = partial
        ? sanitizeRetryTailForCanonicalDestination(retryTail, jid)
        : undefined;
      let thrownError: unknown = err;
      if (options.durability === 'required' && durableAttempt) {
        try {
          if (partial) {
            await durableAttempt.settlePartiallyDelivered({
              partialAt: nowIso(),
              error:
                err instanceof Error
                  ? err.message
                  : 'Outbound provider send was partially delivered.',
              deliveredParts: partialMetadata?.deliveredParts,
              totalParts: partialMetadata?.totalParts,
              retryTail: sanitizedRetryTail,
            });
          } else {
            await durableAttempt.settleFailed({
              failedAt: nowIso(),
              error: sanitizeDeliveryError(err, provider),
            });
          }
        } catch (persistErr) {
          if (partial) {
            thrownError = new AmbiguousDurableDeliveryError({
              provider,
              conversationJid: jid,
              cause: persistErr,
              message:
                'Provider send ended in partial visibility but durable retry-tail persistence failed. Delivery may be incomplete and recovery is unavailable.',
            });
          } else {
            thrownError = new Error(
              'Provider send failed and durable failure-state persistence failed; recovery availability is unknown.',
              {
                cause: {
                  providerError: err,
                  persistenceError: persistErr,
                },
              },
            );
          }
        }
      } else if (
        partial &&
        sanitizedRetryTail &&
        options.durability === 'required' &&
        enqueueRetryTailRecovery
      ) {
        try {
          await enqueueRetryTailRecovery({
            appId: resolved.appId,
            chatJid: jid,
            threadId: options.messageOptions?.threadId,
            providerAccountId: baseMessage.providerAccountId,
            sourceMessageId: baseMessage.id,
            provider,
            retryTail: sanitizedRetryTail,
          });
        } catch (enqueueErr) {
          resolved.logger.error(
            {
              err: enqueueErr,
              jid,
              provider,
              sourceMessageId: baseMessage.id,
            },
            'Failed to enqueue durable retry-tail recovery item',
          );
          thrownError = new AmbiguousDurableDeliveryError({
            provider,
            conversationJid: jid,
            cause: enqueueErr,
            message:
              'Provider send ended in partial visibility but retry-tail recovery enqueue failed. Delivery may be incomplete and recovery is unavailable.',
          });
        }
      }
      try {
        await persistBotMessage(
          outboundOps,
          {
            ...baseMessage,
            delivery_status: partial ? 'partially_sent' : 'failed',
            delivered_at: partial ? nowIso() : undefined,
            delivery_error: sanitizeDeliveryError(err, provider),
            delivery_retry_tail: sanitizedRetryTail,
          },
          [err],
        );
      } catch (persistErr) {
        resolved.logger.error(
          { err: persistErr, jid },
          'Failed to persist outbound delivery failure',
        );
      }
      await publishConversationOutboundEvent({
        deliveryStatus: partial ? 'partially_sent' : 'failed',
        error: sanitizeDeliveryError(err, provider),
      });
      throw thrownError;
    }
    try {
      await persistBotMessage(
        outboundOps,
        {
          ...baseMessage,
          delivery_status: 'sent',
          delivered_at: nowIso(),
        },
        [result],
      );
    } catch (err) {
      const ambiguousError =
        'Provider send succeeded but durable sent-status persistence failed. Delivery may already be visible and cannot be blindly retried.';
      resolved.logger.warn(
        {
          err,
          jid,
          provider,
          durability: options.durability,
          externalMessageId: result?.externalMessageId,
          externalMessageIds: result?.externalMessageIds,
          deliveryWarnings: result?.warnings,
        },
        options.durability === 'required'
          ? 'Provider send succeeded but outbound sent-status projection failed'
          : 'Provider send succeeded but outbound sent-status persistence failed',
      );
      if (options.durability === 'required') {
        try {
          await persistBotMessage(
            outboundOps,
            {
              ...baseMessage,
              delivery_status: 'partially_sent',
              delivered_at: nowIso(),
              delivery_error: ambiguousError,
            },
            [result],
          );
        } catch (ambiguousPersistErr) {
          resolved.logger.error(
            {
              err: ambiguousPersistErr,
              jid,
              provider,
              sourceMessageId: baseMessage.id,
            },
            'Failed to persist ambiguous durable outbound status after sent-status write failure',
          );
        }
      }
    }
    if (options.durability === 'required' && durableAttempt) {
      const ambiguousSentSettlementError =
        'Provider send succeeded but durable sent-status persistence failed. Delivery may already be visible and cannot be blindly retried.';
      try {
        await durableAttempt.settleSent({
          sentAt: nowIso(),
          providerMessageId: result?.externalMessageId,
          providerPayload: result,
        });
      } catch (err) {
        const partialAt = nowIso();
        try {
          await durableAttempt.settlePartiallyDelivered({
            partialAt,
            error: ambiguousSentSettlementError,
          });
        } catch (partialPersistErr) {
          resolved.logger.error(
            {
              err: partialPersistErr,
              settleSentError: err,
              jid,
              provider,
              sourceMessageId: baseMessage.id,
            },
            'Failed to persist ambiguous durable outbound state after sent settlement failure',
          );
          throw new AmbiguousDurableDeliveryError({
            provider,
            conversationJid: jid,
            cause: {
              settleSentError: err,
              settlePartiallyDeliveredError: partialPersistErr,
            },
            message:
              'Provider send succeeded but both sent and ambiguous partial durable settlements failed. Delivery may already be visible and cannot be blindly retried.',
            externalMessageId: result?.externalMessageId,
            externalMessageIds: result?.externalMessageIds,
          });
        }
        throw new AmbiguousDurableDeliveryError({
          provider,
          conversationJid: jid,
          cause: err,
          message: ambiguousSentSettlementError,
          externalMessageId: result?.externalMessageId,
          externalMessageIds: result?.externalMessageIds,
        });
      }
    }
    await publishConversationOutboundEvent({
      deliveryStatus: 'sent',
      externalMessageId: result?.externalMessageId,
    });
    return result;
  }
  async function sendStreamingChunk(
    jid: string,
    rawText: string,
    options?: StreamingChunkOptions,
  ): Promise<StreamingChunkResult> {
    const channel = findBoundChannel(jid, options?.providerAccountId);
    if (!channel) {
      resolved.logger.warn(
        { jid },
        'No channel owns JID, cannot stream message',
      );
      return false;
    }
    const provider = providerForJid(jid);
    if (provider?.canStreamToJid?.(jid) === false) return false;
    const text = stripInternalTagsPreserveWhitespace(rawText);
    if (!text && !options?.done) return false;
    const sink = asStreamingSink(channel);
    if (!sink) return false;
    return sink.sendStreamingChunk(jid, text, options);
  }
  let providerInbound: boolean | undefined;
  return {
    getRuntimeAppId: () => resolved.appId,
    normalizeProviderId,
    getHistoryCoverageDistrustEpoch: (id) => historyDistrust.readEpoch(id),
    // prettier-ignore
    setRuntimeSecrets: (provider) => { resolved.runtimeSecrets = provider; },
    describeDestinationJid,
    connectEnabledChannels,
    recoverInboundMessages: durableInbound.recover,
    hasConnectedChannels: () => connectedChannels.length > 0,
    hasChannel,
    ...liveUx,
    fetchHistoricalAttachment: (input) =>
      fetchHistoricalAttachmentFromChannel(input, findBoundChannel),
    getMessageAttachmentRepository: () =>
      getRuntimeStorage().repositories.messageAttachments,
    sendMessage,
    async sendNotification(notification, origin) {
      const provider = providerForJid('sl:');
      const sameProvider = providerIdForJid(origin.chatJid) === provider?.id;
      if (
        !provider ||
        origin.appId !== resolved.appId ||
        (sameProvider && !origin.providerAccountId)
      )
        return notificationLiveTurnRequired;
      return sendNotification({
        provider,
        notification,
        origin: {
          ...origin,
          originProviderAccountId: sameProvider
            ? (origin.providerAccountId as ProviderAccountId)
            : undefined,
        },
        repositories: getRuntimeStorage().repositories,
        sendConfirmedMessage: (jid, text, options) =>
          sendProviderMessageInternal(jid, text, {
            durability: 'required',
            projectPendingMessage: true,
            messageOptions: { ...options, requireProviderReceipt: true },
          }),
      });
    },
    sendProviderMessage,
    prepareProviderPermissionCardSend: (jid, rawText, options) =>
      prepareProviderPermissionCardSend({
        jid,
        rawText,
        ...options,
        findChannel: findBoundChannelForRequest,
      }),
    createRecoveryDispatchPermit,
    setRetryTailRecoveryEnqueue(enqueue) {
      enqueueRetryTailRecovery = enqueue;
    },
    setDurableOutboundAttemptFactory(factory) {
      durableOutboundAttemptFactory = factory;
    },
    setMessageActionHandler: messageActionRouter.set,
    setMemoryReviewMessageActionHandler:
      messageActionRouter.setMemoryReviewHandler,
    setMemoryForgetMessageActionHandler:
      messageActionRouter.setMemoryForgetHandler,
    setObserverFeedbackMessageActionHandler:
      messageActionRouter.setObserverFeedbackHandler,
    setBrainDreamReviewMessageActionHandler:
      messageActionRouter.setBrainDreamReviewHandler,
    sendStreamingChunk,
    resetStreaming: streamReset.resetStreaming,
    sendProgressUpdate,
    syncGroups: (force) => syncChannelGroups(connectedChannels, force),
    requestPermissionApproval,
    cancelPermissionApproval: requestPermissionApproval.cancel,
    requestUserAnswer: userQuestionResponder.requestUserAnswer,
    cancelUserQuestion: userQuestionResponder.cancelUserQuestion,
    renderAgentTodo: agentTodoRenderer,
    renderRichInteraction: richInteractionRenderer,
    executeContentCanvasAction: async (jid, action, options) => {
      const channel = findBoundChannel(jid, options?.providerAccountId);
      const surface = channel ? asContentCanvasSurface(channel) : undefined;
      if (!surface)
        throw new Error('No canvas adapter owns this conversation.');
      return surface.executeCanvasAction(jid, action);
    },
    hydrateConversationContext: (request) =>
      hydrateChannelConversationContext(
        request,
        findBoundChannel,
        providerIdForJid,
      ),
    finalizeAgentTodo: agentTodoRenderer.finalize,
    disconnectChannels: async () => {
      await durableInbound.drain();
      await disconnectAllChannels(connectedChannels, connectedChannelLeases);
      durableInbound.clear();
      userQuestionResponder.clear();
    },
    disconnectProviderAccounts: (ids) =>
      disconnectProviderAccountChannels({
        ids,
        connectedChannels,
        connectedChannelLeases,
        untrack: durableInbound.untrack,
        runtimeSettings: currentRuntimeSettings,
        reconnect: (settings) =>
          connectEnabledChannels(settings, { providerInbound }),
      }),
    isControlApproverAllowed: (input) => {
      const providerId = providerIdForJid(input.conversationJid, '');
      if (!providerId) return Promise.resolve(false);
      const context = resolveControlApproverContext({
        ...input,
        routes: app.getConversationRoutes(),
      });
      return context
        ? isControlApproverAllowed({ ...input, ...context, providerId })
        : Promise.resolve(false);
    },
    resolveControlApproverPrincipal,
  };
}

function withoutWorkingRecord(
  options: MessageSendOptions,
): MessageSendOptions {
  const {
    workingNotes: _workingNotes,
    workingSteps: _workingSteps,
    ...rest
  } = options;
  return rest;
}
