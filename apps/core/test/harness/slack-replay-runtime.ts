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
import { createQueueReactionLifecycle } from '@core/app/bootstrap/live-reaction-lifecycle.js';
import { createChannelWiringLiveUx } from '@core/app/bootstrap/channel-wiring-live-ux.js';
import { findProviderAccountBinding } from '@core/app/bootstrap/channel-wiring-route-provider-account.js';
import type { AgentOutput } from '@core/runtime/agent-spawn-types.js';
import { createInboundPersistence } from '@core/runtime/inbound-persistence.js';
import { processLiveAdmissionWorkItem } from '@core/runtime/message-loop.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';
import { createFakeChannelRuntime } from './fake-channel.js';
import { createPostgresIntegrationRuntime } from './postgres-integration-runtime.js';

let socket: EventEmitter;
let userLookupGate: Promise<void> | undefined;
let userLookupReached: (() => void) | undefined;
let slackApiCalls: SlackApiCall[] = [];
let slackApiCallHandler:
  | ((call: SlackApiCall) => Promise<unknown> | unknown)
  | undefined;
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
        info: async () => {
          userLookupReached?.();
          await userLookupGate;
          return { user: { profile: { display_name: 'Reader' } } };
        },
      },
      conversations: { info: async () => ({ channel: { name: 'ops' } }) },
      // Records generic Slack Web API calls, such as the thread status line.
      apiCall: async (method: string, args: Record<string, unknown>) => {
        const call = { method, args };
        slackApiCalls.push(call);
        return (await slackApiCallHandler?.(call)) ?? { ok: true };
      },
    };
  },
}));

export const root = '1700000000.001234';

export type SlackApiCall = { method: string; args: Record<string, unknown> };

export interface SlackReplayRuntimeOptions {
  /** Record Slack reaction calls and add reactions the way production does. */
  recordReactions?: boolean;
  /**
   * Route runtime typing to the real Slack adapter through the live-UX
   * dispatcher, record `apiCall`s, and register a DM route `D1`. Implies
   * `recordReactions`.
   */
  liveUx?: boolean;
  /** Runs inside the agent turn before it replies. */
  beforeReply?: () => Promise<void>;
  /** Hold every agent turn for this long (real time) before it replies. */
  turnHoldMs?: number;
  /** Emits the turn's frames in place of the default 'Delivered' reply. */
  agentTurn?: (emit: (output: AgentOutput) => Promise<void>) => Promise<void>;
  /** Replies stream, and each chunk gets a provider receipt. */
  streamReplies?: boolean;
}

export type SlackReactionCall = {
  method: string;
  channel: string | null;
  timestamp: string | null;
  name: string | null;
};

export type SlackReplayRuntime = Awaited<
  ReturnType<typeof createSlackReplayRuntime>
>;

export async function createSlackReplayRuntime(
  mode: 'shared' | 'restart' | 'policy' = 'shared',
  existing?: Awaited<ReturnType<typeof createPostgresIntegrationRuntime>>,
  options: SlackReplayRuntimeOptions = {},
) {
  slackApiCalls = [];
  slackApiCallHandler = undefined;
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
      if (options.turnHoldMs)
        await new Promise((resolve) => setTimeout(resolve, options.turnHoldMs));
      await options.beforeReply?.();
      if (options.agentTurn) {
        await options.agentTurn(async (frame) => {
          await onOutput?.(frame);
        });
        return { status: 'success' as const, result: null };
      }
      const output = { status: 'success' as const, result: 'Delivered' };
      await onOutput?.(output);
      return output;
    },
  });
  const recordReactions = Boolean(options.recordReactions || options.liveUx);
  let replyCount = 0;
  const {
    runtime: fakeRuntime,
    streaming,
    outbound,
  } = createFakeChannelRuntime(
    () => true,
    options.streamReplies
      ? {
          supportsStreaming: true,
          sendStreamingChunk: () => ({
            externalMessageIds: [`slack-reply-${(replyCount += 1)}`],
          }),
        }
      : {},
  );
  const connectedChannels: BoundProviderAccountChannel[] = [];
  const reactions: SlackReactionCall[] = [];
  const arrivals: Promise<void>[] = [];
  // The production live-UX dispatcher, bound to the channels connected below.
  const liveUx = createChannelWiringLiveUx({
    findBoundChannel: (jid, accountId) =>
      findProviderAccountBinding(connectedChannels, jid, accountId)?.channel,
    findBinding: (jid, accountId) => {
      const bound = findProviderAccountBinding(
        connectedChannels,
        jid,
        accountId,
      );
      return bound ? { channel: bound.channel, identity: bound } : undefined;
    },
    canStreamToJid: () => true,
    logger,
  });
  // With `liveUx`, runtime typing reaches the real Slack adapter.
  const runtime = {
    ...fakeRuntime,
    sendStreamingChunk: async (
      ...args: Parameters<typeof fakeRuntime.sendStreamingChunk>
    ) => (await fakeRuntime.sendStreamingChunk(...args)) ?? false,
    ...(options.liveUx ? { setTyping: liveUx.setTyping } : {}),
  };
  app.setChannelRuntime(runtime);
  const addReaction = recordReactions ? liveUx.addReaction : undefined;
  if (recordReactions)
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const params = new URLSearchParams(init.body as URLSearchParams);
      reactions.push({
        method: new URL(url).pathname.replace('/api/', ''),
        channel: params.get('channel'),
        timestamp: params.get('timestamp'),
        name: params.get('name'),
      });
      return Response.json({ ok: true });
    });
  const persistence = createInboundPersistence({
    appId,
    getConversationRoutes: app.getConversationRoutes,
    getTriggerPattern,
    logger,
    repository: () => db.ops,
    addReaction,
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
  const stop = async () => {
    try {
      await Promise.all(
        connectedChannels.map(({ channel }) => channel.disconnect()),
      );
    } finally {
      await wiring.shutdown();
      await app.queue.shutdown(0);
      if (mode === 'policy') fs.writeFileSync(RUNTIME_SETTINGS_PATH, settings);
      if (recordReactions) vi.unstubAllGlobals();
      userLookupGate = undefined;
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
      if (mode === 'policy' && options.liveUx) routes.push(['D1', null]);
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
            // A direct message never needs a mention.
            requiresTrigger: mode === 'policy' && channel !== 'D1',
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
        acknowledgeArrival: (arrival) => {
          const receipt = persistence.acknowledgeArrival(arrival);
          arrivals.push(receipt);
          return receipt;
        },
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
      reactions,
      /** Reply chunks and messages the runtime sent to the chat. */
      streaming,
      outbound,
      /** Every generic Slack Web API call the app made, in order. */
      apiCalls: slackApiCalls,
      /** Answer generic Slack Web API calls; a throw reaches the adapter. */
      onApiCall(handler: (call: SlackApiCall) => Promise<unknown> | unknown) {
        slackApiCallHandler = handler;
      },
      /** Wait for every early arrival receipt started so far. */
      async settleArrivals() {
        await new Promise((resolve) => setImmediate(resolve));
        await Promise.all(arrivals);
      },
      /** Make every Slack user lookup wait until `release` is called. */
      holdUserLookups() {
        let release!: () => void;
        userLookupGate = new Promise<void>((resolve) => (release = resolve));
        const reached = new Promise<void>(
          (resolve) => (userLookupReached = resolve),
        );
        return { reached, release };
      },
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
              // The same reaction setup a live turn gets in production.
              onFirstProgress: createQueueReactionLifecycle({
                queueJid: item.queueJid,
                addReaction,
              }).onFirstProgress,
            });
        }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
