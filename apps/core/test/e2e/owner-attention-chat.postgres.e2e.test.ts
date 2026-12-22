import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Telegram's Bot API is the only fake. It records every message and can be
// told to fail the send of an approval card (a message with buttons).
type InlineButton = { text: string; callback_data: string };
const telegram = vi.hoisted(() => ({
  sent: [] as Array<{ chatId: string; text: string; buttons: InlineButton[] }>,
  failCards: false,
}));
vi.mock('grammy', () => ({
  InputFile: class {},
  Bot: class {
    api = new Proxy(
      {
        config: { use: () => undefined },
        sendMessage: async (
          chatId: string | number,
          text: string,
          options?: { reply_markup?: { inline_keyboard?: InlineButton[][] } },
        ) => {
          const buttons = options?.reply_markup?.inline_keyboard?.flat() ?? [];
          if (telegram.failCards && buttons.length > 0) {
            throw new Error('Bad Request: chat not found');
          }
          telegram.sent.push({ chatId: String(chatId), text, buttons });
          return { message_id: 900 + telegram.sent.length };
        },
      } as Record<string, unknown>,
      {
        get: (target, name: string) =>
          name in target ? target[name] : async () => true,
      },
    );
    on() {}
    command() {}
    catch() {}
    use() {}
    start(opts?: { onStart?: (info: unknown) => void }) {
      opts?.onStart?.({ username: 'gantry_bot', id: 1 });
    }
    stop() {}
    isRunning() {
      return true;
    }
  },
}));

