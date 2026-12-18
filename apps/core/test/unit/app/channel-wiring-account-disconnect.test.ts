import { expect, it } from 'vitest';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import { createChannelWiring } from '@core/app/bootstrap/channel-wiring.js';
import type { Provider } from '@core/channels/provider-registry.js';
import type { ChannelAdapter } from '@core/channels/channel-provider.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import type { SettingsReloadWatcherOptions } from '@core/runtime/settings-reload-watcher.js';
import { createFakeChannelRuntime } from '../../harness/fake-channel.js';

// Audit: real wiring and runtime app, with only the platform adapter faked.
// A stale account binding or lost shared inbound connection breaks this case.
// Closest bootstrap/channel-wiring.test.ts covers send routing, not account
// removal. New owner; no production seam. The shared case protects rebinding.
it("a deleted employee's open channel closes on the next settings change and its account can no longer send", async () => {
  for (const sharedInbound of [false, true]) {
    const adapters: Array<{
      id: string;
      opts: Parameters<Provider['create']>[0];
      channel: ChannelAdapter;
      disconnected: boolean;
      outbound: ReturnType<typeof createFakeChannelRuntime>['outbound'];
    }> = [];
    const provider: Provider = {
      id: 'slack',
      label: 'Slack',
      jidPrefix: 'sl:',
      folderPrefix: 'slack_',
      isGroupJid: () => true,
      formatting: 'mrkdwn',
      isEnabled: () => true,
      setup: { envKeys: [], describe: () => 'Slack', run: async () => {} },
      create: async (opts) => {
        let connected = false;
        const fake = createFakeChannelRuntime(() => true, {
          sendMessage: () => {
            if (!connected) throw new Error('Disconnected');
          },
        });
        const entry = {
          id: opts.providerAccountId!,
          opts,
          disconnected: false,
          outbound: fake.outbound,
          channel: {
            name: 'slack',
            ownsJid: () => true,
            isConnected: () => connected,
            connect: async () => {
              connected = true;
            },
            disconnect: async () => {
              connected = false;
              entry.disconnected = true;
            },
            sendMessage: fake.runtime.sendMessage,
          },
        };
        adapters.push(entry);
        return entry.channel;
      },
    };
    const settings = createDefaultRuntimeSettings();
    settings.providerAccounts = {
      sales: {
        provider: 'slack',
        agentId: 'sales',
        runtimeSecretRefs: { bot_token: 'env:SALES' },
      },
      support: {
        provider: 'slack',
        agentId: 'sales-support',
        runtimeSecretRefs: {
          bot_token: sharedInbound ? 'env:SALES' : 'env:SUPPORT',
        },
      },
    };
    const wiring = createChannelWiring(createRuntimeApp(), {
      providerIds: [provider],
      getTriggerPattern: () => /@gantry/,
    });
    const onSettingsApplied: SettingsReloadWatcherOptions['onSettingsApplied'] =
      async (previous, next) => {
        await wiring.disconnectProviderAccounts(
          Object.keys(previous.providerAccounts).filter(
            (id) => !next.providerAccounts[id],
          ),
        );
      };
    try {
      await wiring.connectEnabledChannels(settings);
      const sales = adapters.find((a) => a.id === 'sales')!;
      const support = adapters.find((a) => a.id === 'support')!;
      await sales.channel.sendMessage('sl:room', 'before deletion');
      expect(sales.outbound.map((m) => m.text)).toContain('before deletion');
      const next = {
        ...settings,
        providerAccounts: { support: settings.providerAccounts.support },
      };
      await onSettingsApplied(settings, next);
      expect(sales.disconnected).toBe(true);
      expect(wiring.hasChannel('sl:room', { providerAccountId: 'sales' })).toBe(
        false,
      );
      await expect(
        sales.channel.sendMessage('sl:room', 'after deletion'),
      ).rejects.toThrow('Disconnected');
      expect(support.disconnected).toBe(sharedInbound);
      const liveSupport = adapters.filter((a) => a.id === 'support').at(-1)!;
      expect(liveSupport.opts.inboundProviderAccountIds).toEqual(['support']);
      await liveSupport.channel.sendMessage('sl:room', 'still connected');
      expect(liveSupport.outbound.map((m) => m.text)).toContain(
        'still connected',
      );
    } finally {
      await wiring.disconnectChannels();
    }
  }
});
