import '@core/channels/register-builtins.js';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { expect, vi } from 'vitest';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { DEFAULT_AGENT_ID } from '@core/adapters/storage/postgres/seeds.js';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import { createChannelInboundUnpackWiring } from '@core/app/bootstrap/inbound-unpack-wiring.js';
import type { ChannelOpts } from '@core/channels/channel-provider.js';
import {
  connectProviderAccountChannels,
  type BoundProviderAccountChannel,
} from '@core/channels/provider-account-channel-connect.js';
import { getProvider } from '@core/channels/provider-registry.js';
import { SlackChannel } from '@core/channels/slack/channel-adapter.js';
import {
  getTriggerPattern,
  RUNTIME_SETTINGS_PATH,
} from '@core/config/index.js';
import type { AppId } from '@core/domain/app/app.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type {
  ProviderAccountId,
  ProviderId,
} from '@core/domain/provider/provider.js';
import { logger } from '@core/infrastructure/logging/logger.js';
import { createInboundPersistence } from '@core/runtime/inbound-persistence.js';
import { processLiveAdmissionWorkItem } from '@core/runtime/message-loop.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';
import { createFakeChannelRuntime } from './fake-channel.js';
import { createPostgresIntegrationRuntime } from './postgres-integration-runtime.js';

let socket: EventEmitter;
vi.mock('@slack/bolt', () => ({
  SocketModeReceiver: class {
    client = new EventEmitter().on('slack_event', () => {});
  },
  App: class {
    constructor(private options: { receiver: { client: EventEmitter } }) {}
    async start() {
      socket = this.options.receiver.client;
      socket.emit('connected');
    }
    async stop() {
      this.options.receiver.client.removeAllListeners();
    }
    event() {}
    action() {}
    view() {}
    error() {}
    shortcut() {}
    client = {
      auth: { test: async () => ({ user_id: 'UBOT' }) },
      users: {
        info: async () => ({ user: { profile: { display_name: 'Reader' } } }),
      },
      conversations: { info: async () => ({ channel: { name: 'ops' } }) },
    };
  },
}));

export const root = '1700000000.001234';

