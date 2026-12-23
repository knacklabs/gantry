import { expect, it, vi } from 'vitest';
import type { SettingsRevision } from '@core/domain/ports/fleet-capability-state.js';
import {
  settingsFromRevisionDocument,
  settingsToRevisionDocument,
} from '@core/config/settings/settings-revision-document.js';
import { SettingsRevisionListener } from '@core/runtime/settings-revision-listener.js';

// Edge: applying a revision writes settings.yaml and reloads state; here it only
// returns the revision's settings, as the real apply does.
vi.mock('@core/config/settings/settings-import-service.js', async (orig) => ({
  ...(await orig<object>()),
  applySettingsRevisionWithMcpFenceRecovery: async (input: {
    revision: SettingsRevision;
  }) => ({
    settings: settingsFromRevisionDocument(input.revision.settingsDocument),
    revision: input.revision.revision,
  }),
}));
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import { createChannelWiring } from '@core/app/bootstrap/channel-wiring.js';
import { createSettingsAppliedHandler } from '@core/app/bootstrap/settings-applied.js';
import type { Provider } from '@core/channels/provider-registry.js';
import type { AppId } from '@core/domain/types.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
} from '@core/config/settings/runtime-settings.js';

// Audit: real wiring and the real settings-applied handler; only the Slack
// adapter is faked. Closest test: channel-wiring-account-disconnect covers
// removal only. New case: enabling Slack and adding its account after boot.
it('a Slack provider and account added by settings after boot connect without a restart, and connected ones are not reconnected', async () => {
  const created: string[] = [];
  const provider: Provider = {
    id: 'slack',
    label: 'Slack',
    jidPrefix: 'sl:',
    folderPrefix: 'slack_',
    isGroupJid: () => true,
    formatting: 'mrkdwn',
    isEnabled: (s) => s.providers?.slack?.enabled === true,
    setup: { envKeys: [], describe: () => 'Slack', run: async () => {} },
    create: async (opts) => {
      created.push(opts.providerAccountId!);
      let connected = false;
      return {
        name: 'slack',
        ownsJid: () => true,
        isConnected: () => connected,
        connect: async () => {
          connected = true;
        },
        disconnect: async () => {
          connected = false;
        },
        sendMessage: async () => {},
      };
    },
  };
  const wiring = createChannelWiring(createRuntimeApp(), {
    providerIds: [provider],
    getTriggerPattern: () => /@gantry/,
  });
  const onSettingsApplied = createSettingsAppliedHandler(wiring, {
    appId: 'default' as AppId,
    events: { listRuntimeEvents: async () => [] },
    leases: { tryAcquire: async () => undefined } as never,
  });
  const boot = createDefaultRuntimeSettings();
  boot.providers = { ...boot.providers, slack: { enabled: false } } as never;
  ensureConfiguredAgent(boot, { agentId: 'first', agentName: 'First' });
  boot.providerAccounts = {};
  try {
    // Local trigger: onboarding appends a revision with no NOTIFY and no yaml
    // write; the local revision listener polls it and applies it.
    const rows: SettingsRevision[] = [];
    const listener = new SettingsRevisionListener({
      appId: 'default' as never,
      runtimeHome: '/tmp/gantry-late-enable',
      initialSettings: boot,
      onSettingsApplied,
      settingsRevisions: {
        appendSettingsRevision: async () => {
          throw new Error('unused');
        },
        getLatestSettingsRevision: async () => rows.at(-1) ?? null,
        getSettingsRevision: async () => null,
        listRecentSettingsRevisions: async () => rows,
      },
      leases: {
        tryAcquire: async () => ({ release: async () => {} }),
      } as never,
      ops: {} as never,
      repositories: {} as never,
      wakeupSource: { subscribe: () => () => {}, close: async () => {} },
      reloadRuntimeState: async () => {},
    });
    const append = (settings: typeof boot) =>
      rows.push({
        appId: 'default',
        revision: rows.length + 1,
        settingsDocument: settingsToRevisionDocument(settings),
        minReaderVersion: 1,
        createdBy: 'local-console:default',
        note: null,
        createdAt: new Date().toISOString(),
      });
    await wiring.connectEnabledChannels(boot);
    expect(wiring.hasConnectedChannels()).toBe(false);

    const onboarded = structuredClone(boot);
    onboarded.providers = {
      ...onboarded.providers,
      slack: { enabled: true },
    } as never;
    onboarded.providerAccounts = {
      first: {
        provider: 'slack',
        agentId: 'first',
        runtimeSecretRefs: { bot_token: 'env:FIRST' },
      },
    };
    append(onboarded);
    await listener.applyLatest();
    expect(created).toEqual(['first']);
    expect(wiring.hasChannel('sl:room', { providerAccountId: 'first' })).toBe(
      true,
    );

    append(structuredClone(onboarded));
    await listener.applyLatest();
    expect(created).toEqual(['first']);
  } finally {
    await wiring.disconnectChannels();
  }
});
