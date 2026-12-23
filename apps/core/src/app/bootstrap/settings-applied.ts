import type { SettingsReloadWatcherOptions } from '../../runtime/settings-reload-watcher.js';
import type { ChannelWiring } from './channel-wiring-types.js';
import { stableSha256Json } from '../../shared/stable-hash.js';
import { logger } from '../../infrastructure/logging/logger.js';
import { sweepDeletedEmployeeBrowserProfiles } from '../../runtime/browser-profiles.js';

type RuntimeSettings = Parameters<
  NonNullable<SettingsReloadWatcherOptions['onSettingsApplied']>
>[0];
const channelSettingsKey = (settings: RuntimeSettings) =>
  stableSha256Json([settings.providers, settings.providerAccounts]);
const channelSettingsChanged = (
  previous: RuntimeSettings,
  next: RuntimeSettings,
) => channelSettingsKey(previous) !== channelSettingsKey(next);

export function createSettingsAppliedHandler(
  channelWiring: Pick<
    ChannelWiring,
    'disconnectProviderAccounts' | 'connectEnabledChannels'
  >,
  profileCleanup: Omit<
    Parameters<typeof sweepDeletedEmployeeBrowserProfiles>[0],
    'currentAgentFolders'
  >,
): NonNullable<SettingsReloadWatcherOptions['onSettingsApplied']> {
  return async (previous, next) => {
    const removedAccounts = Object.keys(previous.providerAccounts).filter(
      (id) => !(id in next.providerAccounts),
    );
    await channelWiring.disconnectProviderAccounts(removedAccounts);
    // Onboarding enables a provider and adds its account after boot; connect it
    // now so the first employee answers without a restart. Other settings
    // changes leave channels alone. A failed connect (for example a bad token)
    // is logged and retried the next time providers or accounts change.
    if (channelSettingsChanged(previous, next)) {
      try {
        await channelWiring.connectEnabledChannels(next);
      } catch (err) {
        logger.warn({ err }, 'Connecting newly enabled channels failed');
      }
    }
    // A worker can miss deletion and recreation revisions for the same folder.
    // Persisted events, rather than a folder-set difference, own cleanup.
    await sweepDeletedEmployeeBrowserProfiles({
      ...profileCleanup,
      currentAgentFolders: Object.keys(next.agents),
    });
  };
}
