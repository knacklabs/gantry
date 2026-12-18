import type {
  InboundConnectionScope,
  InboundEventCodec,
  InboundEventSaver,
  SlackReplay,
  InboundHeldDeleteScope,
} from '../domain/ports/inbound-events.js';
import { stableSha256Json } from '../shared/stable-hash.js';
import type { RuntimeLease } from '../domain/ports/runtime-lease.js';
import { agentIdForFolder } from '../domain/agent/agent-folder-id.js';
import type { logger } from '../infrastructure/logging/logger.js';
import {
  slackReplayProviderId,
  type ChannelAdapter,
  type ChannelOpts,
} from './channel-provider.js';
import {
  internalControlProviderAccountId,
  type Provider,
} from './provider-registry.js';

export interface BoundInboundConnection {
  connectionId: string;
  save: InboundEventSaver;
  slackReplay?: SlackReplay;
  markHeldDeleted(
    raw: Pick<InboundHeldDeleteScope, 'rawChannelId' | 'rawMessageIds'>,
  ): Promise<number>;
  start(codec: InboundEventCodec): void;
  shutdown(): Promise<void>;
}

interface ProviderAccountRuntimeSettings {
  providers?: Record<string, { enabled: boolean }>;
  providerAccounts: Record<
    string,
    {
      provider: string;
      agentId: string;
      status?: 'active' | 'disabled';
      runtimeSecretRefs?: Record<string, string>;
    }
  >;
  runtime: { deploymentMode?: string };
}

/** Own enabled-provider selection and the authenticated connections it publishes. */
export async function connectEnabledProviderAccountChannels(
  input: Omit<
    Parameters<typeof connectProviderAccountChannels>[0],
    'provider' | 'inboundEnabled' | 'runtimeSettings'
  > & {
    runtimeSettings: ProviderAccountRuntimeSettings & {
      runtime: { liveTurns: { enabled: boolean } };
    };
    providerInbound?: boolean;
    providers: readonly Provider[];
    onDurableInboundConnected: (providerAccountId: string) => void;
  },
): Promise<void> {
  const inboundEnabled =
    input.runtimeSettings.runtime.liveTurns.enabled &&
    (input.providerInbound ?? true);
  for (const provider of input.providers) {
    if (!provider.isEnabled(input.runtimeSettings)) {
      input.logger.info(
        { channel: provider.id },
        'Channel disabled in settings.yaml — skipping connect',
      );
      continue;
    }
    const previousLength = input.connectedChannels.length;
    await connectProviderAccountChannels({
      ...input,
      provider,
      inboundEnabled,
    });
    if (provider.durableInbound && inboundEnabled) {
      for (const bound of input.connectedChannels.slice(previousLength)) {
        if (bound.interactionCallbacks && !bound.channel.inboundCodec)
          input.onDurableInboundConnected(bound.providerAccountId);
      }
    }
  }
}

export interface BoundProviderAccountChannel {
  channel: ChannelAdapter;
  providerId: string;
  providerAccountId: string;
  inboundProviderAccountIds: string[];
  interactionCallbacks: boolean;
  agentId: string;
}

