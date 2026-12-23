import type { SettingsReloadWatcherOptions } from '../../runtime/settings-reload-watcher.js';
import type { ChannelWiring } from './channel-wiring-types.js';
import { logger } from '../../infrastructure/logging/logger.js';
import { sweepDeletedEmployeeBrowserProfiles } from '../../runtime/browser-profiles.js';

export function createSettingsAppliedHandler(
  channelWiring: Pick<
    ChannelWiring,
    'disconnectProviderAccounts' | 'connectNewProviderAccounts'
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
    // now so the first employee answers without a restart. A failed connect
    // (for example a bad token) is logged and retried on the next settings change.
    try {
      await channelWiring.connectNewProviderAccounts(next);
    } catch (err) {
      logger.warn({ err }, 'Connecting newly enabled channels failed');
    }
    // A worker can miss deletion and recreation revisions for the same folder.
    // Persisted events, rather than a folder-set difference, own cleanup.
    await sweepDeletedEmployeeBrowserProfiles({
      ...profileCleanup,
      currentAgentFolders: Object.keys(next.agents),
    });
  };
}
