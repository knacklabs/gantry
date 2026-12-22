import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { eq } from 'drizzle-orm';
import nock from 'nock';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import {
  outboundDeliveriesPostgres as deliveries,
  outboundDeliveryItemsPostgres as items,
  outboundDeliveryReceiptsPostgres as receipts,
} from '@core/adapters/storage/postgres/schema/outbound-delivery.js';
import { createChannelWiring } from '@core/app/bootstrap/channel-wiring.js';
import type { ChannelWiring } from '@core/app/bootstrap/channel-wiring-types.js';
import { createInlineCoreToolsForRun } from '@core/app/bootstrap/inline-agent-loop-tools.js';
import { resolveConversationRoute } from '@core/app/bootstrap/runtime-app-routes.js';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import {
  shutdownLiveTurnAuthority,
  startRuntimeServices,
  stopAsyncTaskRecoveryLoop,
  stopLiveAdmissionLoop,
  stopLiveTurnRecoveryLoop,
} from '@core/app/bootstrap/runtime-services.js';
import { AgentCapabilityAdministrationService } from '@core/application/agents/agent-capability-administration-service.js';
import { resolveAgentToolRuntimePolicy } from '@core/application/agents/agent-tool-runtime-rules.js';
import '@core/channels/register-builtins.js';
import { getProvider } from '@core/channels/provider-registry.js';
import { DATA_DIR } from '@core/config/index.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import type { ConversationId } from '@core/domain/conversation/conversation.js';
import type { ProviderAccountId } from '@core/domain/provider/provider.js';
import type { ConversationRoute } from '@core/domain/types.js';
import { runJob } from '@core/jobs/execution.js';
import { stopOutboundDeliveryRecoveryLoop } from '@core/jobs/outbound-delivery-recovery.js';
import { stopWorkerHeartbeat } from '@core/jobs/worker-identity.js';
import { stopIpcWatcher } from '@core/runtime/ipc.js';
import { setupPermissionRunRestriction } from '@core/runtime/agent-spawn-permission-run-restriction.js';
import { revokeIpcResponseSigningKey } from '@core/runtime/ipc-auth.js';
import { selectedGantryMcpToolNames } from '@core/shared/gantry-mcp-tool-surface.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';
import {
  formatMemoryToolResponse,
  formatMemoryWriteResponse,
} from '@core/runner/mcp/formatting.js';
import {
  evaluateNeutralToolPolicy,
  evaluateNeutralToolPreChecks,
} from '@core/runner/tool-gate-core.js';
import { runInlineAgent } from '@core/runtime/agent-inline.js';
import { nowIso } from '@core/shared/time/datetime.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const appId = 'default' as AppId;
const agentId = 'agent:main_agent' as AgentId;
const folder = 'main_agent';
const threadId = '1710000000.000001';
const receipt = '1710000001.000002';
const quiet = { info() {}, debug() {}, warn() {}, error() {}, fatal() {} };
const notify = { id: 'notifications.send', version: 'v1' };

async function runnerNotification(input: {
  lane: 'interactive' | 'autonomous';
  group: Parameters<typeof setupPermissionRunRestriction>[0];
  agentInput: Parameters<typeof setupPermissionRunRestriction>[1];
  toolNamesJson: string;
  forceMount?: boolean;
}) {
  const { group, agentInput } = input;
  const { ipcAuth, unregisterPermissionRunRestriction } =
    setupPermissionRunRestriction(group, agentInput, false);
  try {
    return await callRunnerNotification(input, ipcAuth);
  } finally {
    unregisterPermissionRunRestriction();
    revokeIpcResponseSigningKey(
      ipcAuth.responseKeyId,
      group.folder,
      agentInput.threadId,
    );
  }
}