export async function connectProviderAccountChannels(input: {
  provider: Provider;
  appId: string;
  runtimeSettings: ProviderAccountRuntimeSettings;
  channelOpts: ChannelOpts;
  inboundEnabled: boolean;
  connectedChannels: BoundProviderAccountChannel[];
  connectedChannelLeases: Map<string, RuntimeLease>;
  inboundLeasePrefix: string;
  logger: Pick<typeof logger, 'info' | 'warn'>;
  bindInboundConnection?: (
    scope: InboundConnectionScope,
    accountIds: readonly string[],
  ) => BoundInboundConnection;
}): Promise<void> {
  const inboundKeyFor = (account: {
    runtimeSecretRefs?: Record<string, string>;
  }) => {
    const entries = Object.entries(account.runtimeSecretRefs ?? {}).sort(
      ([left], [right]) => left.localeCompare(right),
    );
    if (entries.length === 0) return undefined;
    return JSON.stringify([input.provider.id, entries]);
  };
  const accounts: Array<
    [
      string,
      {
        provider: string;
        agentId: string;
        status?: 'active' | 'disabled';
        runtimeSecretRefs?: Record<string, string>;
      },
    ]
  > = input.provider.internal
    ? [
        [
          internalControlProviderAccountId(input.appId),
          {
            provider: input.provider.id,
            agentId: 'main_agent',
            runtimeSecretRefs: {},
          },
        ],
      ]
    : Object.entries(input.runtimeSettings.providerAccounts).filter(
        ([, account]) =>
          account.provider === input.provider.id &&
          account.status !== 'disabled',
      );
  const inboundAccountIdsByKey = new Map<string, string[]>();
  for (const [providerAccountId, account] of accounts) {
    const inboundKey = inboundKeyFor(account);
    if (!inboundKey) continue;
    const accountIds = inboundAccountIdsByKey.get(inboundKey) ?? [];
    accountIds.push(providerAccountId);
    inboundAccountIdsByKey.set(inboundKey, accountIds);
  }
  const attemptedInboundKeys = new Set<string>();
  for (const [id, account] of accounts) {
    if (
      input.connectedChannels.some(
        (bound) => bound.providerAccountId === id && bound.interactionCallbacks,
      )
    ) {
      const key = inboundKeyFor(account);
      if (key) attemptedInboundKeys.add(key);
    }
  }
  if (accounts.length === 0) {
    input.logger.warn(
      { channel: input.provider.id },
      'Channel enabled but no active Provider Account is configured — skipping connect',
    );
    return;
  }
  for (const [providerAccountId, account] of accounts) {
    const existing = input.connectedChannels.find(
      (bound) => bound.providerAccountId === providerAccountId,
    );
    if (existing) {
      continue;
    }
    const agentId = agentIdForFolder(account.agentId);
    const inboundKey = inboundKeyFor(account);
    const inboundProviderAccountIds =
      inboundKey && inboundAccountIdsByKey.get(inboundKey)?.length
        ? inboundAccountIdsByKey.get(inboundKey)!
        : [providerAccountId];
    let providerInbound =
      input.inboundEnabled &&
      (!inboundKey || !attemptedInboundKeys.has(inboundKey));
    let providerInboundLease: RuntimeLease | undefined;
    if (providerInbound && input.provider.id === 'app') {
      providerInboundLease = await input.channelOpts.runtimeLease?.tryAcquire(
        `${input.inboundLeasePrefix}:${input.provider.id}:${providerAccountId}`,
      );
      providerInbound = providerInboundLease !== undefined;
    }
    const inboundConnectionId = stableSha256Json([
      input.provider.id,
      inboundKey ?? providerAccountId,
    ]);
    const inbound =
      input.provider.internal || !providerInbound
        ? undefined
        : input.bindInboundConnection?.(
            {
              appId: input.appId,
              providerId: input.provider.id,
              connectionId: inboundConnectionId,
            },
            inboundProviderAccountIds,
          );
    const channel = await input.provider.create({
      ...input.channelOpts,
      appId: input.appId,
      providerAccountId,
      inboundProviderAccountIds,
      inboundConnectionId,
      slackReplay:
        input.provider.id === slackReplayProviderId
          ? inbound?.slackReplay
          : undefined,
      saveInboundEvent: inbound?.save ?? input.channelOpts.saveInboundEvent,
      agentId,
      liveUxBindingGeneration: providerInboundLease
        ? () =>
            providerInboundLease?.isValid()
              ? providerInboundLease.generation
              : undefined
        : undefined,
      onChatMetadata: (
        conversationJid,
        timestamp,
        name,
        channel,
        isGroup,
        options,
      ) =>
        options?.providerAccountId &&
        options.providerAccountId !== providerAccountId
          ? input.channelOpts.onChatMetadata(
              conversationJid,
              timestamp,
              name,
              channel,
              isGroup,
              options,
            )
          : Promise.all(
              inboundProviderAccountIds.map((targetProviderAccountId) =>
                input.channelOpts.onChatMetadata(
                  conversationJid,
                  timestamp,
                  name,
                  channel,
                  isGroup,
                  {
                    ...options,
                    providerAccountId: targetProviderAccountId,
                  },
                ),
              ),
            ).then(() => undefined),
      onMessageAttachmentsDeleted: input.channelOpts.onMessageAttachmentsDeleted
        ? (event) => {
            const rawSource = event.rawSource && {
              rawChannelId: event.rawSource.channelId,
              rawMessageIds: [...new Set(event.rawSource.messageIds)].sort(),
            };
            return input.channelOpts.onMessageAttachmentsDeleted!({
              ...event,
              providerAccountIds: inboundProviderAccountIds,
              providerId: input.provider.id,
              inboundConnectionId,
              guardHeldMessages: rawSource
                ? async () => {
                    if (!inbound)
                      throw new Error('Saved inbound worker is not configured');
                    await inbound.markHeldDeleted(rawSource);
                  }
                : undefined,
            });
          }
        : undefined,
    });
    if (!channel) {
      if (
        input.provider.controlCapabilityFlags?.includes('runtime-placeholder')
      ) {
        throw new Error(
          `${input.provider.label} channel runtime transport is not implemented; this provider currently supports setup/discovery only. Disable providers.${input.provider.id}.enabled before starting the runtime.`,
        );
      }
      input.logger.warn(
        { channel: input.provider.id, providerAccountId },
        'Provider Account credentials missing — skipping channel connect',
      );
      continue;
    }
    if (inbound && providerInbound) {
      const disconnect = channel.disconnect.bind(channel);
      channel.disconnect = async () => {
        await inbound.shutdown();
        await disconnect();
      };
    }
    const hasHistoryCoverage =
      channel.hydrateConversationContext && input.provider.id !== 'telegram';

    let providerInboundLeaseLost: Error | undefined;
    let channelConnected = false;
    let leaseLossTeardown: Promise<void> | undefined;
    const disconnectAfterLeaseLoss = () =>
      (leaseLossTeardown ??= channel.disconnect().catch((disconnectErr) => {
        input.logger.warn(
          { err: disconnectErr, channel: input.provider.id, providerAccountId },
          'Failed to disconnect channel after provider account inbound lease loss',
        );
      }));
    if (providerInbound && inboundKey) attemptedInboundKeys.add(inboundKey);
    if (
      providerInbound &&
      input.provider.id !== 'app' &&
      input.runtimeSettings.runtime.deploymentMode === 'fleet'
    ) {
      providerInboundLease = await input.channelOpts.runtimeLease?.tryAcquire(
        `${input.inboundLeasePrefix}:${input.provider.id}:${providerAccountId}`,
      );
      providerInbound = providerInboundLease !== undefined;
      if (!providerInbound) {
        input.logger.info(
          { channel: input.provider.id, providerAccountId },
          'Provider Account inbound lease held by another worker; connecting channel outbound-only',
        );
      }
    }
    providerInboundLease?.onLost?.((err) => {
      if (providerInboundLeaseLost) return;
      providerInboundLeaseLost = err;
      if (hasHistoryCoverage) {
        input.channelOpts.setHistoryCoverageInboundActive?.(
          inboundProviderAccountIds,
          false,
        );
        input.channelOpts.distrustHistoryCoverage?.(inboundProviderAccountIds);
      }
      input.logger.warn(
        { err, channel: input.provider.id, providerAccountId },
        'Provider Account inbound lease lost; disconnecting channel',
      );
      if (channelConnected) return disconnectAfterLeaseLoss();
    });

    // onLost now replays synchronously, so a lease lost immediately after
    // acquisition is already known here. Don't start connecting inbound without
    // ownership — a slow or hanging connect would otherwise run unowned and could
    // process inbound events, which is exactly what failing closed is meant to stop.
    // Degrade to outbound-only rather than dropping the account, matching how
    // ordinary lease contention above behaves: losing inbound must not also cost the
    // ability to send.
    if (
      providerInboundLease &&
      (providerInboundLeaseLost || !providerInboundLease.isValid())
    ) {
      input.logger.warn(
        { channel: input.provider.id, providerAccountId },
        'Provider Account inbound lease lost before connect; connecting channel outbound-only',
      );
      await providerInboundLease.release();
      providerInboundLease = undefined;
      providerInbound = false;
    }

    try {
      if (hasHistoryCoverage) {
        if (providerInbound) {
          input.channelOpts.setHistoryCoverageInboundActive?.(
            inboundProviderAccountIds,
            false,
          );
        }
        input.channelOpts.distrustHistoryCoverage?.(inboundProviderAccountIds);
      }
      if (providerInbound && channel.inboundCodec) {
        if (!inbound) throw new Error('Saved inbound worker is not configured');
        const codec = channel.inboundCodec;
        inbound.start({
          boundAccountIds: inboundProviderAccountIds,
          classify: codec.classify.bind(codec),
          unpack: codec.unpack.bind(codec),
          readControl: codec.readControl.bind(codec),
        });
      }
      await channel.connect({
        inbound: providerInbound,
        interactionCallbacks: providerInbound,
      });
      channelConnected = true;
      if (hasHistoryCoverage) {
        if (
          providerInbound &&
          channel.reportsHistoryCoverageInboundLiveness !== true
        ) {
          const disconnect = channel.disconnect.bind(channel);
          let fallbackInboundActive = true;
          channel.disconnect = async () => {
            if (fallbackInboundActive) {
              fallbackInboundActive = false;
              input.channelOpts.setHistoryCoverageInboundActive?.(
                inboundProviderAccountIds,
                false,
              );
              input.channelOpts.distrustHistoryCoverage?.(
                inboundProviderAccountIds,
              );
            }
            await disconnect();
          };
          input.channelOpts.setHistoryCoverageInboundActive?.(
            inboundProviderAccountIds,
            true,
          );
        }
        input.channelOpts.distrustHistoryCoverage?.(inboundProviderAccountIds);
      }
      if (
        providerInboundLease &&
        (providerInboundLeaseLost || !providerInboundLease.isValid())
      ) {
        await disconnectAfterLeaseLoss();
        throw (
          providerInboundLeaseLost ??
          new Error(
            `Provider Account inbound lease became invalid during connect: ${input.provider.id}/${providerAccountId}`,
          )
        );
      }
      input.connectedChannels.push({
        channel,
        providerId: input.provider.id,
        providerAccountId,
        inboundProviderAccountIds,
        interactionCallbacks: providerInbound,
        agentId,
      });
    } catch (err) {
      // Publication happens after connect resolves, so a rejected connect is not in
      // connectedChannels and nothing else can clean it up. A multi-step connect can
      // already have started its inbound transport before failing (Slack starts the
      // app before auth.test), so disconnect explicitly rather than leaking it.
      // Route through the memoized lease-loss teardown so a connect that rejects
      // *because* the lease was lost disconnects once, not twice.
      await disconnectAfterLeaseLoss();
      await providerInboundLease?.release();
      throw err;
    }
    if (!providerInboundLease) continue;
    input.connectedChannelLeases.set(providerAccountId, providerInboundLease);
  }
}

