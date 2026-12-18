import type { SettingsReloadWatcherOptions } from '../../runtime/settings-reload-watcher.js';
import type { ChannelWiring } from './channel-wiring-types.js';
import { sweepDeletedEmployeeBrowserProfiles } from '../../runtime/browser-profiles.js';

export function createSettingsAppliedHandler(
  channelWiring: Pick<ChannelWiring, 'disconnectProviderAccounts'>,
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
    // A worker can miss deletion and recreation revisions for the same folder.
    // Persisted events, rather than a folder-set difference, own cleanup.
    await sweepDeletedEmployeeBrowserProfiles({
      ...profileCleanup,
      currentAgentFolders: Object.keys(next.agents),
    });
  };
}
