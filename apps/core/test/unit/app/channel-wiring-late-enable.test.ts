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
it.each([undefined, false])(
  'a Slack provider and account added by settings after boot connect without a restart, keeping the boot inbound choice (%s), and connected ones are not reconnected',
  async (bootInbound) => {
    const created: string[] = [];
    const connectInbound: Array<boolean | undefined> = [];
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
          connect: async (connectOpts) => {
            connectInbound.push(connectOpts?.inbound);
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
      await wiring.connectEnabledChannels(boot, {
        providerInbound: bootInbound,
      });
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
      if (bootInbound === false) expect(connectInbound).toEqual([false]);
      expect(wiring.hasChannel('sl:room', { providerAccountId: 'first' })).toBe(
        true,
      );

      await onSettingsApplied(onboarded, structuredClone(onboarded));
      expect(created).toEqual(['first']);
    } finally {
      await wiring.disconnectChannels();
    }
  },
);