/** Release removed accounts and shared inbound bindings before reconnecting survivors. */
export async function disconnectProviderAccountChannels<
  T extends ProviderAccountRuntimeSettings,
>({
  ids,
  connectedChannels,
  connectedChannelLeases,
  untrack,
  runtimeSettings,
  reconnect,
}: {
  ids: readonly string[];
  connectedChannels: BoundProviderAccountChannel[];
  connectedChannelLeases: Map<string, RuntimeLease>;
  untrack: (providerAccountId: string) => void;
  runtimeSettings: T | undefined;
  reconnect: (settings: T) => Promise<void>;
}): Promise<void> {
  if (ids.length === 0) return;
  const removed = new Set(ids);
  // A shared inbound adapter captured all account ids when it connected.
  // Rebuild that connection without deleted destinations, even if its owner stays.
  const affected = connectedChannels.filter(
    (bound) =>
      removed.has(bound.providerAccountId) ||
      (bound.interactionCallbacks &&
        bound.inboundProviderAccountIds.some((id) => removed.has(id))),
  );
  const rebind = new Set(
    affected.flatMap((bound) =>
      bound.interactionCallbacks ? bound.inboundProviderAccountIds : [],
    ),
  );
  for (const bound of [...connectedChannels]) {
    if (!affected.includes(bound) && !rebind.has(bound.providerAccountId))
      continue;
    await bound.channel.disconnect();
    connectedChannels.splice(connectedChannels.indexOf(bound), 1);
    await connectedChannelLeases.get(bound.providerAccountId)?.release();
    connectedChannelLeases.delete(bound.providerAccountId);
    untrack(bound.providerAccountId);
  }
  if (runtimeSettings) {
    const providerAccounts = Object.fromEntries(
      Object.entries(runtimeSettings.providerAccounts).filter(
        ([id]) => !removed.has(id),
      ),
    );
    await reconnect({ ...runtimeSettings, providerAccounts });
  }
}

export async function disconnectAllChannels(
  connectedChannels: BoundProviderAccountChannel[],
  connectedChannelLeases: Map<string, RuntimeLease>,
): Promise<void> {
  for (const bound of connectedChannels) {
    await bound.channel.disconnect();
  }
  for (const lease of connectedChannelLeases.values()) {
    await lease.release();
  }
  connectedChannels.length = 0;
  connectedChannelLeases.clear();
}