export async function createSlackReplayRuntime(
  mode: 'shared' | 'restart' | 'policy' = 'shared',
  existing?: Awaited<ReturnType<typeof createPostgresIntegrationRuntime>>,
) {
  const db =
    existing ??
    (await createPostgresIntegrationRuntime({
      schemaPrefix: 'slack_replay',
    }));
  _setRuntimeStorageForTest(db.storageRuntime);
  const accounts = mode === 'policy' ? ['first'] : ['first', 'second'];
  const settings = fs.readFileSync(RUNTIME_SETTINGS_PATH, 'utf8');
  const appId = 'default' as AppId;
  const calls: Array<{ account?: string; prompt: string }> = [];
  const app = createRuntimeApp({
    opsRepository: db.ops,
    ensureCredentialBinding: async () => ({ created: false }),
    runAgent: async (group, input, _process, onOutput) => {
      calls.push({ account: group.providerAccountId, prompt: input.prompt });
      const output = { status: 'success' as const, result: 'Delivered' };
      await onOutput?.(output);
      return output;
    },
  });
  const { runtime } = createFakeChannelRuntime(() => true);
  app.setChannelRuntime({
    ...runtime,
    sendStreamingChunk: async (...args) =>
      (await runtime.sendStreamingChunk(...args)) ?? false,
  });
  const persistence = createInboundPersistence({
    appId,
    getConversationRoutes: app.getConversationRoutes,
    getTriggerPattern,
    logger,
    repository: () => db.ops,
  });
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected inbox bypass');
  };
  const wiring = createChannelInboundUnpackWiring(
    {
      repository: () => db.repositories.inboundEvents,
      worker: () => ({
        controlRepository: db.createInboundControlRepository(),
        handoff: unexpected,
        control: unexpected,
        reclaim: async () => {},
        warn: (text) => logger.warn(text),
      }),
    },
    persistence,
  );
  const connectedChannels: BoundProviderAccountChannel[] = [];
  const stop = async () => {
    try {
      await Promise.all(
        connectedChannels.map(({ channel }) => channel.disconnect()),
      );
    } finally {
      await wiring.shutdown();
      await app.queue.shutdown(0);
      if (mode === 'policy') fs.writeFileSync(RUNTIME_SETTINGS_PATH, settings);
    }
  };
  const close = async () => {
    try {
      await stop();
    } finally {
      await db.cleanup();
    }
  };
  try {
    if (mode === 'policy')
      fs.writeFileSync(
        RUNTIME_SETTINGS_PATH,
        settings +
          `
provider_accounts:
  first:
    agent: main_agent
    provider: slack
    label: Slack
    runtime_secret_refs: {}
conversations:
  ops:
    provider_account: first
    external_id: C2
    kind: channel
    display_name: Operations
    sender_policy:
      allow: ["U1"]
      mode: trigger
    control_approvers: []
    installed_agents:
      main_agent:
        provider_account: first
        added_at: "2026-01-01T00:00:00.000Z"
        trigger: "@Main"
        requires_trigger: true
agents:
  main_agent:
    name: Main
    access:
      sources:
        skills: []
        mcp_servers: []
        tools: []
      selections: []
`,
      );
    const now = new Date().toISOString();
    const runtimeSecretRefs = {
      bot_token: 'env:SLACK_BOT_TOKEN',
      app_token: 'env:SLACK_APP_TOKEN',
    };
    for (const id of accounts) {
      await db.repositories.providerAccounts.saveProviderAccount({
        id: id as ProviderAccountId,
        appId,
        agentId: DEFAULT_AGENT_ID as AgentId,
        providerId: 'slack' as ProviderId,
        externalIdentityRef: { kind: 'provider_account', value: id },
        label: id,
        status: 'active',
        config: {},
        runtimeSecretRefs,
        createdAt: now,
        updatedAt: now,
      });
      const routes: [string, string | null][] = [['C1', null]];
      if (mode === 'restart' && id === 'first')
        routes.push(['D1', null], ['C1', root]);
      if (mode === 'policy') routes.push(['C2', null]);
      for (const [channel, thread] of routes)
        await app.registerGroup(
          makeAgentThreadQueueKey(
            'sl:' + channel,
            DEFAULT_AGENT_ID,
            thread,
            id,
          ),
          {
            name: 'Main',
            folder: 'main_agent',
            agentId: DEFAULT_AGENT_ID,
            providerAccountId: id,
            trigger: '@Main',
            added_at: now,
            requiresTrigger: mode === 'policy',
            conversationKind: channel === 'D1' ? 'dm' : 'channel',
          },
        );
    }
    let replay: ChannelOpts['slackReplay'];
    await connectProviderAccountChannels({
      provider: {
        ...getProvider('slack')!,
        create: async (opts) => {
          if (opts.slackReplay) replay = opts.slackReplay;
          return new SlackChannel('bot', 'app', opts);
        },
      },
      appId,
      runtimeSettings: {
        runtime: {},
        providerAccounts: Object.fromEntries(
          accounts.map((id) => [
            id,
            { provider: 'slack', agentId: 'main_agent', runtimeSecretRefs },
          ]),
        ),
      },
      channelOpts: {
        conversationRoutes: app.getConversationRoutes,
        onMessage: unexpected,
        onChatMetadata: (...args) => db.ops.storeChatMetadata(...args),
      },
      inboundEnabled: true,
      connectedChannels,
      connectedChannelLeases: new Map(),
      inboundLeasePrefix: 'replay',
      logger,
      bindInboundConnection: wiring.bind,
    });
    if (!replay) throw new Error('Missing bound Slack history intake');
    return {
      db,
      calls,
      replay,
      close,
      stop,
      socket,
      async live(event: object) {
        const ack = vi.fn();
        socket.emit('slack_event', { body: { event }, ack });
        await vi.waitFor(() => expect(ack).toHaveBeenCalledOnce());
      },
      async drain() {
        await wiring.recover();
        const items =
          await db.repositories.liveTurns.claimLiveAdmissionWorkItems({
            appId,
            workerInstanceId: 'replay',
            claimToken: randomUUID(),
            claimExpiresAt: new Date(Date.now() + 60000).toISOString(),
            limit: 100,
          });
        for (const item of items) {
          const result = await processLiveAdmissionWorkItem(
            {
              getConversationRoutes: app.getConversationRoutes,
              getTriggerPattern,
              hasChannel: runtime.hasChannel,
              setTyping: runtime.setTyping,
              sendProgressUpdate: runtime.sendProgressUpdate,
              queue: app.queue,
              opsRepository: db.ops,
            },
            item,
          );
          if (result === 'completed')
            await app.processGroupMessages(item.queueJid, {
              admissionAppId: appId,
            });
        }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
