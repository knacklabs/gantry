import { expect, it } from 'vitest';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import { createChannelWiring } from '@core/app/bootstrap/channel-wiring.js';
import { createSettingsAppliedHandler } from '@core/app/bootstrap/settings-applied.js';
import type { Provider } from '@core/channels/provider-registry.js';
import type { AppId } from '@core/domain/types.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';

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
  boot.providerAccounts = {};
  try {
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
    await onSettingsApplied(boot, onboarded);
    expect(created).toEqual(['first']);
    expect(wiring.hasChannel('sl:room', { providerAccountId: 'first' })).toBe(
      true,
    );

    await onSettingsApplied(onboarded, structuredClone(onboarded));
    expect(created).toEqual(['first']);
  } finally {
    await wiring.disconnectChannels();
  }
});