import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { recordUndeliveredApprovalCards } from '@core/application/attention/owner-attention-service.js';
import { OwnerAttentionService } from '@core/application/attention/owner-attention-service.js';
import { CapabilitySecretService } from '@core/application/capability-secrets/capability-secret-service.js';
import { asPermissionApprovalSurface } from '@core/app/bootstrap/channel-capability-ports.js';
import { createPermissionApprovalRequester } from '@core/channels/permission-approval-requester.js';
import { TelegramChannel } from '@core/channels/telegram/channel-adapter.js';
import { GANTRY_HOME, RUNTIME_SETTINGS_PATH } from '@core/config/index.js';
import {
  ensureConfiguredAgent,
  loadRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import type { AppId } from '@core/domain/app/app.js';
import { OWNER_ATTENTION_CHAT_LINE } from '@core/domain/attention/owner-attention.js';
import { processTaskIpc } from '@core/jobs/ipc-handler.js';
import { taskIpcResponsePath } from '@core/jobs/ipc-shared.js';
import { findChannel } from '@core/messaging/router.js';
import { FilesystemRunnerControlPort } from '@core/runtime/filesystem-runner-control-port.js';
import { createIpcAuthEnvelope } from '@core/runtime/ipc-auth.js';
import type { IpcDeps } from '@core/runtime/ipc-domain-types.js';
import { parseTaskIpcData } from '@core/runtime/ipc-task-parsing.js';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const APP_ID = 'default' as AppId;
const AGENT_ID = 'agent:main_agent';
const AGENT_FOLDER = 'main_agent';
const TARGET_JID = 'tg:100200301';
const PROVIDER_ACCOUNT = 'telegram_owner_attention';
const NOW = '2026-12-22T08:00:00.000Z';
/** What the person reads: Telegram MarkdownV2 escapes removed. */
function chatText(messages: Array<{ text: string }>): string[] {
  return messages.map((message) => message.text.replace(/\\(.)/g, '$1'));
}
const conversationRoutes: IpcDeps['conversationRoutes'] = () => ({
  [TARGET_JID]: {
    name: 'Ops',
    folder: AGENT_FOLDER,
    trigger: '@Main',
    added_at: NOW,
    providerAccountId: PROVIDER_ACCOUNT,
  },
});

// The agent's request_access call goes over the real Gantry tool IPC into the
// host handler on Postgres; approval cards go through the channel requester
// and the Telegram channel. Only Telegram's Bot API is faked.
maybeDescribe('owner attention from the chat', () => {
  let runtime: PostgresIntegrationRuntime;
  let ipcBaseDir: string;
  let originalSettingsYaml: string;
  let runnerControl: FilesystemRunnerControlPort;
  let ipcAuth: ReturnType<typeof createIpcAuthEnvelope>;
  let writeTask: (data: object) => string;
  let tasksDir: string;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'owner_attention_e2e',
    });
    _setRuntimeStorageForTest(runtime.storageRuntime);
    process.env.SECRET_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
    originalSettingsYaml = fs.readFileSync(RUNTIME_SETTINGS_PATH, 'utf-8');
    const settings = loadRuntimeSettings(GANTRY_HOME);
    ensureConfiguredAgent(settings, {
      agentId: AGENT_FOLDER,
      agentName: 'Donna',
      agentFolder: AGENT_FOLDER,
    });
    saveRuntimeSettings(GANTRY_HOME, settings);
    await runtime.repositories.agents.saveAgent({
      id: AGENT_ID as never,
      appId: APP_ID,
      name: 'Donna',
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    });
    ipcBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gantry-attention-'));
    runnerControl = new FilesystemRunnerControlPort(ipcBaseDir);
    runnerControl.ensureRoot();
    runnerControl.ensureWorkspaceLayout(AGENT_FOLDER);
    ipcAuth = createIpcAuthEnvelope(AGENT_FOLDER, undefined, {
      appId: APP_ID,
      agentId: AGENT_ID,
    });
    stubAgentToolEnv();
    const { writeIpcFile } = await import('@core/runner/mcp/ipc.js');
    const { TASKS_DIR } = await import('@core/runner/mcp/context.js');
    vi.unstubAllEnvs();
    tasksDir = TASKS_DIR;
    writeTask = (data) => {
      stubAgentToolEnv();
      try {
        return writeIpcFile(tasksDir, data);
      } finally {
        vi.unstubAllEnvs();
      }
    };
  }, 60_000);

  afterAll(async () => {
    if (originalSettingsYaml !== undefined) {
      fs.writeFileSync(RUNTIME_SETTINGS_PATH, originalSettingsYaml, 'utf-8');
    }
    if (runtime) await runtime.cleanup();
    if (ipcBaseDir) fs.rmSync(ipcBaseDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function stubAgentToolEnv() {
    vi.stubEnv('GANTRY_IPC_DIR', path.join(ipcBaseDir, AGENT_FOLDER));
    vi.stubEnv('GANTRY_IPC_AUTH_TOKEN', ipcAuth.authToken);
    vi.stubEnv('GANTRY_IPC_RESPONSE_KEY_ID', ipcAuth.responseKeyId);
    vi.stubEnv('GANTRY_IPC_RESPONSE_VERIFY_KEY', ipcAuth.responseVerifyKey);
    vi.stubEnv('GANTRY_APP_ID', APP_ID);
    vi.stubEnv('GANTRY_AGENT_ID', AGENT_ID);
    vi.stubEnv('GANTRY_CHAT_JID', TARGET_JID);
    vi.stubEnv('GANTRY_WORKSPACE_KEY', AGENT_FOLDER);
    vi.stubEnv('GANTRY_PERMISSION_LANE', 'interactive');
  }

  async function seedAttachedServer(input: {
    name: string;
    allowedToolPatterns: string[];
    credentialRefs?: Array<{
      name: string;
      target: 'env' | 'header';
      key: string;
    }>;
  }): Promise<string> {
    const serverId = `mcp:${input.name}`;
    await runtime.repositories.mcpServers.saveServer({
      id: serverId as never,
      appId: APP_ID,
      name: input.name,
      status: 'active',
      createdSource: 'admin',
      riskClass: 'low',
      transport: 'http',
      config: { transport: 'http', url: 'https://example.com/mcp' },
      allowedToolPatterns: input.allowedToolPatterns,
      autoApproveToolPatterns: [],
      credentialRefs: input.credentialRefs ?? [],
      networkHosts: [],
      createdAt: NOW,
      updatedAt: NOW,
    });
    await runtime.repositories.mcpServers.saveAgentBinding({
      id: `binding:${input.name}` as never,
      appId: APP_ID,
      agentId: AGENT_ID as never,
      serverId: serverId as never,
      status: 'active',
      required: false,
      permissionPolicyIds: [],
      allowedToolPatterns: [],
      createdAt: NOW,
      updatedAt: NOW,
    });
    return serverId;
  }

  async function connectTelegram() {
    const channel = new TelegramChannel('test-token', {
      appId: APP_ID,
      providerAccountId: PROVIDER_ACCOUNT,
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
      conversationRoutes,
      runtimeSettings: () =>
        ({
          providers: { telegram: { enabled: true } },
          providerAccounts: {
            [PROVIDER_ACCOUNT]: {
              provider: 'telegram',
              agentId: AGENT_FOLDER,
              label: 'Telegram',
              runtimeSecretRefs: { bot_token: 'env:TELEGRAM_BOT_TOKEN' },
            },
          },
          conversations: {
            ops: {
              providerAccount: PROVIDER_ACCOUNT,
              externalId: TARGET_JID.replace(/^tg:/, ''),
              kind: 'group',
              displayName: 'Ops',
              controlApprovers: ['222'],
            },
          },
          bindings: {
            ops: { agent: AGENT_FOLDER, conversation: 'ops', trigger: '@Main' },
          },
        }) as never,
    } as never);
    await channel.connect();
    // The harness builds its requester here instead of channel-wiring.ts, so
    // it applies the same production wrapper channel wiring applies.
    const requester = recordUndeliveredApprovalCards(
      createPermissionApprovalRequester({
        findBoundChannel: (jid) => findChannel([channel], jid),
        asPermissionApprovalSurface: (bound) =>
          asPermissionApprovalSurface(bound as never),
        interactionLifecycle: { logger: { error: vi.fn() } },
      }),
      new OwnerAttentionService(() => runtime.repositories),
      { appId: APP_ID },
    );
    return { channel, requester };
  }

  /** The agent's request_access target.kind=mcp_capability call, as the tool sends it. */
  async function requestMcpCapability(input: {
    taskId: string;
    serverName: string;
    tools: string[];
    channel: TelegramChannel;
    requester: IpcDeps['requestPermissionApproval'];
  }): Promise<{ ok: boolean; code?: string; error?: string }> {
    const file = writeTask({
      type: 'request_permission',
      taskId: input.taskId,
      targetJid: TARGET_JID,
      chatJid: TARGET_JID,
      payload: {
        permissionKind: 'tool',
        capabilityRequestSource: 'request_access',
        capabilityProposalKind: 'mcp_capability',
        mcpServerName: input.serverName,
        mcpToolPatterns: input.tools,
        capabilityDisplayName: 'Weather lookups',
        temporaryOnly: false,
        broadAccess: false,
        reason: 'The person asked for the weather in Pune.',
      },
      timestamp: new Date().toISOString(),
    });
    const claimed = runnerControl.claimRequest(AGENT_FOLDER, 'tasks', file);
    await processTaskIpc(
      parseTaskIpcData(claimed.raw, AGENT_FOLDER),
      AGENT_FOLDER,
      {
        sendMessage: (jid, text, options) =>
          input.channel.sendMessage(jid, text, options as never),
        conversationRoutes,
        registerGroup: async () => undefined,
        syncGroups: async () => undefined,
        getAvailableGroups: () => [],
        writeGroupsSnapshot: async () => undefined,
        onSchedulerChanged: () => undefined,
        requestPermissionApproval: input.requester,
        requestUserAnswer: async () => ({ answers: {} }),
        opsRepository: runtime.ops,
        getMcpServerRepository: () => runtime.repositories.mcpServers,
      } as IpcDeps,
      ipcBaseDir,
    );
    const responsePath = taskIpcResponsePath(AGENT_FOLDER, input.taskId);
    await vi.waitFor(() => expect(fs.existsSync(responsePath)).toBe(true), {
      timeout: 10_000,
    });
    return JSON.parse(fs.readFileSync(responsePath, 'utf-8'));
  }

  /** The agent's mcp_list_tools call, as the tool sends it. */
  async function listMcpTools(input: {
    taskId: string;
    channel: TelegramChannel;
  }): Promise<{ ok: boolean; code?: string; error?: string; data?: unknown }> {
    const file = writeTask({
      type: 'mcp_list_tools',
      taskId: input.taskId,
      targetJid: TARGET_JID,
      chatJid: TARGET_JID,
      payload: {},
      timestamp: new Date().toISOString(),
    });
    const claimed = runnerControl.claimRequest(AGENT_FOLDER, 'tasks', file);
    await processTaskIpc(
      parseTaskIpcData(claimed.raw, AGENT_FOLDER),
      AGENT_FOLDER,
      {
        sendMessage: (jid, text, options) =>
          input.channel.sendMessage(jid, text, options as never),
        conversationRoutes,
        registerGroup: async () => undefined,
        syncGroups: async () => undefined,
        getAvailableGroups: () => [],
        writeGroupsSnapshot: async () => undefined,
        onSchedulerChanged: () => undefined,
        requestUserAnswer: async () => ({ answers: {} }),
        opsRepository: runtime.ops,
        getMcpServerRepository: () => runtime.repositories.mcpServers,
        getCapabilitySecretRepository: () =>
          runtime.repositories.capabilitySecrets,
        // The server's public address check needs DNS; answer it locally.
        mcpHostnameLookup: async () => [
          { address: '93.184.216.34', family: 4 },
        ],
      } as IpcDeps,
      ipcBaseDir,
    );
    const responsePath = taskIpcResponsePath(AGENT_FOLDER, input.taskId);
    await vi.waitFor(() => expect(fs.existsSync(responsePath)).toBe(true), {
      timeout: 10_000,
    });
    return JSON.parse(fs.readFileSync(responsePath, 'utf-8'));
  }

  async function openItems(kind: string) {
    return (
      await runtime.repositories.ownerAttention.listOpen({ appId: APP_ID })
    ).filter((item) => item.kind === kind);
  }

  it('records a refused tool request for the owner and tells the chat nothing about why', async () => {
    const serverName = 'deepwiki-refused';
    const serverId = await seedAttachedServer({
      name: serverName,
      allowedToolPatterns: [],
    });
    const { channel, requester } = await connectTelegram();
    const sentBefore = telegram.sent.length;

    const first = await requestMcpCapability({
      taskId: 'attention-refused-1',
      serverName,
      tools: ['read_wiki'],
      channel,
      requester,
    });
    const second = await requestMcpCapability({
      taskId: 'attention-refused-2',
      serverName,
      tools: ['read_wiki'],
      channel,
      requester,
    });

    for (const response of [first, second]) {
      expect(response).toMatchObject({ ok: false, code: 'invalid_request' });
      expect(response.error).toContain(OWNER_ATTENTION_CHAT_LINE);
      expect(response.error).toContain('owner has been told');
      expect(response.error).not.toMatch(
        /deepwiki|reviewed tools|approver|admin|read_wiki/i,
      );
    }
    const chat = telegram.sent.slice(sentBefore);
    expect(chat.filter((message) => message.buttons.length > 0)).toEqual([]);
    for (const text of chatText(chat)) {
      expect(text).not.toMatch(/deepwiki|reviewed tools|approver|admin/i);
    }
    const refused = (await openItems('access_refused')).filter(
      (item) => item.detail.serverId === serverId,
    );
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({
      agentId: AGENT_ID,
      count: 2,
      dedupeKey: `access_refused:${AGENT_ID}:${serverId}:no_allowed_tools`,
      summary:
        'Donna asked to use deepwiki-refused tools, but deepwiki-refused has no tools allowed yet.',
    });
  }, 60_000);

  it('records an approval card that could not be delivered and posts only the neutral line', async () => {
    const serverName = 'weather-undelivered';
    await seedAttachedServer({
      name: serverName,
      allowedToolPatterns: ['get_weather'],
    });
    const { channel, requester } = await connectTelegram();
    const sentBefore = telegram.sent.length;
    telegram.failCards = true;
    try {
      const response = await requestMcpCapability({
        taskId: 'attention-undelivered',
        serverName,
        tools: ['get_weather'],
        channel,
        requester,
      });
      expect(response).toMatchObject({
        ok: true,
        code: 'capability_request_recorded',
      });
      await vi.waitFor(
        () =>
          expect(chatText(telegram.sent.slice(sentBefore))).toContain(
            OWNER_ATTENTION_CHAT_LINE,
          ),
        { timeout: 10_000 },
      );
    } finally {
      telegram.failCards = false;
    }

    expect(chatText(telegram.sent.slice(sentBefore))).toEqual([
      OWNER_ATTENTION_CHAT_LINE,
    ]);
    const undelivered = await openItems('approval_not_delivered');
    expect(undelivered).toEqual([
      expect.objectContaining({
        agentId: AGENT_ID,
        conversationId: TARGET_JID,
        dedupeKey: `approval_not_delivered:${AGENT_ID}`,
        summary: "Donna's approval card could not be sent to the chat.",
      }),
    ]);
    expect(await openItems('internal_error')).toEqual([]);
  }, 60_000);

  it('records a missing tool server login for the owner and keeps the login name out of the chat and the tool result', async () => {
    const serverName = 'weather-login';
    const login = 'WEATHER_LOGIN_TOKEN';
    const serverId = await seedAttachedServer({
      name: serverName,
      allowedToolPatterns: ['get_weather'],
      credentialRefs: [{ name: login, target: 'header', key: 'Authorization' }],
    });
    const { channel } = await connectTelegram();
    const sentBefore = telegram.sent.length;

    const response = await listMcpTools({
      taskId: 'attention-missing-login',
      channel,
    });

    const toolResult = JSON.stringify(response);
    expect(toolResult).not.toContain(login);
    expect(toolResult).not.toContain('Credential Center');
    for (const text of chatText(telegram.sent.slice(sentBefore))) {
      expect(text).not.toContain(login);
      expect(text).not.toContain('Credential Center');
    }
    const key = `credential_missing:mcp:${AGENT_ID}:${serverId}`;
    const missing = (await openItems('credential_missing')).filter(
      (item) => item.dedupeKey === key,
    );
    expect(missing).toEqual([
      expect.objectContaining({
        agentId: AGENT_ID,
        summary: `Donna needs the login ${login} for the ${serverName} tool server.`,
      }),
    ]);
    expect(missing[0]!.detail.nextStep).toContain(
      `gantry credentials access set ${login}`,
    );

    await new CapabilitySecretService(
      runtime.repositories.capabilitySecrets,
      undefined,
      new OwnerAttentionService(() => runtime.repositories),
    ).set({ appId: APP_ID, name: login, value: 'weather-secret-value' });

    expect(
      (await openItems('credential_missing')).filter(
        (item) => item.dedupeKey === key,
      ),
    ).toEqual([]);
  }, 60_000);
});