async function callRunnerNotification(
  input: Parameters<typeof runnerNotification>[0],
  ipcAuth: ReturnType<typeof setupPermissionRunRestriction>['ipcAuth'],
) {
  vi.stubEnv('GANTRY_IPC_DIR', path.join(DATA_DIR, 'ipc', folder));
  vi.stubEnv('GANTRY_IPC_AUTH_TOKEN', ipcAuth.authToken);
  vi.stubEnv('GANTRY_IPC_RESPONSE_KEY_ID', ipcAuth.responseKeyId);
  vi.stubEnv('GANTRY_IPC_RESPONSE_VERIFY_KEY', ipcAuth.responseVerifyKey);
  vi.stubEnv('GANTRY_CHAT_JID', 'sl:C_ORIGIN');
  vi.stubEnv('GANTRY_THREAD_ID', input.agentInput.threadId);
  vi.stubEnv('GANTRY_WORKSPACE_KEY', folder);
  vi.stubEnv('GANTRY_PROVIDER_ACCOUNT_ID', 'primary');
  vi.stubEnv('GANTRY_APP_ID', appId);
  vi.stubEnv('GANTRY_AGENT_ID', agentId);
  vi.stubEnv('GANTRY_RUN_ID', input.agentInput.runId);
  vi.stubEnv('GANTRY_JOB_ID', '');
  vi.stubEnv('GANTRY_JOB_RUN_ID', '');
  vi.stubEnv('GANTRY_JOB_RUN_LEASE_TOKEN', '');
  vi.stubEnv('GANTRY_JOB_RUN_LEASE_FENCING_VERSION', '');
  vi.stubEnv('GANTRY_PERMISSION_LANE', input.lane);
  vi.stubEnv('GANTRY_MCP_TOOL_NAMES_JSON', input.toolNamesJson);
  vi.stubEnv('GANTRY_ADMIN_MCP_TOOLS_JSON', '[]');
  vi.stubEnv('GANTRY_NO_PERMISSION_TOOLS', '0');
  vi.stubEnv('GANTRY_AGENT_ACCESS_PRESET', 'full');
  vi.stubEnv('GANTRY_ASYNC_TASK_TOOLS_ENABLED', '0');

  vi.resetModules();
  const [{ createGantryMcpServer }, { registerMessagingTools }] =
    await Promise.all([
      import('@core/runner/mcp/server.js'),
      import('@core/runner/mcp/tools/messaging.js'),
    ]);

  async function connect(server: McpServer) {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'notification-test', version: '1' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  }

  let client = await connect(createGantryMcpServer());
  try {
    const advertised = (await client.listTools()).tools.some(
      ({ name }) => name === 'send_notification',
    );
    if (input.forceMount) {
      await client.close();
      const server = new McpServer({ name: 'notification-test', version: '1' });
      registerMessagingTools(server);
      client = await connect(server);
    }
    const rawResult = await client.callTool({
      name: 'send_notification',
      arguments: {
        destination: 'C0123456789',
        text: 'The release is ready.',
      },
    });
    return {
      advertised,
      isError: rawResult.isError === true,
      text: (rawResult.content as Array<{ text: string }>)[0]?.text,
    };
  } finally {
    await client.close();
  }
}

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'send notifications (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let app: ReturnType<typeof createRuntimeApp>;
    let wiring: ChannelWiring;
    const posts: Array<{
      authorization: unknown;
      body: Record<string, string>;
    }> = [];

    const readToolPolicy = () =>
      resolveAgentToolRuntimePolicy({
        repository: runtime.repositories.tools,
        appId,
        agentId,
        errorSubject: 'Notification test',
      });
    async function projectedToolNames(lane: 'interactive' | 'autonomous') {
      const { rules } = await readToolPolicy();
      return JSON.stringify(
        selectedGantryMcpToolNames(rules, {
          chatJid: 'sl:C_ORIGIN',
          permissionLane: lane,
        }),
      );
    }

    async function install(
      account: string,
      channel: string,
      title: string,
      active = true,
    ) {
      const providerAccountId = account as ProviderAccountId;
      const conversationId =
        `conversation:${account}:sl:${channel}` as ConversationId;
      const timestamp = nowIso();
      const { conversations, providerAccounts } = runtime.repositories;
      await conversations.saveConversation({
        id: conversationId,
        appId,
        providerAccountId,
        externalRef: { kind: 'conversation', value: channel },
        kind: 'channel',
        title,
        status: 'active',
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      await providerAccounts.saveConversationInstall({
        id: `install:${conversationId}` as never,
        appId,
        agentId,
        providerAccountId,
        conversationId,
        displayName: title,
        status: active ? 'active' : 'disabled',
        senderPolicy: 'provider_native',
        controlPolicy: 'conversation_approvers',
        memoryScope: 'conversation',
        memorySubject: { kind: 'conversation', appId, conversationId },
        permissionPolicyIds: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }

    const select = (enabled: boolean) =>
      new AgentCapabilityAdministrationService(
        runtime.repositories,
      ).replaceCapabilities({
        appId,
        agentId,
        capabilities: enabled ? [notify] : [],
      });

    async function createChatRun(
      conversationJid: string,
      providerAccountId?: string,
      threadId?: string,
    ) {
      const context = await runtime.ops.getAgentTurnContext({
        agentFolder: folder,
        executionProviderId: 'anthropic:claude-agent-sdk',
        conversationJid,
        providerAccountId,
        threadId,
        hydrateMemory: false,
      });
      if (!context) throw new Error('Missing agent session');
      const runId = await runtime.ops.createSessionAgentRun({
        agentSessionId: context.agentSessionId,
        executionProviderId: 'anthropic:claude-agent-sdk',
        cause: 'message',
      });
      if (!runId) throw new Error('Missing agent run');
      return runId;
    }

    async function turn(
      destination: string,
      text: string,
      origin: 'slack' | 'web' = 'slack',
      beforeCall?: () => Promise<unknown>,
    ) {
      const chatJid =
        origin === 'slack' ? 'sl:C_ORIGIN' : 'app:default:notifications';
      const thread = origin === 'slack' ? threadId : undefined;
      const account = origin === 'slack' ? 'primary' : undefined;
      const group = resolveConversationRoute(
        app.getConversationRoutes(),
        chatJid,
        thread,
        agentId,
        account,
      );
      if (!group) throw new Error(`Missing route for ${chatJid}`);
      const policy = await readToolPolicy();
      const runId = await createChatRun(
        chatJid,
        group.providerAccountId,
        thread,
      );
      let mounted = false;
      const output = await runInlineAgent(
        group,
        {
          appId,
          agentId,
          chatJid,
          workspaceFolder: folder,
          runId,
          runtime: 'inline',
          threadId: thread,
          prompt: 'Send a notification.',
          toolPolicyRules: policy.rules,
          semanticCapabilities: policy.semanticCapabilities,
        },
        vi.fn(),
        undefined,
        {
          correlationRunId: runId,
          credentialBroker: {
            getInjection: async () => ({
              env: {},
              applied: true,
              brokerProfile: 'gantry',
            }),
            healthCheck: async () => ({
              status: 'pass',
              message: 'Model test fixture',
            }),
            getCapabilities: () => ({
              profile: 'gantry',
              supportsAgentBinding: false,
              returnsRawSecrets: false,
            }),
          },
          runnerSandboxProvider: app.runnerSandboxProvider,
          inlineAgentLoopLane: async (lane) => {
            const tools = await createInlineCoreToolsForRun(lane, {
              schemaFactory: z,
              evaluateToolPreChecks: evaluateNeutralToolPreChecks,
              evaluateToolPolicy: evaluateNeutralToolPolicy,
              formatMemorySearchResponse: formatMemoryToolResponse,
              formatMemoryWriteResponse,
            });
            mounted = tools.tools.some(
              ({ name }) => name === 'send_notification',
            );
            await beforeCall?.();
            const result = await tools.execute('send_notification', {
              destination,
              text,
            });
            return { status: 'success', result: JSON.stringify(result) };
          },
        },
      );
      expect(output.status, output.error).toBe('success');
      return { mounted, result: JSON.parse(output.result!), runId };
    }

    const deliveryEvidence = (runId: string) =>
      runtime.service.db
        .select({
          destination: deliveries.conversationId,
          thread: deliveries.threadId,
          status: items.status,
          receipt: receipts.providerMessageId,
        })
        .from(deliveries)
        .innerJoin(items, eq(items.deliveryId, deliveries.id))
        .leftJoin(receipts, eq(receipts.itemId, items.id))
        .where(eq(deliveries.runId, runId));

    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'inline_notify',
      });
      _setRuntimeStorageForTest(runtime.storageRuntime);
      vi.stubEnv('NOTIFY_TEST_APP_TOKEN', 'xapp-test');
      const settings = createDefaultRuntimeSettings();
      settings.providers.slack = { enabled: true };
      settings.credentialBroker.mode = 'none';
      ensureConfiguredAgent(settings, {
        agentId: folder,
        agentName: 'Main',
        agentFolder: folder,
      });
      settings.agents[folder]!.defaultModel = 'haiku';
      const runtimeHome = process.env.GANTRY_HOME;
      if (!runtimeHome) throw new Error('Missing test runtime home');
      saveRuntimeSettings(runtimeHome, settings);
      for (const account of ['primary', 'other', 'offline']) {
        const timestamp = nowIso();
        await runtime.repositories.providerAccounts.saveProviderAccount({
          id: account as ProviderAccountId,
          appId,
          agentId,
          providerId: 'slack' as never,
          label: account,
          status: 'active',
          config: {},
          runtimeSecretRefs: {},
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        if (account === 'offline') continue;
        const variable = `NOTIFY_TEST_TOKEN_${account.toUpperCase()}`;
        vi.stubEnv(variable, `xoxb-${account}`);
        settings.providerAccounts[account] = {
          provider: 'slack',
          agentId: folder,
          label: account,
          runtimeSecretRefs: {
            bot_token: `env:${variable}`,
            app_token: 'env:NOTIFY_TEST_APP_TOKEN',
          },
        };
      }
      for (const [account, channel, title] of [
        ['primary', 'C_ORIGIN', 'origin'],
        ['primary', 'C_TARGET', 'release'],
        ['primary', 'C0123456789', 'runner-target'],
        ['primary', 'C_UNCONFIRMED', 'unconfirmed'],
        ['other', 'C_TARGET', 'release'],
        ['offline', 'C_OFFLINE', 'offline'],
        ['other', 'C_FOREIGN', 'other-workspace'],
      ])
        await install(account, channel, title);
      await install('primary', 'C_DISABLED', 'disabled', false);
      nock('https://slack.com')
        .persist()
        .post('/api/auth.test')
        .reply(200, { ok: true, user_id: 'U_BOT' })
        .post('/api/chat.postMessage')
        .reply(function (_path, body) {
          const message =
            typeof body === 'string'
              ? Object.fromEntries(new URLSearchParams(body))
              : (body as Record<string, string>);
          posts.push({
            authorization: this.req.headers.authorization,
            body: message,
          });
          const channel = message.channel;
          return [
            200,
            channel === 'C_UNCONFIRMED'
              ? { ok: true }
              : { ok: true, ts: receipt },
          ];
        });
      app = createRuntimeApp({
        opsRepository: runtime.ops,
        runAgent: (group, input, onProcess, onOutput, options) =>
          runInlineAgent(group, input, onProcess, onOutput, options ?? {}),
      });
      const origin: ConversationRoute = {
        name: 'Origin',
        folder,
        agentId,
        trigger: '@Gantry',
        added_at: nowIso(),
        conversationKind: 'channel',
        agentConfig: { model: 'opus' },
      };
      await app.registerGroup('sl:C_ORIGIN', {
        ...origin,
        providerAccountId: 'primary',
      });
      await app.registerGroup('sl:C0123456789', {
        ...origin,
        name: 'runner-target',
        providerAccountId: 'primary',
      });
      await app.registerGroup('app:default:notifications', origin);
      wiring = createChannelWiring(app, {
        getTriggerPattern: () => /@Gantry/,
        providerIds: [getProvider('slack')!],
        opsRepository: runtime.ops,
        logger: quiet,
      });
      await wiring.connectEnabledChannels(settings, { providerInbound: false });
      await startRuntimeServices(
        {
          app,
          channelWiring: wiring,
          processRole: 'live-worker',
          jobExecution: false,
        },
        {
          opsRepository: runtime.ops,
          getToolRepository: () => runtime.repositories.tools,
          getAgentRepository: () => runtime.repositories.agents,
          getOutboundDeliveryRepository: () =>
            runtime.repositories.outboundDeliveries,
          getWorkerCoordinationRepository: () =>
            runtime.repositories.workerCoordination,
          getLiveTurnRepository: () => runtime.repositories.liveTurns,
          writeGroupsSnapshot: async () => {},
          logger: quiet,
        },
      );
    });

    afterAll(async () => {
      await stopLiveAdmissionLoop(5_000);
      stopLiveTurnRecoveryLoop();
      stopAsyncTaskRecoveryLoop();
      stopIpcWatcher();
      stopOutboundDeliveryRecoveryLoop();
      shutdownLiveTurnAuthority();
      stopWorkerHeartbeat();
      await wiring?.disconnectChannels();
      await app?.queue.shutdown(500);
      nock.cleanAll();
      vi.unstubAllEnvs();
      await runtime?.cleanup();
    });

    it('posts by channel name and returns Slack confirmation', async () => {
      const denied = await turn('release', 'Ready');
      expect(denied.mounted).toBe(false);
      expect(denied.result.error.message).toMatch(
        /notifications aren.t available yet/i,
      );
      expect(posts).toHaveLength(0);

      await select(true);
      const sent = await turn(' #release ', ' Ready ');
      expect(sent.mounted).toBe(true);
      expect(sent.result.content[0].text).toContain(`#release (C_TARGET)`);
      expect(sent.result.content[0].text).toContain(receipt);
      expect(posts).toEqual([
        {
          authorization: 'Bearer xoxb-primary',
          body: { channel: 'C_TARGET', text: 'Ready' },
        },
      ]);
      expect(await deliveryEvidence(sent.runId)).toEqual([
        {
          destination: 'conversation:primary:sl:C_TARGET',
          thread: null,
          status: 'sent',
          receipt,
        },
      ]);

      const revoked = await turn('release', 'Do not post', 'slack', () =>
        select(false),
      );
      expect(revoked.mounted).toBe(true);
      expect(revoked.result.error.message).toMatch(
        /notifications aren.t available yet/i,
      );
      expect(posts).toHaveLength(1);

      await select(true);
      const unconfirmed = await turn('unconfirmed', 'Check the channel');
      expect(unconfirmed.result.error).toMatchObject({
        isRetryable: false,
        message: expect.stringMatching(/check the channel before retrying/i),
      });
      expect(
        posts.filter(({ body }) => body.channel === 'C_UNCONFIRMED'),
      ).toHaveLength(1);
      expect(await deliveryEvidence(unconfirmed.runId)).toEqual([
        {
          destination: 'conversation:primary:sl:C_UNCONFIRMED',
          thread: null,
          status: 'partially_delivered',
          receipt: null,
        },
      ]);
    });

    it('posts by channel ID through the runner and returns Slack confirmation', async () => {
      await select(true);
      const group = { folder, providerAccountId: 'primary' };
      const runId = await createChatRun('sl:C_ORIGIN', 'primary', threadId);
      const result = await runnerNotification({
        group,
        agentInput: {
          appId,
          agentId,
          chatJid: 'sl:C_ORIGIN',
          threadId,
          isScheduledJob: false,
          runId,
        },
        lane: 'interactive',
        toolNamesJson: await projectedToolNames('interactive'),
      });

      expect(result.advertised).toBe(true);
      expect(result.isError, result.text).toBe(false);
      expect(result.text).toContain('C0123456789');
      expect(result.text).toContain(receipt);
      expect(posts).toContainEqual({
        authorization: 'Bearer xoxb-primary',
        body: { channel: 'C0123456789', text: 'The release is ready.' },
      });
      expect(await deliveryEvidence(runId)).toEqual([
        {
          destination: 'conversation:primary:sl:C0123456789',
          thread: null,
          status: 'sent',
          receipt,
        },
      ]);
    });

    it('keeps scheduled completion on its stored route', async () => {
      const jobId = 'scheduled-notification-route';
      const storedThreadId = '1710000000.000009';
      const resultText = 'The scheduled report is ready.';
      const postCountBefore = posts.length;
      await select(true);
      const toolNamesJson = await projectedToolNames('autonomous');
      let attempted: Awaited<ReturnType<typeof runnerNotification>> | undefined;

      await runtime.ops.upsertJob({
        id: jobId,
        name: 'Scheduled report',
        prompt: 'Prepare the report.',
        schedule_type: 'interval',
        schedule_value: '3600000',
        status: 'active',
        next_run: nowIso(),
        workspace_key: folder,
        created_by: 'human',
        execution_context: {
          conversationJid: 'sl:C_ORIGIN',
          threadId,
          workspaceKey: folder,
          providerAccountId: 'primary',
        },
        notification_routes: [
          {
            conversationJid: 'sl:C0123456789',
            threadId: storedThreadId,
            providerAccountId: 'primary',
            label: 'Release',
          },
        ],
      });
      const job = await runtime.ops.getJobById(jobId);
      if (!job) throw new Error('Missing scheduled notification job');

      await runJob(
        job,
        {
          conversationRoutes: () => app.getConversationRoutes(),
          opsRepository: runtime.ops,
          queue: app.queue,
          onProcess: () => {},
          sendMessage: (jid, text, messageOptions) =>
            wiring.sendMessage(jid, text, {
              durability: 'required',
              throwOnMissing: true,
              messageOptions,
            }),
          runnerSandboxProvider: app.runnerSandboxProvider,
          runAgent: async (group, input) => {
            // Bypass the runner's tool visibility to exercise the host check.
            attempted = await runnerNotification({
              group,
              agentInput: input,
              lane: 'autonomous',
              toolNamesJson,
              forceMount: true,
            });
            return { status: 'success', result: resultText };
          },
        },
        makeAgentThreadQueueKey('sl:C_ORIGIN', agentId, undefined, 'primary'),
      );

      expect(attempted?.advertised).toBe(false);
      expect(attempted?.isError, attempted?.text).toBe(true);
      expect(attempted?.text).toContain(
        'only available from an authorized live chat turn',
      );

      expect(posts.slice(postCountBefore)).toEqual([
        {
          authorization: 'Bearer xoxb-primary',
          body: expect.objectContaining({
            channel: 'C0123456789',
            thread_ts: storedThreadId,
            text: expect.stringContaining(resultText),
          }),
        },
      ]);
    });

    it('rejects unavailable and ambiguous destinations without posting', async () => {
      await select(true);
      const before = posts.length;
      for (const [destination, origin, guidance] of [
        ['missing', 'slack', /where you are installed/i],
        ['releas', 'slack', /where you are installed/i],
        ['disabled', 'slack', /where you are installed/i],
        ['other-workspace', 'slack', /where you are installed/i],
        ['offline', 'web', /unavailable/i],
        ['release', 'web', /Slack channel ID/i],
        ['C_TARGET', 'web', /unique eligible destination/i],
      ] as const) {
        const rejected = await turn(destination, 'Do not post', origin);
        expect(rejected.result.error.message).toMatch(guidance);
      }
      expect(posts).toHaveLength(before);
    });
  },
);
