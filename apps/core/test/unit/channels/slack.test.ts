import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';

const defaultSlackPermissionApproverIds = vi.hoisted(() => new Set<string>());
const currentControlAllowlist = vi.hoisted(() => ({
  current: {
    default: [] as string[],
    agents: {} as Record<string, string[]>,
  },
}));

vi.mock('@core/config/index.js', () => ({
  DEFAULT_TRIGGER: '@bot',
  PERMISSION_APPROVAL_TIMEOUT_MS: 300000,
  getSlackPermissionApproverIds: (sourceAgentFolder?: string) => {
    const allowlist = currentControlAllowlist.current;
    const scoped =
      sourceAgentFolder && allowlist.agents[sourceAgentFolder] !== undefined
        ? allowlist.agents[sourceAgentFolder]
        : allowlist.default;
    return new Set(scoped);
  },
  getTriggerPattern: (trigger?: string) =>
    trigger ? new RegExp(`^${trigger}\\b`, 'i') : /^@bot\b/i,
}));

vi.mock('@core/infrastructure/logging/logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  withLogContext: (_context: unknown, callback: () => unknown) => callback(),
  updateLogContext: vi.fn(),
}));

const slackWorkspace = vi.hoisted(() => ({ root: '' }));

vi.mock('@core/platform/workspace-folder.js', () => ({
  resolveWorkspaceFolderPath: vi.fn(
    (folder: string) => `${slackWorkspace.root}/${folder}`,
  ),
}));

const appRef = vi.hoisted(() => ({ current: null as any }));
const socketReceiverRef = vi.hoisted(() => ({ current: null as any }));

vi.mock('@slack/bolt', () => ({
  SocketModeReceiver: class MockSocketModeReceiver {
    client = new EventEmitter();
    constructor(_options: unknown) {
      this.client.on('slack_event', vi.fn());
      socketReceiverRef.current = this;
    }
    emit(event: string) {
      this.client.emit(event);
    }
  },
  App: class MockSlackApp {
    options: any;
    eventHandlers = new Map<string, ((args: any) => Promise<void>)[]>();
    commandHandlers = new Map<string, (args: any) => Promise<void>>();
    shortcutHandlers = new Map<string, (args: any) => Promise<void>>();
    actionHandlers = new Map<string | RegExp, (args: any) => Promise<void>>();
    viewHandlers = new Map<string, (args: any) => Promise<void>>();
    errorHandler: ((err: Error) => Promise<void>) | null = null;
    middleware: Array<(args: { next: () => Promise<void> }) => Promise<void>> =
      [];

    client = {
      auth: {
        test: vi.fn().mockResolvedValue({
          ok: true,
          user_id: 'U_BOT',
          team: 'My Team',
          team_id: 'T_TEAM',
        }),
      },
      users: {
        info: vi.fn().mockResolvedValue({
          ok: true,
          user: { profile: { display_name: 'Alice' } },
        }),
      },
      conversations: {
        info: vi.fn().mockResolvedValue({
          ok: true,
          channel: { id: 'C123', name: 'ops' },
        }),
        history: vi.fn().mockResolvedValue({ ok: true, messages: [] }),
        replies: vi.fn().mockResolvedValue({ ok: true, messages: [] }),
        list: vi.fn().mockResolvedValue({
          channels: [],
          response_metadata: { next_cursor: '' },
        }),
      },
      chat: {
        postMessage: vi
          .fn()
          .mockResolvedValue({ ok: true, ts: '1710000000.100200' }),
        update: vi.fn().mockResolvedValue({ ok: true }),
        delete: vi.fn().mockResolvedValue({ ok: true }),
        postEphemeral: vi
          .fn()
          .mockResolvedValue({ ok: true, message_ts: '1710000000.100201' }),
      },
      files: {
        info: vi.fn().mockResolvedValue({ ok: true, file: {} }),
        getUploadURLExternal: vi.fn().mockResolvedValue({
          ok: true,
          upload_url: 'https://files.slack.com/upload/v1/test',
          file_id: 'F123',
        }),
        completeUploadExternal: vi.fn().mockResolvedValue({
          ok: true,
          files: [{ id: 'F123', title: 'report.txt' }],
        }),
      },
      reactions: {
        add: vi.fn().mockResolvedValue({ ok: true }),
        remove: vi.fn().mockResolvedValue({ ok: true }),
      },
      apiCall: vi.fn().mockResolvedValue({ ok: false }),
      views: {
        publish: vi.fn().mockResolvedValue({ ok: true }),
        open: vi.fn().mockResolvedValue({ ok: true }),
      },
    };

    constructor(options: any) {
      this.options = options;
      appRef.current = this;
    }

    event(name: string, handler: (args: any) => Promise<void>) {
      const list = this.eventHandlers.get(name) || [];
      list.push(handler);
      this.eventHandlers.set(name, list);
    }

    command(name: string, handler: (args: any) => Promise<void>) {
      this.commandHandlers.set(name, handler);
    }

    shortcut(name: string, handler: (args: any) => Promise<void>) {
      this.shortcutHandlers.set(name, handler);
    }

    action(name: string | RegExp, handler: (args: any) => Promise<void>) {
      this.actionHandlers.set(name, handler);
    }

    view(name: string, handler: (args: any) => Promise<void>) {
      this.viewHandlers.set(name, handler);
    }

    error(handler: (err: Error) => Promise<void>) {
      this.errorHandler = handler;
    }

    use(handler: (args: { next: () => Promise<void> }) => Promise<void>) {
      this.middleware.push(handler);
    }

    async start() {}

    async stop() {}
  },
}));

import {
  createSlackChannel,
  SlackChannel,
} from '@core/channels/slack/channel-adapter.js';
import {
  bindPendingPermissionInteractionMessage,
  configurePendingInteractionDurability,
} from '@core/application/interactions/pending-interaction-durability.js';
import { logger } from '@core/infrastructure/logging/logger.js';
import { slackRateLimitRetryDelayMs } from '@core/channels/slack/channel-retry-delay.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';
import {
  buildPermissionPromptContentBlocks,
  buildPermissionReceiptBlocks,
} from '@core/channels/slack/permission-blocks.js';
import { SLACK_PERMISSION_DECISION_ACTION_IDS } from '@core/channels/slack/permission-action-id.js';
import { writeSlackAttachmentResponse } from '@core/channels/slack/attachment-download.js';
import {
  SLACK_SOCKET_MODE_CONNECTED_EVENT,
  SLACK_SOCKET_MODE_DISCONNECTED_EVENT,
  SLACK_SOCKET_MODE_RECONNECT_EVENT,
} from '@core/channels/slack/channel-connect.js';
import { noticeManualGroupInstall } from '@core/channels/group-install-bootstrap.js';
import { handleSlackMemberJoinedChannel } from '@core/channels/slack/channel-interactions.js';
import {
  slackJobNotificationBlocks,
  slackMessageActionBlocks,
} from '@core/channels/slack/message-action-affordances.js';
import { slackProgressPresentation } from '@core/channels/slack/progress-terminal-render.js';
import { handleTelegramGroupMembershipUpdate } from '@core/channels/telegram/group-join-onboarding.js';
import '@core/channels/register-builtins.js';
import { listChannelProviders } from '@core/channels/provider-registry.js';
import type {
  PermissionApprovalRequest,
  PermissionCallbackClaim,
  PermissionCallbackClaimReference,
  PermissionCallbackScope,
} from '@core/domain/types.js';
import { requirePermissionDecision } from './permission-approval-result-helpers.js';

function createOpts(
  controlAllowlist = {
    default: Array.from(defaultSlackPermissionApproverIds),
    agents: {} as Record<string, string[]>,
  },
) {
  currentControlAllowlist.current = controlAllowlist;
  return {
    appId: 'default',
    inboundConnectionId: 'shared',
    saveInboundEvent: vi.fn(async (event) => ({ outcome: 'saved', event })),
    onMessage: vi.fn(),
    onChatMetadata: vi.fn(),
    providerAccountId: 'slack_default',
    conversationRoutes: vi.fn(() => ({
      [makeAgentThreadQueueKey('sl:C1234567890', null, null, 'slack_default')]:
        { folder: 'slack_ops', name: 'Ops' },
    })),
    runtimeSettings: vi.fn(() => ({
      providers: {
        slack: { enabled: true },
      },
      providerAccounts: {
        slack_default: {
          agentId: 'default',
          provider: 'slack',
          label: 'Slack',
          runtimeSecretRefs: {
            bot_token: 'env:SLACK_BOT_TOKEN',
            app_token: 'env:SLACK_APP_TOKEN',
          },
        },
      },
      conversations: {
        slack_test_conversation: {
          providerAccount: 'slack_default',
          externalId: 'C123',
          kind: 'channel',
          displayName: 'test',
          senderPolicy: { allow: '*', mode: 'trigger' },
          controlApprovers: controlAllowlist.default,
        },
        slack_long_test_conversation: {
          providerAccount: 'slack_default',
          externalId: 'C1234567890',
          kind: 'channel',
          displayName: 'test-long',
          senderPolicy: { allow: '*', mode: 'trigger' },
          controlApprovers: controlAllowlist.default,
        },
      },
      bindings: {
        slack_test_binding: {
          agent: 'slack_main',
          conversation: 'slack_test_conversation',
          trigger: '@bot',
          addedAt: '2024-01-01T00:00:00.000Z',
          requiresTrigger: true,
          memoryScope: 'conversation',
        },
      },
    })),
    runtimeSecrets: {
      getSecret(ref: { ref?: string; env?: string }) {
        const value = this.getOptionalSecret(ref);
        if (!value) throw new Error('missing secret');
        return value;
      },
      getOptionalSecret(ref: { ref?: string; env?: string }) {
        const name = String(ref.ref ?? ref.env ?? '').replace(/^env:/, '');
        return process.env[name]?.trim();
      },
    },
  };
}

// Supported events now return a message to the inbox worker. Observe that
// result separately from the direct callbacks Bolt still owns.
function savedSlackInput(
  channel: SlackChannel,
  opts: ReturnType<typeof createOpts>,
) {
  const decoded = vi.fn();
  const receive = async ({
    command,
    event,
    ack = vi.fn(),
  }: {
    command?: object;
    event?: object;
    ack?: () => void;
  }) => {
    const body = command
      ? { command: '/gantry', ...command }
      : { event: { type: 'app_mention', ...event } };
    const [listener] =
      socketReceiverRef.current.client.listeners('slack_event');
    opts.saveInboundEvent.mockClear();
    await listener({ body, ack, envelope_id: 'envelope' });
    const saved = opts.saveInboundEvent.mock.calls.at(-1)![0];
    const result = await channel.inboundCodec.unpack(
      { ...saved, receivedAt: new Date().toISOString() },
      {
        signal: new AbortController().signal,
        remainingMs: () => 20000,
        origin: {} as any,
      },
    );
    if (result.outcome === 'message')
      decoded(result.value.chatJid, result.value.message);
    expect(opts.onMessage).not.toHaveBeenCalled();
  };
  return { receive, decoded };
}

/** A person writes in a thread, so the employee's reply there is for them. */
async function askInThread(
  threadTs: string,
  user = 'U_ASKER',
  channelId = 'C1234567890',
  extra: Record<string, string> = {},
) {
  const handler = appRef.current.eventHandlers.get('message')?.[0];
  await handler!({
    event: {
      channel: channelId,
      user,
      ts: `${Number(threadTs) + 1}`,
      thread_ts: threadTs,
      text: 'question',
      ...extra,
    },
  });
}

function createOptsWithApproverHook(
  allowedUsers: readonly string[],
  controlAllowlist = {
    default: Array.from(allowedUsers),
    agents: {} as Record<string, string[]>,
  },
) {
  return {
    ...createOpts(controlAllowlist),
    isControlApproverAllowed: vi.fn(async (input: { userId: string }) =>
      allowedUsers.includes(input.userId),
    ),
  };
}

function createGroupJoinOpts() {
  const coordinator = {
    beginBootstrap: vi.fn(async () => ({ id: 'join-1' })),
    seedInstaller: vi.fn(async () => true),
    markLeft: vi.fn(async () => undefined),
  };
  const channelOpts = {
    ...createOpts(),
    groupJoinOnboarding: coordinator,
    resolvePersonIdentity: vi.fn(async ({ externalUserId }) => ({
      status: 'resolved' as const,
      personId: `person-${externalUserId}`,
      memoryHydrationEligible: true,
    })),
    hasDirectConversationWithPerson: vi.fn(async () => true),
  };
  return { channelOpts, coordinator };
}

async function flushSlackPromptRegistration(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

async function updatePendingInteractionPayload(
  interactions: Array<{
    idempotencyKey: string;
    payload: Record<string, unknown>;
  }>,
  input: {
    idempotencyKey: string;
    update: (
      payload: Record<string, unknown>,
    ) => Record<string, unknown> | null;
  },
): Promise<boolean> {
  const interaction = interactions.find(
    (candidate) => candidate.idempotencyKey === input.idempotencyKey,
  );
  if (!interaction) return false;
  const payload = input.update(interaction.payload);
  if (!payload) return false;
  interaction.payload = payload;
  return true;
}

function configureSlackPermissionRequest(request: PermissionApprovalRequest) {
  const appId = request.appId || 'default';
  const requestIds = [request.requestId];
  const interactions = requestIds.map((requestId) => ({
    id: `pending-${request.sourceAgentFolder}-${requestId}`,
    appId,
    runId: 'run-1',
    sourceAgentFolder: request.sourceAgentFolder,
    requestId,
    runLeaseToken: null,
    runLeaseFencingVersion: null,
    envelopeId: null as string | null,
    memberIndex: null as number | null,
    kind: 'permission' as const,
    status: 'pending' as const,
    payload: {
      requestId,
      sourceAgentFolder: request.sourceAgentFolder,
      request: { ...request, requestId },
      targetJid: request.targetJid,
      decisionPolicy: request.decisionPolicy,
    } as Record<string, unknown>,
    callbackRoute: null,
    idempotencyKey: `${appId}:permission:${request.sourceAgentFolder}:${requestId}`,
    approverRef: null,
    resolution: null,
    createdAt: '2026-07-16T00:00:00.000Z',
    expiresAt: '2099-07-17T00:00:00.000Z',
    resolvedAt: null,
  }));
  const prompts: Array<{
    prompt: {
      id: string;
      parentEnvelopeId: string | null;
      appId: string;
      sourceAgentFolder: string;
      interactionId: string;
      matchKind: 'individual';
      memberCount: number;
      envelope: any;
      fullView: Record<string, unknown> | null;
      externalPromptProvider: string | null;
      externalPromptConversationId: string | null;
      externalPromptMessageId: string | null;
      externalPromptThreadId: string | null;
      providerAliases: string[];
      claim: PermissionCallbackClaim | null;
      settlementState: 'open' | 'claimed' | 'settled' | 'superseded';
      settledAt: string | null;
      createdAt: string;
      updatedAt: string;
    };
    members: typeof interactions;
  }> = [];
  const groupForScope = (
    scope: PermissionCallbackScope,
    includeTerminalSettlement = false,
  ) =>
    [...prompts]
      .reverse()
      .find(
        ({ prompt }) =>
          prompt.appId === scope.appId &&
          prompt.sourceAgentFolder === scope.sourceAgentFolder &&
          prompt.interactionId === scope.interactionId &&
          (includeTerminalSettlement ||
            prompt.settlementState === 'open' ||
            prompt.settlementState === 'claimed'),
      ) ?? null;
  const repository = {
    findPendingInteractionByIdempotencyKey: vi.fn(
      async ({ idempotencyKey }: { idempotencyKey: string }) =>
        interactions.find(
          (interaction) => interaction.idempotencyKey === idempotencyKey,
        ) ?? null,
    ),
    findPendingInteractionByRequest: vi.fn(
      async (input: {
        appId: string;
        kind: 'permission' | 'question';
        sourceAgentFolder?: string;
        requestId: string;
      }) =>
        interactions.find(
          (interaction) =>
            interaction.appId === input.appId &&
            interaction.kind === input.kind &&
            interaction.requestId === input.requestId &&
            (!input.sourceAgentFolder ||
              interaction.sourceAgentFolder === input.sourceAgentFolder),
        ) ?? null,
    ),
    bindPendingPermissionPrompt: vi.fn(async (input: any) => {
      const members = input.members.map(
        (member: {
          idempotencyKey: string;
          requestId: string;
          index: number;
        }) =>
          interactions.find(
            (interaction) =>
              interaction.appId === input.appId &&
              interaction.sourceAgentFolder === input.sourceAgentFolder &&
              interaction.requestId === member.requestId &&
              interaction.idempotencyKey === member.idempotencyKey &&
              interaction.status === 'pending',
          ),
      );
      if (
        members.some(
          (member: (typeof interactions)[number] | undefined) => !member,
        )
      ) {
        return null;
      }
      for (const existing of prompts) {
        if (
          existing.prompt.appId === input.appId &&
          existing.prompt.sourceAgentFolder === input.sourceAgentFolder &&
          existing.prompt.interactionId === input.interactionId &&
          (existing.prompt.settlementState === 'open' ||
            existing.prompt.settlementState === 'claimed')
        ) {
          existing.prompt.settlementState = 'superseded';
        }
      }
      const group = {
        prompt: {
          id: input.id,
          parentEnvelopeId: null,
          appId: input.appId,
          sourceAgentFolder: input.sourceAgentFolder,
          interactionId: input.interactionId,
          matchKind: input.matchKind,
          memberCount: members.length,
          envelope: input.envelope,
          fullView: input.fullView ?? null,
          externalPromptProvider: input.externalPromptProvider ?? null,
          externalPromptConversationId:
            input.externalPromptConversationId ?? null,
          externalPromptMessageId: input.externalPromptMessageId ?? null,
          externalPromptThreadId: input.externalPromptThreadId ?? null,
          providerAliases: [...input.providerAliases],
          claim: null,
          settlementState: 'open' as const,
          settledAt: null,
          createdAt: input.now ?? '2026-07-16T00:00:00.000Z',
          updatedAt: input.now ?? '2026-07-16T00:00:00.000Z',
        },
        members: members as typeof interactions,
      };
      for (const member of input.members) {
        const interaction = interactions.find(
          (candidate) => candidate.idempotencyKey === member.idempotencyKey,
        )!;
        interaction.envelopeId = input.id;
        interaction.memberIndex = member.index;
      }
      prompts.push(group);
      return group;
    }),
    findPendingPermissionPrompt: vi.fn(
      async ({
        scope,
        includeTerminalSettlement,
      }: {
        scope: PermissionCallbackScope;
        includeTerminalSettlement?: boolean;
      }) => groupForScope(scope, includeTerminalSettlement),
    ),
    findPendingPermissionPromptByMember: vi.fn(
      async (input: {
        appId: string;
        sourceAgentFolder: string;
        requestId: string;
      }) =>
        [...prompts]
          .reverse()
          .find(
            (group) =>
              group.prompt.appId === input.appId &&
              group.prompt.sourceAgentFolder === input.sourceAgentFolder &&
              group.members.some(
                (member) => member.requestId === input.requestId,
              ),
          ) ?? null,
    ),
    findPendingPermissionPromptByMessage: vi.fn(
      async (input: {
        appId: string;
        provider: string;
        conversationId: string;
        externalMessageId: string;
        threadId?: string | null;
      }) =>
        prompts.find(
          ({ prompt }) =>
            prompt.appId === input.appId &&
            prompt.externalPromptProvider === input.provider &&
            prompt.externalPromptConversationId === input.conversationId &&
            prompt.externalPromptMessageId === input.externalMessageId &&
            prompt.externalPromptThreadId === (input.threadId ?? null),
        ) ?? null,
    ),
    claimPendingPermissionCallback: vi.fn(
      async ({ claim }: { claim: PermissionCallbackClaim }) => {
        const group = groupForScope(claim.scope);
        if (
          !group ||
          group.prompt.claim ||
          group.prompt.matchKind !== claim.match.kind ||
          (claim.match.providerAliases[0] &&
            !group.prompt.providerAliases.includes(
              claim.match.providerAliases[0],
            ))
        ) {
          return null;
        }
        group.prompt.claim = claim;
        group.prompt.settlementState = 'claimed';
        group.prompt.updatedAt = claim.intent.decidedAt;
        return group;
      },
    ),
    releasePendingPermissionCallback: vi.fn(
      async ({ claim }: { claim: PermissionCallbackClaimReference }) => {
        const group = groupForScope(claim.scope, true);
        if (group?.prompt.claim?.id !== claim.id) return false;
        group.prompt.claim = null;
        group.prompt.settlementState = 'open';
        return true;
      },
    ),
    settlePendingPermissionCallback: vi.fn(
      async ({ claim }: { claim: PermissionCallbackClaimReference }) => {
        const group = groupForScope(claim.scope, true);
        if (group?.prompt.claim?.id !== claim.id) return false;
        group.prompt.settlementState = 'settled';
        group.prompt.settledAt = new Date().toISOString();
        return true;
      },
    ),
    resolvePendingInteraction: vi.fn(async (input: any) => {
      const interaction = interactions.find(
        (candidate) => candidate.idempotencyKey === input.idempotencyKey,
      );
      if (!interaction) return false;
      if (interaction.status !== 'pending') return true;
      interaction.status = input.status;
      interaction.approverRef = input.approverRef ?? null;
      interaction.resolution = input.resolution;
      interaction.resolvedAt = input.now ?? new Date().toISOString();
      return true;
    }),
  };
  configurePendingInteractionDurability({ repository: repository as never });
  return repository;
}

function requestSlackPermissionApproval(
  channel: SlackChannel,
  jid: string,
  request: PermissionApprovalRequest,
  onPromptDelivered?: (messageId: string) => void,
) {
  configureSlackPermissionRequest(request);
  return channel
    .requestPermissionApproval(jid, request, onPromptDelivered)
    .then(requirePermissionDecision);
}

function requestSlackUserAnswer(
  channel: SlackChannel,
  jid: string,
  request: import('@core/domain/types.js').UserQuestionRequest,
) {
  const appId = request.appId || 'default';
  const interaction = {
    appId,
    kind: 'question' as const,
    status: 'pending' as const,
    payload: {
      requestId: request.requestId,
      sourceAgentFolder: request.sourceAgentFolder,
      targetJid: request.targetJid || jid,
      request,
      questionRecoveryEnvelope: {
        version: 1,
        targetJid: request.targetJid || jid,
        threadId: request.threadId ?? null,
        request,
        selections: [],
        completedQuestionIndexes: [],
      },
    } as Record<string, unknown>,
    idempotencyKey: `${appId}:question:${request.sourceAgentFolder}:${request.requestId}`,
  };
  const repository = {
    listPendingInteractions: vi.fn(async () => [interaction]),
    findPendingInteractionByRequest: vi.fn(async () => interaction),
    findPendingInteractionByIdempotencyKey: vi.fn(async () => interaction),
    updatePendingInteractionPayload: vi.fn((input) =>
      updatePendingInteractionPayload([interaction], input),
    ),
    resolvePendingInteraction: vi.fn(async () => true),
  };
  configurePendingInteractionDurability({ repository: repository as never });
  const response = channel.requestUserAnswer(jid, request);
  return Object.assign(response, { interaction, repository });
}

function latestSlackPermissionActionValue(actionId: string) {
  const promptCall = vi
    .mocked(appRef.current.client.chat.postMessage)
    .mock.calls.at(-1)?.[0];
  const blocks = promptCall?.blocks as Array<{
    type?: string;
    elements?: Array<{ action_id?: string; value?: string }>;
  }>;
  const value = blocks
    ?.flatMap((block) => block.elements || [])
    .find((element) => element.action_id === actionId)?.value;
  if (!value) throw new Error(`Missing Slack action ${actionId}`);
  return JSON.parse(value) as Record<string, unknown>;
}

function latestSlackUserQuestionActionValue(
  actionId: string,
  optionIndex?: number,
) {
  const blocks = vi
    .mocked(appRef.current.client.chat.postMessage)
    .mock.calls.at(-1)?.[0]?.blocks as Array<{
    elements?: Array<{ action_id?: string; value?: string }>;
  }>;
  const values = blocks
    ?.flatMap((block) => block.elements || [])
    .filter(
      (element) =>
        element.value &&
        (element.action_id === actionId ||
          (optionIndex !== undefined &&
            element.action_id === `${actionId}_${optionIndex}`)),
    )
    .map((element) => JSON.parse(element.value!) as Record<string, unknown>);
  const value =
    optionIndex === undefined
      ? values?.[0]
      : values?.find((candidate) => candidate.optionIndex === optionIndex);
  if (!value) throw new Error(`Missing Slack user-question action ${actionId}`);
  return value;
}

function slackActionHandler(
  actionId: string,
): ((args: any) => Promise<void>) | undefined {
  for (const [registeredActionId, handler] of appRef.current.actionHandlers) {
    if (
      registeredActionId === actionId ||
      (registeredActionId instanceof RegExp &&
        registeredActionId.test(actionId))
    ) {
      return handler;
    }
  }
  return undefined;
}

describe('Slack channel', () => {
  let savedGantryHome: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    savedGantryHome = process.env.GANTRY_HOME;
    delete process.env.GANTRY_HOME;
    defaultSlackPermissionApproverIds.clear();
    slackWorkspace.root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'slack-channel-'),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    if (savedGantryHome === undefined) delete process.env.GANTRY_HOME;
    else process.env.GANTRY_HOME = savedGantryHome;
    configurePendingInteractionDurability(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(slackWorkspace.root, { recursive: true, force: true });
  });

  it('retries saved Slack lookups and respects the attempt budget for threaded files', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', null, null, 'slack_default')]: {
        folder: 'slack_ops',
        name: 'Ops',
      },
    });
    const download = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValue(new Response('file'));
    vi.stubGlobal('fetch', download);
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const scope = { appId: 'app', providerId: 'slack', connectionId: 'shared' };
    const event = {
      type: 'message',
      subtype: 'file_share',
      channel: 'C123',
      ts: '123.45',
      thread_ts: '120.1',
      user: 'U123',
      files: [
        {
          id: 'F1',
          name: 'file.txt',
          url_private: 'https://files.slack.test/file',
        },
      ],
    };
    const unpack = (
      body: unknown,
      signal = new AbortController().signal,
      remainingMs = 5000,
    ) => {
      const classified = channel.inboundCodec.classify(
        { body, envelope_id: 'e' },
        scope,
      );
      if (classified.outcome !== 'supported')
        throw new Error('Expected supported Slack event');
      return channel.inboundCodec.unpack(
        { ...classified.event, receivedAt: '2026-01-01T00:00:00.000Z' } as any,
        { signal, remainingMs: () => remainingMs, origin: {} as any },
      );
    };
    const client = appRef.current.client;
    await expect(unpack({ event }, AbortSignal.abort())).rejects.toThrow();
    await expect(unpack({ event }, undefined, 0)).rejects.toThrow();
    expect(client.conversations.info).not.toHaveBeenCalled();
    client.conversations.info.mockRejectedValueOnce(
      new Error('channel offline'),
    );
    await expect(unpack({ event })).rejects.toThrow('channel offline');
    expect(download).not.toHaveBeenCalled();
    await expect(unpack({ event })).rejects.toThrow();
    expect(download).toHaveBeenCalledWith(
      event.files[0].url_private,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await expect(unpack({ event })).resolves.toMatchObject({
      outcome: 'message',
      value: {
        chatJid: 'sl:C123',
        message: {
          thread_id: '120.1',
          reply_to_message_id: '120.1',
          attachments: [{ storageRef: expect.any(String) }],
        },
      },
    });
    await expect(
      unpack({ event: { ...event, channel: 'C404' } }),
    ).resolves.toEqual({ outcome: 'dropped' });
    expect(opts.onChatMetadata).toHaveBeenCalledWith(
      'sl:C404',
      expect.any(String),
      'ops',
      'slack',
      true,
      { providerAccountId: 'slack_default' },
    );
    const command = {
      command: '/gantry',
      channel_id: 'C123',
      trigger_id: 'run',
      user_id: 'U2',
      text: 'status',
    };
    client.users.info.mockRejectedValueOnce(new Error('user offline'));
    await expect(unpack(command)).rejects.toThrow('user offline');
    await expect(unpack(command)).resolves.toMatchObject({
      outcome: 'message',
      value: {
        message: {
          id: 'run',
          content: '/gantry status',
          timestamp: '2026-01-01T00:00:00.000Z',
        },
      },
    });
    expect(opts.onMessage).not.toHaveBeenCalled();
  });

  it('createSlackChannel returns null when tokens are missing', async () => {
    const savedBot = process.env.SLACK_BOT_TOKEN;
    const savedApp = process.env.SLACK_APP_TOKEN;
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_APP_TOKEN;
    try {
      await expect(createSlackChannel(createOpts() as any)).resolves.toBeNull();
    } finally {
      if (savedBot !== undefined) process.env.SLACK_BOT_TOKEN = savedBot;
      if (savedApp !== undefined) process.env.SLACK_APP_TOKEN = savedApp;
    }
  });

  it('createSlackChannel returns a channel when Provider Account refs point at env tokens', async () => {
    const savedBot = process.env.SLACK_BOT_TOKEN;
    const savedApp = process.env.SLACK_APP_TOKEN;
    process.env.SLACK_BOT_TOKEN = 'xoxb-file-token';
    process.env.SLACK_APP_TOKEN = 'xapp-file-token';
    try {
      const channel = await createSlackChannel(createOpts() as any);
      expect(channel).toBeInstanceOf(SlackChannel);
    } finally {
      if (savedBot !== undefined) process.env.SLACK_BOT_TOKEN = savedBot;
      else delete process.env.SLACK_BOT_TOKEN;
      if (savedApp !== undefined) process.env.SLACK_APP_TOKEN = savedApp;
      else delete process.env.SLACK_APP_TOKEN;
    }
  });

  it('shows the thinking status in the reply thread and clears it at the end', async () => {
    vi.useFakeTimers();
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockResolvedValue({ ok: true });
    const jid = 'sl:C1234567890';
    const thread = '1710000000.000111';
    const status = (text: string, threadTs = thread) => [
      'agents.sessions.setStatus',
      { channel_id: 'C1234567890', thread_ts: threadTs, status: text },
    ];

    expect(channel.liveUx.typing).toBe('expiring');
    await channel.setTyping(jid, true, { threadId: thread });
    expect(apiCall.mock.calls).toEqual([status('processing')]);

    await channel.setTyping(jid, true, { threadId: thread });
    expect(apiCall).toHaveBeenCalledTimes(1);

    // Already processing: progress and the heartbeat add no Slack call.
    await channel.sendProgressUpdate(jid, 'Gathering context...', {
      threadId: thread,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await channel.setTyping(jid, true, { threadId: thread });
    expect(apiCall).toHaveBeenCalledTimes(1);

    await channel.sendMessage(jid, 'Here is the plan.', { threadId: thread });
    await vi.advanceTimersByTimeAsync(30_000);
    await channel.setTyping(jid, true, { threadId: thread });
    expect(apiCall).toHaveBeenCalledTimes(1);
    await channel.setTyping(jid, false, { threadId: thread });
    expect(apiCall).toHaveBeenCalledTimes(2);
    expect(apiCall).toHaveBeenLastCalledWith(...status('active'));

    const second = '1710000000.000222';
    await channel.setTyping(jid, true, { threadId: second });
    await channel.setTyping(jid, false, { threadId: second });
    expect(apiCall.mock.calls.slice(2)).toEqual([
      status('processing', second),
      status('active', second),
    ]);

    apiCall.mockClear();
    await channel.setTyping(jid, true);
    await channel.setTyping(jid, false);
    expect(apiCall).not.toHaveBeenCalled();
  });

  it('ends a failed turn active and does not mark it processing again', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockResolvedValue({ ok: true });
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.000111';

    await channel.setTyping(jid, true, { threadId });
    await channel.sendProgressUpdate(jid, 'I hit an issue.', {
      done: true,
      threadId,
    });
    await channel.setTyping(jid, true, { threadId });
    await channel.setTyping(jid, false, { threadId });

    expect(
      apiCall.mock.calls.map(([, input]) => (input as any).status),
    ).toEqual(['processing', 'active']);
  });

  it('skips the thinking status quietly for 10 minutes after Slack refuses it', async () => {
    vi.useFakeTimers();
    const platformError = (code: string) =>
      Object.assign(new Error(`An API error occurred: ${code}`), {
        code: 'slack_webapi_platform_error',
        data: { ok: false, error: code },
      });
    const jid = 'sl:C1234567890';
    const threads = ['1710000000.000111', '1710000000.000222'];
    const connect = async () => {
      vi.mocked(logger.warn).mockClear();
      const channel = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOptsWithApproverHook(['U_APPROVER']) as any,
      );
      await channel.connect();
      return { channel, apiCall: vi.mocked(appRef.current.client.apiCall) };
    };
    const refusals: Array<(code: string) => Promise<unknown>> = [
      (code) => Promise.reject(platformError(code)),
      (code) => Promise.resolve({ ok: false, error: code }),
    ];

    for (const refuse of refusals) {
      const { channel, apiCall } = await connect();
      apiCall.mockImplementation(async () => refuse('missing_scope') as any);
      for (let attempt = 0; attempt < 5; attempt += 1)
        for (const threadId of threads)
          await expect(
            channel.setTyping(jid, true, { threadId }),
          ).resolves.toBeUndefined();
      await channel.setTyping(jid, false, { threadId: threads[0] });
      expect(apiCall).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          channelId: 'C1234567890',
          threadTs: threads[0],
          slackError: 'missing_scope',
        }),
        expect.any(String),
      );

      // While the refusal holds, progress falls back to chat with no Slack call.
      expect(
        await channel.sendProgressUpdate(jid, 'Gathering context...', {
          threadId: threads[0],
        }),
      ).toBe(true);
      expect(apiCall).toHaveBeenCalledTimes(1);
      expect(appRef.current.client.chat.postMessage).toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(10 * 60_000 + 1);
      await channel.setTyping(jid, true, { threadId: threads[0] });
      expect(apiCall).toHaveBeenCalledTimes(2);
      await channel.disconnect();
    }

    // A refusal about one channel type leaves other channels alone.
    const { channel, apiCall } = await connect();
    apiCall.mockImplementation(async (_method, input: any) => {
      if (input.channel_id === 'C1234567890')
        throw platformError('method_not_supported_for_channel_type');
      return { ok: true };
    });
    await channel.setTyping(jid, true, { threadId: threads[0] });
    await channel.setTyping(jid, true, { threadId: threads[1] });
    await channel.setTyping('sl:D1234567890', true, { threadId: threads[0] });
    // C1234567890 asks the session method, then the old method once.
    expect(apiCall).toHaveBeenCalledTimes(3);

    // A transient failure is never latched: the dispatcher retries it, and
    // Slack is asked again once the short backoff ends.
    const retried = await connect();
    retried.apiCall.mockRejectedValue(platformError('ratelimited'));
    await expect(
      retried.channel.setTyping(jid, true, { threadId: threads[0] }),
    ).rejects.toThrow('ratelimited');
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(
      retried.channel.setTyping(jid, true, { threadId: threads[0] }),
    ).rejects.toThrow('ratelimited');
    expect(retried.apiCall).toHaveBeenCalledTimes(2);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('asks Slack rarely for the thinking status during a transient outage', async () => {
    vi.useFakeTimers();
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockRejectedValue(new Error('socket hang up'));
    const options = { threadId: '1710000000.000111' };

    // A four-second heartbeat for two minutes.
    let rejected = 0;
    for (let tick = 0; tick < 30; tick += 1) {
      await channel.setTyping('sl:C1234567890', true, options).catch(() => {
        rejected += 1;
      });
      await vi.advanceTimersByTimeAsync(4_000);
    }

    expect(apiCall.mock.calls.length).toBeLessThanOrEqual(4);
    expect(rejected).toBe(apiCall.mock.calls.length);
  });

  it('keeps the thinking line off after the final reply and Done progress', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockResolvedValue({ ok: true });
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.000111';

    await channel.setTyping(jid, true, { threadId });
    await channel.sendMessage(jid, 'Here is the plan.', { threadId });
    await channel.sendProgressUpdate(jid, 'Done.', { done: true, threadId });
    await channel.setTyping(jid, true, { threadId });
    await channel.setTyping(jid, false, { threadId });

    const statuses = apiCall.mock.calls
      .filter(([method]) => method === 'agents.sessions.setStatus')
      .map(([, input]) => (input as { status: string }).status);
    expect(statuses).toEqual(['processing', 'active']);
  });

  it('ends a channel thread turn with an active session status after the reply and Done progress', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockResolvedValue({ ok: true });
    const jid = 'sl:C1234567890';
    const mentionTs = '1710000000.000111';

    await channel.setTyping(jid, true, { threadId: mentionTs });
    await channel.sendMessage(jid, 'Here is the plan.', {
      threadId: mentionTs,
    });
    await channel.sendProgressUpdate(jid, 'Done.', {
      done: true,
      threadId: mentionTs,
    });
    await channel.setTyping(jid, true, { threadId: mentionTs });
    await channel.setTyping(jid, false, { threadId: mentionTs });

    const statusCalls = apiCall.mock.calls.filter(([method]) =>
      String(method).endsWith('.setStatus'),
    );
    expect(statusCalls.map(([method]) => method)).toEqual([
      'agents.sessions.setStatus',
      'agents.sessions.setStatus',
    ]);
    expect(statusCalls.map(([, input]) => input)).toEqual([
      { channel_id: 'C1234567890', thread_ts: mentionTs, status: 'processing' },
      { channel_id: 'C1234567890', thread_ts: mentionTs, status: 'active' },
    ]);
    expect(
      appRef.current.client.chat.postMessage.mock.invocationCallOrder[0],
    ).toBeLessThan(apiCall.mock.invocationCallOrder[1]!);
  });

  it('uses the thread status method with text when the session method is unavailable', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockImplementation(async (method: string) =>
      method === 'agents.sessions.setStatus'
        ? { ok: false, error: 'unknown_method' }
        : { ok: true },
    );
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.000111';

    await channel.setTyping(jid, true, { threadId });
    await channel.setTyping(jid, false, { threadId });

    expect(apiCall.mock.calls.map(([method]) => method)).toEqual([
      'agents.sessions.setStatus',
      'assistant.threads.setStatus',
      'assistant.threads.setStatus',
    ]);
    expect(
      apiCall.mock.calls.slice(1).map(([, input]) => (input as any).status),
    ).toEqual(['is thinking…', '']);
  });

  it('clears the thinking line at the end of a turn that replied', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockResolvedValue({ ok: true });
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.000111';

    await channel.setTyping(jid, true, { threadId });
    await channel.sendMessage(jid, 'Here is the plan.', { threadId });
    apiCall.mockClear();
    await channel.setTyping(jid, false, { threadId });

    expect(apiCall).toHaveBeenCalledTimes(1);
    expect(apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      expect.objectContaining({ status: 'active' }),
    );
  });

  it('shows the thinking line for a new turn after a reply that had no typing', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockResolvedValue({ ok: true });
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.000111';

    await channel.sendMessage(jid, 'A late note.', { threadId });
    apiCall.mockClear();
    await channel.setTyping(jid, true, { threadId });

    expect(apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      expect.objectContaining({ status: 'processing' }),
    );
  });

  it('retries the active write after the turn-end write fails', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockResolvedValue({ ok: true });
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.000111';

    await channel.setTyping(jid, true, { threadId });
    await channel.sendMessage(jid, 'Here is the plan.', { threadId });
    apiCall.mockRejectedValueOnce(new Error('network down'));
    apiCall.mockRejectedValueOnce(new Error('network down'));
    await expect(channel.setTyping(jid, false, { threadId })).rejects.toThrow(
      'network down',
    );
    apiCall.mockClear();
    await channel.setTyping(jid, false, { threadId });

    expect(apiCall).toHaveBeenCalledTimes(1);
    expect(apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      expect.objectContaining({ status: 'active' }),
    );
  });

  it('sets the session active at turn end even while another thread refusal latches the channel', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockResolvedValue({ ok: true });
    const jid = 'sl:C1234567890';
    const first = '1710000000.000111';
    const second = '1710000000.000222';

    await channel.setTyping(jid, true, { threadId: first });
    apiCall.mockResolvedValue({ ok: false, error: 'channel_not_found' });
    await channel.setTyping(jid, true, { threadId: second });
    apiCall.mockClear();
    apiCall.mockResolvedValue({ ok: true });
    await channel.setTyping(jid, false, { threadId: first });

    expect(apiCall).toHaveBeenCalledWith('agents.sessions.setStatus', {
      channel_id: 'C1234567890',
      thread_ts: first,
      status: 'active',
    });
  });

  it('does not mark a finished turn processing from late progress or a waiting notice', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockResolvedValue({ ok: true });
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.000111';

    await channel.setTyping(jid, true, { threadId });
    await channel.sendMessage(jid, 'Here is the plan.', { threadId });
    await channel.setTyping(jid, false, { threadId });
    await channel.sendProgressUpdate(jid, 'Still working...', { threadId });
    await channel.sendProgressUpdate(jid, 'Waiting for your input.', {
      threadId,
      replaceOnly: true,
    });

    expect(
      apiCall.mock.calls.map(([, input]) => (input as any).status),
    ).toEqual(['processing', 'active']);
  });

  it('asks the thread status method once when the session method is refused, then keeps using it for that channel only', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const apiCall = vi.mocked(appRef.current.client.apiCall);
    apiCall.mockImplementation(async (method: string, input: any) =>
      method === 'agents.sessions.setStatus' &&
      input.channel_id === 'C1234567890'
        ? { ok: false, error: 'some_new_refusal' }
        : { ok: true },
    );
    const threadId = '1710000000.000111';

    await channel.setTyping('sl:C1234567890', true, { threadId });
    await channel.setTyping('sl:C1234567890', false, { threadId });
    await channel.setTyping('sl:C0987654321', true, { threadId });

    expect(apiCall.mock.calls.map(([method]) => method)).toEqual([
      'agents.sessions.setStatus',
      'assistant.threads.setStatus',
      'assistant.threads.setStatus',
      'agents.sessions.setStatus',
    ]);
  });

  it('distrusts Slack history on socket close and successful reconnect without delivery middleware', async () => {
    const order: string[] = [];
    const distrustHistoryCoverage = vi.fn(() => {
      order.push('distrust');
    });
    const setHistoryCoverageInboundActive = vi.fn();
    const channelOpts = {
      ...createOptsWithApproverHook([]),
      inboundProviderAccountIds: ['slack-one', 'slack-two'],
      distrustHistoryCoverage,
      setHistoryCoverageInboundActive,
    };
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      channelOpts as any,
    );
    await channel.connect();

    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_CONNECTED_EVENT);
    expect(distrustHistoryCoverage).not.toHaveBeenCalled();
    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_RECONNECT_EVENT);
    order.push('transport down');
    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_CONNECTED_EVENT);
    order.push('delivery remains unblocked');

    expect(distrustHistoryCoverage).toHaveBeenCalledTimes(2);
    expect(distrustHistoryCoverage).toHaveBeenNthCalledWith(1, [
      'slack-one',
      'slack-two',
    ]);
    expect(distrustHistoryCoverage).toHaveBeenNthCalledWith(2, [
      'slack-one',
      'slack-two',
    ]);
    expect(appRef.current.middleware).toHaveLength(0);
    expect(setHistoryCoverageInboundActive.mock.calls).toEqual([
      [['slack-one', 'slack-two'], true],
      [['slack-one', 'slack-two'], false],
      [['slack-one', 'slack-two'], true],
    ]);
    expect(order).toEqual([
      'distrust',
      'transport down',
      'distrust',
      'delivery remains unblocked',
    ]);
  });

  it('never marks an interaction-only Slack socket inbound-live', async () => {
    const distrustHistoryCoverage = vi.fn();
    const setHistoryCoverageInboundActive = vi.fn();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOpts(),
      distrustHistoryCoverage,
      setHistoryCoverageInboundActive,
    } as any);

    await channel.connect({ inbound: false, interactionCallbacks: true });
    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_CONNECTED_EVENT);
    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_RECONNECT_EVENT);
    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_DISCONNECTED_EVENT);

    expect(setHistoryCoverageInboundActive).not.toHaveBeenCalled();
    expect(distrustHistoryCoverage).not.toHaveBeenCalled();
  });

  it('clears Slack inbound liveness before a clean channel disconnect', async () => {
    const order: string[] = [];
    const distrustHistoryCoverage = vi.fn(() => order.push('distrust'));
    const setHistoryCoverageInboundActive = vi.fn(
      (_providerAccountIds: readonly string[], active: boolean) =>
        order.push(active ? 'active' : 'inactive'),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOpts(),
      distrustHistoryCoverage,
      setHistoryCoverageInboundActive,
    } as any);
    await channel.connect();
    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_CONNECTED_EVENT);
    order.length = 0;

    await channel.disconnect();
    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_CONNECTED_EVENT);

    expect(order).toEqual(['inactive', 'distrust']);
  });

  it('clears Slack inbound liveness on terminal disconnect and re-fences later activation', async () => {
    const order: string[] = [];
    const distrustHistoryCoverage = vi.fn(() => order.push('distrust'));
    const setHistoryCoverageInboundActive = vi.fn(
      (_providerAccountIds: readonly string[], active: boolean) =>
        order.push(active ? 'active' : 'inactive'),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOpts(),
      distrustHistoryCoverage,
      setHistoryCoverageInboundActive,
    } as any);
    await channel.connect();
    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_CONNECTED_EVENT);
    order.length = 0;

    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_DISCONNECTED_EVENT);
    socketReceiverRef.current.emit(SLACK_SOCKET_MODE_CONNECTED_EVENT);

    expect(order).toEqual(['inactive', 'distrust', 'distrust', 'active']);
  });

  it('distrusts Slack history when a direct Bolt handler fails', async () => {
    const distrustHistoryCoverage = vi.fn();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOpts(),
      providerAccountId: 'slack-one',
      distrustHistoryCoverage,
    } as any);
    await channel.connect();

    await appRef.current.errorHandler(new Error('direct handler rejected'));

    expect(distrustHistoryCoverage).toHaveBeenCalledWith(['slack-one']);
  });

  it('does not distrust history for an interaction-only Slack handler failure', async () => {
    const distrustHistoryCoverage = vi.fn();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOpts(),
      providerAccountId: 'slack-one',
      distrustHistoryCoverage,
    } as any);
    await channel.connect({ inbound: false, interactionCallbacks: true });

    await appRef.current.errorHandler(new Error('interaction rejected'));

    expect(distrustHistoryCoverage).not.toHaveBeenCalled();
  });

  it('does not register Slack deletion routing on an interaction-only connection', async () => {
    const onMessageAttachmentsDeleted = vi.fn(async () => undefined);
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOpts(),
      onMessageAttachmentsDeleted,
    } as any);

    await channel.connect({ inbound: false, interactionCallbacks: true });

    expect(appRef.current.eventHandlers.get('message')).toBeUndefined();
    expect(onMessageAttachmentsDeleted).not.toHaveBeenCalled();
  });

  it('routes Slack deletion callback failures through the Bolt error path', async () => {
    const callbackError = new Error('tombstone rejected');
    const onMessageAttachmentsDeleted = vi.fn(async () => {
      throw callbackError;
    });
    const distrustHistoryCoverage = vi.fn();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOpts(),
      providerAccountId: 'slack-one',
      onMessageAttachmentsDeleted,
      distrustHistoryCoverage,
    } as any);
    await channel.connect();
    const handler = appRef.current.eventHandlers.get('message')?.[0];

    try {
      await handler!({
        event: {
          subtype: 'message_deleted',
          channel: 'C123',
          ts: 'event-ts',
          deleted_ts: 'deleted-ts',
        },
      });
    } catch (err) {
      await appRef.current.errorHandler(err as Error);
    }

    expect(onMessageAttachmentsDeleted).toHaveBeenCalledOnce();
    expect(distrustHistoryCoverage).toHaveBeenCalledWith(['slack-one']);
    expect(logger.error).toHaveBeenCalledWith(
      { err: callbackError },
      'Slack app error',
    );
  });

  it('adds Slack reactions idempotently', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{"ok":true}'));
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect({ inbound: false });

    await channel.addReaction('sl:C1234567890', '1710000000.000100', 'seen');
    await channel.addReaction('sl:C1234567890', '1710000000.000100', 'seen');

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://slack.com/api/reactions.add',
      expect.objectContaining({
        method: 'POST',
        body: new URLSearchParams({
          channel: 'C1234567890',
          timestamp: '1710000000.000100',
          name: 'eyes',
        }),
      }),
    );
  });

  it('removes Slack reactions and permits the same reaction to be re-added', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{"ok":true}'));
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect({ inbound: false });

    await channel.addReaction('sl:C1234567890', '1710000000.000100', 'seen');
    await channel.removeReaction('sl:C1234567890', '1710000000.000100', 'seen');
    await channel.addReaction('sl:C1234567890', '1710000000.000100', 'seen');

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://slack.com/api/reactions.add',
      'https://slack.com/api/reactions.remove',
      'https://slack.com/api/reactions.add',
    ]);
  });

  it('invalidates Slack reaction cache before failed forced add and remove repairs', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{"ok":true}'));
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect({ inbound: false });

    await channel.addReaction('sl:C1234567890', '1710000000.000100', 'seen');
    fetchMock.mockResolvedValueOnce(
      new Response('{"ok":false,"error":"internal_error"}'),
    );
    await expect(
      channel.removeReaction('sl:C1234567890', '1710000000.000100', 'seen', {
        reconcile: true,
      }),
    ).rejects.toThrow('Slack live UX request failed: internal_error');
    await channel.addReaction('sl:C1234567890', '1710000000.000100', 'seen');

    fetchMock.mockResolvedValueOnce(
      new Response('{"ok":false,"error":"internal_error"}'),
    );
    await expect(
      channel.addReaction('sl:C1234567890', '1710000000.000100', 'seen', {
        reconcile: true,
      }),
    ).rejects.toThrow('Slack live UX request failed: internal_error');
    await channel.addReaction('sl:C1234567890', '1710000000.000100', 'seen');

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://slack.com/api/reactions.add',
      'https://slack.com/api/reactions.remove',
      'https://slack.com/api/reactions.add',
      'https://slack.com/api/reactions.add',
      'https://slack.com/api/reactions.add',
    ]);
  });

  it('persists standalone metadata for Slack group discovery without a message', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.list.mockResolvedValueOnce({
      channels: [{ id: 'C_DISCOVERED', name: 'discovered-team' }],
      response_metadata: { next_cursor: '' },
    });

    await channel.syncGroups(true);

    expect(opts.onChatMetadata).toHaveBeenCalledWith(
      'sl:C_DISCOVERED',
      expect.any(String),
      'discovered-team',
      'slack',
      true,
      { providerAccountId: 'slack_default' },
    );
    expect(opts.onMessage).not.toHaveBeenCalled();
  });

  it('persists standalone metadata for unregistered Slack group messages', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    expect(handlers.length).toBeGreaterThan(0);
    await handlers[0]({
      event: {
        channel: 'C9999999999',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'hello',
      },
    });

    expect(opts.onChatMetadata).toHaveBeenCalledWith(
      'sl:C9999999999',
      expect.any(String),
      'ops',
      'slack',
      true,
      { providerAccountId: 'slack_default' },
    );
    expect(opts.onMessage).not.toHaveBeenCalled();
  });

  it('rate-limits unregistered Slack conversation drop logs per chat', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const handler = appRef.current.eventHandlers.get('message')?.[0];
    expect(handler).toBeDefined();
    const event = {
      channel: 'C987654321',
      ts: '1710000000.000100',
      user: 'U123',
      text: 'hello',
    };

    await handler!({ event });
    await handler!({ event });

    const dropLogs = () =>
      vi
        .mocked(logger.info)
        .mock.calls.filter(
          ([, message]) =>
            message === 'Message from unregistered Slack conversation',
        );
    expect(dropLogs()).toHaveLength(1);
    expect(dropLogs()[0]?.[0]).toEqual(
      expect.objectContaining({
        provider: 'slack',
        chatId: 'C987654321',
      }),
    );

    now += 60_000;
    await handler!({ event });

    expect(dropLogs()).toHaveLength(2);
  });

  it('delivers unregistered Slack DMs to the shared persistence policy', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'D123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'hello',
      },
    });

    expect(opts.onChatMetadata).toHaveBeenCalledWith(
      'sl:D123',
      expect.any(String),
      'ops',
      'slack',
      false,
      { providerAccountId: 'slack_default' },
    );
    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:D123',
      expect.objectContaining({
        chat_jid: 'sl:D123',
        provider: 'slack',
        sender: 'U123',
        content: 'hello',
      }),
    );
  });

  it('delivers Slack messages for registered conversations', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', null, null, 'slack_default')]: {
        folder: 'slack_ops',
        name: 'Ops',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    expect(handlers.length).toBeGreaterThan(0);
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'hello',
      },
    });

    expect(opts.onChatMetadata).not.toHaveBeenCalled();
    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        chat_jid: 'sl:C123',
        name: 'ops',
        isGroup: true,
        sender: 'U123',
        sender_name: 'Alice',
        content: 'hello',
      }),
    );
  });

  it('delivers Slack messages for agent-qualified conversations', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
          trigger: '@Ops',
        },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '<@U_BOT> list projects',
      },
    });

    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        chat_jid: 'sl:C123',
        content: '@Ops list projects',
        thread_id: undefined,
      }),
    );
  });

  it('matches Slack message routes only for the connected provider account', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
          trigger: '@Ops',
        },
      [makeAgentThreadQueueKey('sl:C123', 'agent:sales', null, 'slack_other')]:
        {
          folder: 'slack_sales',
          name: 'Sales',
          trigger: '@Sales',
        },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '<@U_BOT> list projects',
      },
    });

    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({ content: '@Ops list projects' }),
    );
  });

  it('treats duplicate Slack route aliases for one agent as one route', async () => {
    const opts = createOpts();
    const route = {
      folder: 'slack_ops',
      name: 'Ops',
      trigger: '@Ops',
      providerAccountId: 'slack_default',
    };
    opts.conversationRoutes.mockReturnValue({
      'sl:C123': route,
      [makeAgentThreadQueueKey('sl:C123', 'agent:slack_ops')]: route,
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:slack_ops',
        null,
        'slack_default',
      )]: route,
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '<@U_BOT> list projects',
      },
    });

    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        content: '@Ops list projects',
        providerAccountId: 'slack_default',
        thread_id: undefined,
      }),
    );
  });

  it('matches shared Slack inbound routes under the target provider account', async () => {
    const opts = {
      ...createOpts(),
      providerAccountId: 'slack_alpha',
      inboundProviderAccountIds: ['slack_alpha', 'slack_beta'],
    };
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:sales', null, 'slack_beta')]: {
        folder: 'slack_sales',
        name: 'Sales',
        trigger: '@Sales',
        providerAccountId: 'slack_beta',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '<@U_BOT> list projects',
      },
    });

    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        content: '@Sales list projects',
        providerAccountId: 'slack_beta',
      }),
    );
  });

  it('downloads shared Slack inbound attachments for a single non-primary route', async () => {
    const opts = {
      ...createOpts(),
      providerAccountId: 'slack_alpha',
      inboundProviderAccountIds: ['slack_alpha', 'slack_beta'],
    };
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:sales', null, 'slack_beta')]: {
        folder: 'slack_sales',
        name: 'Sales',
        trigger: '@Sales',
        providerAccountId: 'slack_beta',
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
      }),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'see file',
        files: [
          {
            id: 'F123',
            name: 'report.pdf',
            mimetype: 'application/pdf',
            url_private_download: 'https://files.slack.test/report.pdf',
          },
        ],
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        providerAccountId: 'slack_beta',
        attachments: [
          expect.objectContaining({
            externalId: 'F123',
            storageRef: expect.stringMatching(
              /^attachments\/[a-f0-9]{16}-report\.pdf$/,
            ),
          }),
        ],
      }),
    );
    const storageRef =
      opts.onMessage.mock.calls[0][1].attachments[0].storageRef;
    expect(
      fs.readFileSync(
        path.join(slackWorkspace.root, 'slack_sales', ...storageRef.split('/')),
      ),
    ).toEqual(Buffer.alloc(8));
  });

  it('leaves ambiguous shared Slack inbound messages unscoped for account fanout', async () => {
    const opts = {
      ...createOpts(),
      providerAccountId: 'slack_alpha',
      inboundProviderAccountIds: ['slack_alpha', 'slack_beta'],
    };
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_alpha')]: {
        folder: 'slack_ops',
        name: 'Ops',
        trigger: '@Ops',
        providerAccountId: 'slack_alpha',
      },
      [makeAgentThreadQueueKey('sl:C123', 'agent:sales', null, 'slack_beta')]: {
        folder: 'slack_sales',
        name: 'Sales',
        trigger: '@Sales',
        providerAccountId: 'slack_beta',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '<@U_BOT> list projects',
      },
    });

    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.not.objectContaining({ providerAccountId: expect.any(String) }),
    );
  });

  it('does not treat a Slack thread route as a whole channel route', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:ops',
        '1710000000.000111',
        'slack_default',
      )]: {
        folder: 'slack_thread',
        name: 'Ops Thread',
        trigger: '@Ops',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '<@U_BOT> list projects',
      },
    });

    expect(decoded).not.toHaveBeenCalled();
  });

  it('delivers Slack thread messages for exact agent-qualified thread routes', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:ops',
        '1710000000.000111',
        'slack_default',
      )]: {
        folder: 'slack_thread',
        name: 'Ops Thread',
        trigger: '@Ops',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000222',
        thread_ts: '1710000000.000111',
        user: 'U123',
        text: 'thread reply',
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        chat_jid: 'sl:C123',
        content: 'thread reply',
        thread_id: '1710000000.000111',
      }),
    );
  });

  it('delivers Slack messages for multi-agent conversations', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
          providerAccountId: 'slack_default',
        },
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:sales',
        null,
        'slack_default',
      )]: {
        folder: 'slack_sales',
        name: 'Sales',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'hello',
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        chat_jid: 'sl:C123',
        content: 'hello',
        thread_id: undefined,
      }),
    );
  });

  it('keeps top-level multi-agent mentions in channel scope', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
          providerAccountId: 'slack_default',
        },
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:sales',
        null,
        'slack_default',
      )]: {
        folder: 'slack_sales',
        name: 'Sales',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '@Ops status',
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        chat_jid: 'sl:C123',
        content: '@Ops status',
        thread_id: undefined,
      }),
    );
  });

  it('keeps ambiguous multi-agent trigger messages root-scoped', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
        },
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:triage',
        null,
        'slack_default',
      )]: {
        folder: 'slack_triage',
        name: 'Triage',
        trigger: '@Ops',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '@Ops status',
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        chat_jid: 'sl:C123',
        content: '@Ops status',
        thread_id: undefined,
      }),
    );
  });

  it('strips the Slack bot mention before multi-agent trigger matching', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
        },
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:sales',
        null,
        'slack_default',
      )]: {
        folder: 'slack_sales',
        name: 'Sales',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '<@U_BOT> @Ops status',
      },
    });

    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        chat_jid: 'sl:C123',
        content: '@Ops status',
        thread_id: undefined,
      }),
    );
  });

  it('delivers /gantry slash commands through the normal command parser path', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', null, null, 'slack_default')]: {
        folder: 'slack_ops',
        name: 'Ops',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    const ack = vi.fn();
    await receive({
      ack,
      command: {
        channel_id: 'C123',
        user_id: 'U123',
        user_name: 'alice',
        text: 'status',
        trigger_id: 'trigger-1',
      },
    });

    expect(ack).toHaveBeenCalled();
    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        chat_jid: 'sl:C123',
        provider: 'slack',
        sender: 'U123',
        content: '/gantry status',
        external_message_id: 'trigger-1',
      }),
    );
  });

  it('persists standalone metadata for unrouted Slack slash commands without a message', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      ack: vi.fn(),
      command: {
        channel_id: 'C_UNROUTED',
        user_id: 'U123',
        user_name: 'alice',
        text: 'status',
        trigger_id: 'trigger-unrouted',
      },
    });

    expect(opts.onChatMetadata).toHaveBeenCalledWith(
      'sl:C_UNROUTED',
      expect.any(String),
      'ops',
      'slack',
      true,
      { providerAccountId: 'slack_default' },
    );
    expect(decoded).not.toHaveBeenCalled();
  });

  it('delivers /gantry slash commands for a single agent-qualified route', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
        },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      ack: vi.fn(),
      command: {
        channel_id: 'C123',
        user_id: 'U123',
        user_name: 'alice',
        text: 'status',
        trigger_id: 'trigger-1',
      },
    });

    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({ content: '/gantry status' }),
    );
  });

  it('matches Slack slash command routes only for the connected provider account', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
        },
      [makeAgentThreadQueueKey('sl:C123', 'agent:sales', null, 'slack_other')]:
        {
          folder: 'slack_sales',
          name: 'Sales',
        },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      ack: vi.fn(),
      command: {
        channel_id: 'C123',
        user_id: 'U123',
        user_name: 'alice',
        text: 'status',
        trigger_id: 'trigger-1',
      },
    });

    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({ content: '/gantry status' }),
    );
  });

  it('ignores ambiguous Slack slash commands without an agent selector', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
        },
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:sales',
        null,
        'slack_default',
      )]: {
        folder: 'slack_sales',
        name: 'Sales',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      ack: vi.fn(),
      command: {
        channel_id: 'C123',
        user_id: 'U123',
        user_name: 'alice',
        text: 'status',
        trigger_id: 'trigger-1',
      },
    });

    expect(decoded).not.toHaveBeenCalled();
  });

  it('delivers /gantry slash commands with an agent selector in multi-agent conversations', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
        },
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:sales',
        null,
        'slack_default',
      )]: {
        folder: 'slack_sales',
        name: 'Sales',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      ack: vi.fn(),
      command: {
        channel_id: 'C123',
        user_id: 'U123',
        user_name: 'alice',
        text: '@Ops status',
        trigger_id: 'trigger-1',
      },
    });

    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({ content: '@Ops /gantry status' }),
    );
  });

  it('does not route slash commands through thread-scoped routes', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:ops',
        '1710000000.000111',
        'slack_default',
      )]: {
        folder: 'slack_thread',
        name: 'Ops Thread',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      ack: vi.fn(),
      command: {
        channel_id: 'C123',
        user_id: 'U123',
        user_name: 'alice',
        text: 'status',
        trigger_id: 'trigger-1',
      },
    });

    expect(decoded).not.toHaveBeenCalled();
  });

  it('keeps top-level Slack channel messages in channel scope', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', null, null, 'slack_default')]: {
        folder: 'slack_ops',
        name: 'Ops',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '<@U_BOT> list projects',
      },
    });

    expect(decoded).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        external_message_id: '1710000000.000100',
        thread_id: undefined,
        content: '@Ops list projects',
        reply_to_message_id: undefined,
      }),
    );
  });

  it('normalizes only the authenticated Slack bot mention before command parsing', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', null, null, 'slack_default')]: {
        folder: 'slack_ops',
        name: 'Ops',
        trigger: '@Gantry',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '<@U_BOT> !new',
      },
    });
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000200',
        user: 'U123',
        text: '<@U_OTHER> !new',
      },
    });

    expect(decoded).toHaveBeenNthCalledWith(
      1,
      'sl:C123',
      expect.objectContaining({ content: '@Gantry !new' }),
    );
    expect(decoded).toHaveBeenNthCalledWith(
      2,
      'sl:C123',
      expect.objectContaining({ content: '<@U_OTHER> !new' }),
    );
  });

  it('strips only the leading Slack bot invocation and preserves the rest of the message', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', null, null, 'slack_default')]: {
        folder: 'slack_ops',
        name: 'Ops',
        trigger: '@Gantry',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const { receive, decoded } = savedSlackInput(channel, opts);
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000300',
        thread_ts: '1710000000.000100',
        user: 'U123',
        text: 'yes <@U_BOT> you can request permission',
      },
    });
    await receive({
      event: {
        channel: 'C123',
        ts: '1710000000.000400',
        user: 'U123',
        text: '<@U_BOT>: deploy  now',
      },
    });

    expect(decoded).toHaveBeenNthCalledWith(
      1,
      'sl:C123',
      expect.objectContaining({
        content: 'yes <@U_BOT> you can request permission',
        thread_id: '1710000000.000100',
      }),
    );
    expect(decoded).toHaveBeenNthCalledWith(
      2,
      'sl:C123',
      expect.objectContaining({ content: '@Gantry deploy  now' }),
    );
  });

  it('keeps Slack thread replies in the root thread without requiring a new root', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', null, null, 'slack_default')]: {
        folder: 'slack_ops',
        name: 'Ops',
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000001.000200',
        thread_ts: '1710000000.000100',
        user: 'U123',
        text: 'continue without tag',
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        external_message_id: '1710000001.000200',
        thread_id: '1710000000.000100',
        reply_to_message_id: '1710000000.000100',
      }),
    );
  });

  it('hydrates top-level Slack context with conversations.history', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.history.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          user: 'U123',
          text: 'first',
        },
        {
          channel: 'C123',
          ts: '1710000001.000200',
          user: 'U123',
          text: 'second',
        },
      ],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:02.000Z',
        external_message_id: '1710000002.000300',
      },
      limits: { channelMessages: 1, threadMessages: 50 },
    });

    expect(appRef.current.client.conversations.history).toHaveBeenCalledWith({
      channel: 'C123',
      latest: '1710000002.000300',
      inclusive: false,
      limit: 1,
    });
    expect(result).toMatchObject({
      providerId: 'slack',
      attempted: true,
      messages: [
        expect.objectContaining({
          chat_jid: 'sl:C123',
          provider: 'slack',
          content: 'first',
          external_message_id: '1710000000.000100',
          thread_id: undefined,
        }),
      ],
    });
  });

  it('reports non-exhausted Slack channel coverage when history has more pages', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.history.mockResolvedValueOnce({
      ok: true,
      has_more: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          user: 'U123',
          text: 'first',
        },
        {
          channel: 'C123',
          ts: '1710000001.000200',
          user: 'U123',
          text: 'second',
        },
      ],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:02.000Z',
        external_message_id: '1710000002.000300',
      },
      limits: { channelMessages: 1, threadMessages: 50 },
    });

    expect(result.messages).toEqual([
      {
        id: '1710000000.000100',
        chat_jid: 'sl:C123',
        provider: 'slack',
        sender: 'U123',
        sender_name: 'Alice',
        content: 'first',
        timestamp: '2024-03-09T16:00:00.000Z',
        is_from_me: false,
        is_bot_message: false,
        external_message_id: '1710000000.000100',
        thread_id: undefined,
        reply_to_message_id: undefined,
      },
    ]);
    expect(result.coverage).toEqual({
      requestedLatestMessage: {
        externalMessageId: '1710000002.000300',
        timestamp: '2024-03-09T16:00:02.000Z',
      },
      scope: 'channel',
      requests: [
        {
          role: 'channel',
          limit: 1,
          effectiveBounds: { cursor: '1710000002.000300' },
          rawMessageCount: 2,
          pagination: {
            kind: 'server_confirmed',
            hasMore: true,
            hadCursor: false,
          },
        },
      ],
      completeness: { kind: 'server_confirmed', exhausted: false },
      deliveredMessageCount: 1,
      threadRoot: 'not_applicable',
    });
    expect(
      result.messages?.map(({ external_message_id, content }) => ({
        external_message_id,
        content,
      })),
    ).toEqual([
      {
        external_message_id: '1710000000.000100',
        content: 'first',
      },
    ]);
  });

  it('hydrates edited top-level Slack history messages with current text', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.history.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          user: 'U123',
          text: 'current edited text',
          edited: {
            user: 'U123',
            ts: '1710000000.000150',
          },
        },
        {
          channel: 'C123',
          ts: '1710000001.000200',
          user: 'U123',
          text: 'deleted text must stay excluded',
          subtype: 'message_deleted',
          edited: {
            user: 'U123',
            ts: '1710000001.000250',
          },
        },
      ],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:02.000Z',
        external_message_id: '1710000002.000300',
      },
      limits: { channelMessages: 10, threadMessages: 50 },
    });

    expect(result.messages).toEqual([
      expect.objectContaining({
        chat_jid: 'sl:C123',
        provider: 'slack',
        sender: 'U123',
        content: 'current edited text',
        external_message_id: '1710000000.000100',
      }),
    ]);
  });

  it('derives Slack latest cursors from slash command message timestamps', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.history.mockResolvedValueOnce({
      ok: true,
      messages: [],
    });
    appRef.current.client.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [],
    });
    const latestMessage = {
      id: 'current',
      timestamp: '2024-03-09T16:00:02.123Z',
      external_message_id: 'trigger-1',
      thread_id: '1710000000.000100',
    };

    const channelResult = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      latestMessage,
      limits: { channelMessages: 5, threadMessages: 5 },
    });
    const threadResult = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage,
      limits: { channelMessages: 5, threadMessages: 5 },
    });

    const historyLatest =
      appRef.current.client.conversations.history.mock.calls[0]?.[0].latest;
    const repliesLatest =
      appRef.current.client.conversations.replies.mock.calls[0]?.[0].latest;
    expect(historyLatest).toBe('1710000002.123000');
    expect(repliesLatest).toBe('1710000002.123000');
    expect(historyLatest).toMatch(/^\d+\.\d+$/);
    expect(repliesLatest).toMatch(/^\d+\.\d+$/);
    expect(historyLatest).not.toBe('trigger-1');
    expect(repliesLatest).not.toBe('trigger-1');
    expect(channelResult.coverage?.requests[0]?.effectiveBounds).toEqual({
      cursor: '1710000002.123000',
    });
    expect(threadResult.coverage?.requests[0]?.effectiveBounds).toEqual({
      cursor: '1710000002.123000',
    });
  });

  it('hydrates Slack bot_message history and only marks configured self messages', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.history.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          subtype: 'bot_message',
          bot_id: 'B_THIRD_PARTY',
          text: 'deploy finished',
        },
        {
          channel: 'C123',
          ts: '1710000001.000200',
          subtype: 'bot_message',
          user: 'U_BOT',
          bot_id: 'B_GANTRY',
          text: 'Gantry summary',
        },
      ],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:02.000Z',
        external_message_id: '1710000002.000300',
      },
      limits: { channelMessages: 2, threadMessages: 50 },
    });

    expect(result.messages).toEqual([
      expect.objectContaining({
        sender: 'B_THIRD_PARTY',
        content: 'deploy finished',
        is_from_me: false,
        is_bot_message: false,
      }),
      expect.objectContaining({
        sender: 'U_BOT',
        content: 'Gantry summary',
        is_from_me: true,
        is_bot_message: true,
        delivery_status: 'sent',
      }),
    ]);
    expect(result.messages?.[0]).not.toHaveProperty('delivery_status');
  });

  it('hydrates Slack file metadata without downloading historical attachments', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.history.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          user: 'U123',
          text: '',
          files: [
            {
              id: 'F_IMAGE',
              name: 'screen.png',
              mimetype: 'image/png',
              size: 4096,
              url_private_download: 'https://files.slack.test/screen.png',
            },
          ],
        },
        {
          channel: 'C123',
          ts: '1710000001.000200',
          user: 'U123',
          text: 'report attached',
          files: [
            {
              id: 'F_FILE',
              title: 'report.pdf',
              mimetype: 'application/pdf',
              size: 8192,
            },
          ],
        },
      ],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:02.000Z',
        external_message_id: '1710000002.000300',
      },
      limits: { channelMessages: 2, threadMessages: 50 },
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.messages?.[0]?.attachments).toEqual([
      {
        id: 'slack-file:F_IMAGE',
        kind: 'image',
        contentType: 'image/png',
        sizeBytes: 4096,
        externalId: 'F_IMAGE',
        file_name: 'screen.png',
        provider_fetch: {
          provider: 'slack',
          kind: 'file_id',
          id: 'F_IMAGE',
        },
      },
    ]);
    expect(result.messages?.[1]?.attachments).toEqual([
      {
        id: 'slack-file:F_FILE',
        kind: 'file',
        contentType: 'application/pdf',
        sizeBytes: 8192,
        externalId: 'F_FILE',
        file_name: 'report.pdf',
        provider_fetch: {
          provider: 'slack',
          kind: 'file_id',
          id: 'F_FILE',
        },
      },
    ]);
    expect(result.messages).toEqual([
      expect.objectContaining({
        content:
          'Attachment: screen.png (gantry_attachment=slack-file:F_IMAGE, content_type=image/png)',
        attachments: [
          expect.objectContaining({
            kind: 'image',
            contentType: 'image/png',
            sizeBytes: 4096,
            externalId: 'F_IMAGE',
          }),
        ],
      }),
      expect.objectContaining({
        content:
          'report attached\nAttachment: report.pdf (gantry_attachment=slack-file:F_FILE, content_type=application/pdf)',
        attachments: [
          expect.objectContaining({
            kind: 'file',
            contentType: 'application/pdf',
            sizeBytes: 8192,
            externalId: 'F_FILE',
          }),
        ],
      }),
    ]);
  });

  it('preserves Slack history self-thread roots in top-level context', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.history.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          thread_ts: '1710000000.000100',
          user: 'U123',
          text: 'root with replies',
        },
        {
          channel: 'C123',
          ts: '1710000001.000200',
          thread_ts: '1710000000.000100',
          user: 'U456',
          text: 'reply already in history',
        },
      ],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:02.000Z',
        external_message_id: '1710000002.000300',
      },
      limits: { channelMessages: 2, threadMessages: 50 },
    });

    expect(result.messages).toEqual([
      expect.objectContaining({
        external_message_id: '1710000000.000100',
        thread_id: '1710000000.000100',
        reply_to_message_id: undefined,
      }),
      expect.objectContaining({
        external_message_id: '1710000001.000200',
        thread_id: '1710000000.000100',
        reply_to_message_id: '1710000000.000100',
      }),
    ]);
  });

  it('hydrates Slack thread context with conversations.replies and canonical thread_id', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          thread_ts: '1710000000.000100',
          user: 'U123',
          text: 'root',
        },
        {
          channel: 'C123',
          ts: '1710000001.000200',
          thread_ts: '1710000000.000100',
          user: 'U456',
          text: 'reply',
        },
      ],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:02.000Z',
        external_message_id: '1710000002.000300',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 2 },
    });

    expect(appRef.current.client.conversations.replies).toHaveBeenCalledWith({
      channel: 'C123',
      ts: '1710000000.000100',
      latest: '1710000002.000300',
      inclusive: false,
      limit: 2,
    });
    expect(result.messages).toEqual([
      expect.objectContaining({
        external_message_id: '1710000000.000100',
        thread_id: '1710000000.000100',
        reply_to_message_id: undefined,
      }),
      expect.objectContaining({
        external_message_id: '1710000001.000200',
        thread_id: '1710000000.000100',
        reply_to_message_id: '1710000000.000100',
      }),
    ]);
  });

  it('reports exhausted Slack thread coverage from a single full-range replies page', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.replies.mockResolvedValueOnce({
      ok: true,
      has_more: false,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          thread_ts: '1710000000.000100',
          user: 'U123',
          text: 'root',
        },
        {
          channel: 'C123',
          ts: '1710000001.000200',
          thread_ts: '1710000000.000100',
          user: 'U456',
          text: 'reply',
        },
      ],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:02.000Z',
        external_message_id: '1710000002.000300',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 2 },
    });

    expect(result.messages).toEqual([
      {
        id: '1710000000.000100',
        chat_jid: 'sl:C123',
        provider: 'slack',
        sender: 'U123',
        sender_name: 'Alice',
        content: 'root',
        timestamp: '2024-03-09T16:00:00.000Z',
        is_from_me: false,
        is_bot_message: false,
        external_message_id: '1710000000.000100',
        thread_id: '1710000000.000100',
        reply_to_message_id: undefined,
      },
      {
        id: '1710000001.000200',
        chat_jid: 'sl:C123',
        provider: 'slack',
        sender: 'U456',
        sender_name: 'Alice',
        content: 'reply',
        timestamp: '2024-03-09T16:00:01.000Z',
        is_from_me: false,
        is_bot_message: false,
        external_message_id: '1710000001.000200',
        thread_id: '1710000000.000100',
        reply_to_message_id: '1710000000.000100',
      },
    ]);
    expect(result.coverage).toEqual({
      requestedLatestMessage: {
        externalMessageId: '1710000002.000300',
        timestamp: '2024-03-09T16:00:02.000Z',
      },
      scope: 'thread',
      requests: [
        {
          role: 'thread',
          limit: 2,
          effectiveBounds: { cursor: '1710000002.000300' },
          rawMessageCount: 2,
          pagination: {
            kind: 'server_confirmed',
            hasMore: false,
            hadCursor: false,
          },
        },
      ],
      completeness: { kind: 'server_confirmed', exhausted: true },
      deliveredMessageCount: 2,
      threadRoot: 'included',
    });
  });

  it('keeps Slack thread coverage non-exhausted when only the tail cursor is blank', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.replies
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          {
            channel: 'C123',
            ts: '1710000000.000100',
            thread_ts: '1710000000.000100',
            user: 'U123',
            text: 'root',
          },
          ...Array.from({ length: 10 }, (_, index) => ({
            channel: 'C123',
            ts: `17100000${String(index + 1).padStart(2, '0')}.000200`,
            thread_ts: '1710000000.000100',
            user: 'U456',
            text: `early reply ${index + 1}`,
          })),
        ],
        response_metadata: { next_cursor: 'thread-page-2' },
      })
      // Default (not Once): the tail loop widens its lookback across several
      // sparse attempts; every attempt sees the same blank-cursor tail page so
      // the FINAL tail response still carries the blank cursor the naive
      // metadata-merge read would mistake for exhaustion.
      .mockResolvedValue({
        ok: true,
        messages: [
          {
            channel: 'C123',
            ts: '1710000011.000300',
            thread_ts: '1710000000.000100',
            user: 'U789',
            text: 'tail reply',
          },
        ],
        response_metadata: { next_cursor: '' },
      });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:12.000Z',
        external_message_id: '1710000012.000400',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(
      result.messages?.map((message) => message.external_message_id),
    ).toEqual([
      '1710000000.000100',
      ...Array.from(
        { length: 10 },
        (_, index) => `17100000${String(index + 1).padStart(2, '0')}.000200`,
      ),
      '1710000011.000300',
    ]);
    expect(result.coverage?.completeness).toEqual({
      kind: 'server_confirmed',
      exhausted: false,
    });
    const requests = result.coverage?.requests ?? [];
    expect(requests[0]).toEqual({
      role: 'thread',
      limit: 50,
      effectiveBounds: { cursor: '1710000012.000400' },
      rawMessageCount: 11,
      pagination: {
        kind: 'server_confirmed',
        hasMore: false,
        hadCursor: true,
      },
    });
    // The widening tail loop makes several sparse attempts; each is its own
    // observation. None of them may influence exhaustion — that is decided by
    // the full-range request above, whose cursor is still usable.
    expect(requests.length).toBeGreaterThan(1);
    for (const tail of requests.slice(1)) {
      expect(tail).toMatchObject({
        role: 'thread_tail',
        limit: 49,
        rawMessageCount: 1,
        pagination: {
          kind: 'server_confirmed',
          hasMore: false,
          hadCursor: false,
        },
      });
      expect(tail.effectiveBounds.cursor).toBe('1710000012.000400');
      expect(tail.effectiveBounds.oldest).toBeDefined();
    }
  });

  it('reports a missing Slack thread root when normalization filters it out', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          thread_ts: '1710000000.000100',
          user: 'U123',
          text: 'unsupported root event',
          subtype: 'channel_join',
        },
        {
          channel: 'C123',
          ts: '1710000001.000200',
          thread_ts: '1710000000.000100',
          user: 'U456',
          text: 'reply',
        },
      ],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:02.000Z',
        external_message_id: '1710000002.000300',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 2 },
    });

    expect(result.messages).toEqual([
      {
        id: '1710000001.000200',
        chat_jid: 'sl:C123',
        provider: 'slack',
        sender: 'U456',
        sender_name: 'Alice',
        content: 'reply',
        timestamp: '2024-03-09T16:00:01.000Z',
        is_from_me: false,
        is_bot_message: false,
        external_message_id: '1710000001.000200',
        thread_id: '1710000000.000100',
        reply_to_message_id: '1710000000.000100',
      },
    ]);
    expect(result.coverage?.threadRoot).toBe('missing');
    expect(result.coverage?.deliveredMessageCount).toBe(1);
  });

  it('omits Slack coverage when the provider returns an error', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.history.mockResolvedValueOnce({
      ok: false,
      error: 'ratelimited',
      messages: [],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:02.000Z',
        external_message_id: '1710000002.000300',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(result).toEqual({
      providerId: 'slack',
      attempted: true,
      failed: true,
      reason: 'ratelimited',
      messages: [],
    });
    expect(result).not.toHaveProperty('coverage');
  });

  it('hydrates edited Slack thread replies with current text', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          thread_ts: '1710000000.000100',
          user: 'U123',
          text: 'root',
        },
        {
          channel: 'C123',
          ts: '1710000001.000200',
          thread_ts: '1710000000.000100',
          user: 'U456',
          text: 'current edited reply',
          edited: {
            user: 'U456',
            ts: '1710000001.000250',
          },
        },
        {
          channel: 'C123',
          ts: '1710000002.000300',
          thread_ts: '1710000000.000100',
          user: 'U789',
          text: 'unsupported join event must stay excluded',
          subtype: 'channel_join',
          edited: {
            user: 'U789',
            ts: '1710000002.000350',
          },
        },
      ],
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:03.000Z',
        external_message_id: '1710000003.000400',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 10 },
    });

    expect(result.messages).toEqual([
      expect.objectContaining({
        external_message_id: '1710000000.000100',
        content: 'root',
        thread_id: '1710000000.000100',
      }),
      expect.objectContaining({
        external_message_id: '1710000001.000200',
        content: 'current edited reply',
        thread_id: '1710000000.000100',
        reply_to_message_id: '1710000000.000100',
      }),
    ]);
  });

  it('hydrates long Slack threads through a bounded tail window and returns a bounded deduped selection', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const reply = (index: number) => ({
      channel: 'C123',
      ts: `1710000${String(index).padStart(3, '0')}.000100`,
      thread_ts: '1710000000.000100',
      user: 'U456',
      text: `reply ${index}`,
    });
    appRef.current.client.conversations.replies
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          {
            channel: 'C123',
            ts: '1710000000.000100',
            thread_ts: '1710000000.000100',
            user: 'U123',
            text: 'root',
          },
          ...Array.from({ length: 49 }, (_, index) => reply(index + 1)),
        ],
        response_metadata: { next_cursor: 'thread-page-2' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 30 }, (_, index) => reply(index + 41)),
        response_metadata: { next_cursor: '   ' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 30 }, (_, index) => reply(index + 41)),
        response_metadata: { next_cursor: '   ' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 30 }, (_, index) => reply(index + 41)),
        response_metadata: { next_cursor: '   ' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 30 }, (_, index) => reply(index + 41)),
        response_metadata: { next_cursor: '   ' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 30 }, (_, index) => reply(index + 41)),
        response_metadata: { next_cursor: '   ' },
      });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:01:31.000Z',
        external_message_id: '1710000091.000100',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(appRef.current.client.conversations.replies).toHaveBeenCalledTimes(
      6,
    );
    expect(appRef.current.client.conversations.replies).toHaveBeenNthCalledWith(
      1,
      {
        channel: 'C123',
        ts: '1710000000.000100',
        latest: '1710000091.000100',
        inclusive: false,
        limit: 50,
      },
    );
    expect(appRef.current.client.conversations.replies).toHaveBeenNthCalledWith(
      2,
      {
        channel: 'C123',
        ts: '1710000000.000100',
        latest: '1710000091.000100',
        inclusive: false,
        oldest: expect.any(String),
        limit: 88,
      },
    );
    const tailWindowCall =
      appRef.current.client.conversations.replies.mock.calls[1]?.[0];
    expect(Number(tailWindowCall.oldest)).toBeCloseTo(1709996491.0001, 5);
    expect(tailWindowCall).not.toHaveProperty('cursor');
    expect(result.messages).toHaveLength(50);
    expect(
      result.messages?.map((message) => message.external_message_id),
    ).toEqual([
      '1710000000.000100',
      ...Array.from(
        { length: 10 },
        (_, index) => `1710000${String(index + 1).padStart(3, '0')}.000100`,
      ),
      ...Array.from(
        { length: 39 },
        (_, index) => `1710000${String(index + 32).padStart(3, '0')}.000100`,
      ),
    ]);
    expect(
      new Set(result.messages?.map((message) => message.external_message_id)),
    ).toHaveProperty('size', 50);
    expect(result.messages?.at(-1)).toEqual(
      expect.objectContaining({
        external_message_id: '1710000070.000100',
        thread_id: '1710000000.000100',
        reply_to_message_id: '1710000000.000100',
      }),
    );
    expect(result.coverage).toMatchObject({
      completeness: { kind: 'server_confirmed', exhausted: false },
      deliveredMessageCount: 50,
      threadRoot: 'included',
      requests: [
        {
          role: 'thread',
          limit: 50,
          effectiveBounds: { cursor: '1710000091.000100' },
          rawMessageCount: 50,
        },
        ...Array.from({ length: 5 }, () => ({
          role: 'thread_tail',
          limit: 88,
          effectiveBounds: {
            cursor: '1710000091.000100',
            oldest: expect.any(String),
          },
          rawMessageCount: 30,
        })),
      ],
    });
  });

  it('stops Slack thread fetching when a small limit has no latest-reply slots', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          thread_ts: '1710000000.000100',
          user: 'U123',
          text: 'root',
        },
        ...Array.from({ length: 4 }, (_, index) => ({
          channel: 'C123',
          ts: `171000000${index + 1}.000200`,
          thread_ts: '1710000000.000100',
          user: 'U456',
          text: `early reply ${index + 1}`,
        })),
      ],
      response_metadata: { next_cursor: 'thread-page-2' },
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:00:06.000Z',
        external_message_id: '1710000006.000300',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 5 },
    });

    expect(appRef.current.client.conversations.replies).toHaveBeenCalledTimes(
      1,
    );
    expect(
      result.messages?.map((message) => message.external_message_id),
    ).toEqual([
      '1710000000.000100',
      '1710000001.000200',
      '1710000002.000200',
      '1710000003.000200',
      '1710000004.000200',
    ]);
  });

  it('keeps Slack thread coverage non-exhausted when a terminated chain skips a middle reply observed in the tail', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const reply = (index: number) => ({
      channel: 'C123',
      ts: `1710000${String(index).padStart(3, '0')}.000100`,
      thread_ts: '1710000000.000100',
      user: 'U456',
      text: `reply ${index}`,
    });
    appRef.current.client.conversations.replies
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          {
            channel: 'C123',
            ts: '1710000000.000100',
            thread_ts: '1710000000.000100',
            user: 'U123',
            text: 'root',
          },
          ...Array.from({ length: 5 }, (_, index) => reply(index + 1)),
        ],
        response_metadata: { next_cursor: 'thread-page-2' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          ...Array.from({ length: 5 }, (_, index) => reply(index + 7)),
        ],
        response_metadata: { next_cursor: '' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 49 }, (_, index) =>
          reply((index % 11) + 1),
        ),
      });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:01:35.000Z',
        external_message_id: '1710000095.000100',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(appRef.current.client.conversations.replies).toHaveBeenCalledTimes(
      3,
    );
    expect(appRef.current.client.conversations.replies).toHaveBeenNthCalledWith(
      2,
      {
        channel: 'C123',
        ts: '1710000000.000100',
        latest: '1710000095.000100',
        inclusive: false,
        limit: 50,
        cursor: 'thread-page-2',
      },
    );
    const tailCall =
      appRef.current.client.conversations.replies.mock.calls[2]?.[0];
    expect(tailCall).toEqual({
      channel: 'C123',
      ts: '1710000000.000100',
      latest: '1710000095.000100',
      oldest: expect.any(String),
      inclusive: false,
      limit: 49,
    });
    expect(
      result.messages?.map((message) => message.external_message_id),
    ).toEqual([
      '1710000000.000100',
      ...Array.from(
        { length: 11 },
        (_, index) => `1710000${String(index + 1).padStart(3, '0')}.000100`,
      ),
    ]);
    expect(result.coverage).toMatchObject({
      completeness: { kind: 'server_confirmed', exhausted: false },
      deliveredMessageCount: 12,
      requests: [
        {
          role: 'thread',
          limit: 50,
          effectiveBounds: { cursor: '1710000095.000100' },
          rawMessageCount: 6,
          pagination: {
            kind: 'server_confirmed',
            hasMore: false,
            hadCursor: true,
          },
        },
        {
          role: 'thread',
          limit: 50,
          effectiveBounds: { cursor: 'thread-page-2' },
          rawMessageCount: 5,
          pagination: {
            kind: 'server_confirmed',
            hasMore: false,
            hadCursor: false,
          },
        },
        {
          role: 'thread_tail',
          limit: 49,
          effectiveBounds: {
            cursor: '1710000095.000100',
            oldest: tailCall.oldest,
          },
          rawMessageCount: 49,
        },
      ],
    });
  });

  it('reports exhausted Slack thread coverage when a multi-page chain terminates and the tail stays within its coverage', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const reply = (index: number) => ({
      channel: 'C123',
      ts: `1710000${String(index).padStart(3, '0')}.000100`,
      thread_ts: '1710000000.000100',
      user: 'U456',
      text: `reply ${index}`,
    });
    appRef.current.client.conversations.replies
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          {
            channel: 'C123',
            ts: '1710000000.000100',
            thread_ts: '1710000000.000100',
            user: 'U123',
            text: 'root',
          },
          ...Array.from({ length: 5 }, (_, index) => reply(index + 1)),
        ],
        response_metadata: { next_cursor: 'thread-page-2' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          ...Array.from({ length: 44 }, (_, index) => reply(index + 6)),
        ],
        response_metadata: { next_cursor: '' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 88 }, (_, index) =>
          reply((index % 49) + 1),
        ),
      });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:01:35.000Z',
        external_message_id: '1710000095.000100',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(appRef.current.client.conversations.replies).toHaveBeenCalledTimes(
      3,
    );
    expect(result.coverage?.requests.slice(0, 2)).toMatchObject([
      {
        role: 'thread',
        pagination: {
          kind: 'server_confirmed',
          hasMore: false,
          hadCursor: true,
        },
      },
      {
        role: 'thread',
        pagination: {
          kind: 'server_confirmed',
          hasMore: false,
          hadCursor: false,
        },
      },
    ]);
    expect(result.coverage?.completeness).toEqual({
      kind: 'server_confirmed',
      exhausted: true,
    });
  });

  it('keeps Slack thread coverage non-exhausted when an earlier broad tail attempt contains an unseen reply', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const reply = (index: number) => ({
      channel: 'C123',
      ts: `1710000${String(index).padStart(3, '0')}.000100`,
      thread_ts: '1710000000.000100',
      user: 'U456',
      text: `reply ${index}`,
    });
    appRef.current.client.conversations.replies
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          {
            channel: 'C123',
            ts: '1710000000.000100',
            thread_ts: '1710000000.000100',
            user: 'U123',
            text: 'root',
          },
          ...Array.from({ length: 5 }, (_, index) => reply(index + 1)),
        ],
        response_metadata: { next_cursor: 'thread-page-2' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 44 }, (_, index) => reply(index + 6)),
        response_metadata: { next_cursor: '' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          {
            ...reply(50),
            ts: '1709997000.000100',
            text: 'unseen broad-tail reply',
          },
          ...Array.from({ length: 87 }, (_, index) => reply((index % 49) + 1)),
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 88 }, (_, index) =>
          reply((index % 49) + 1),
        ),
      });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:01:35.000Z',
        external_message_id: '1710000095.000100',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(appRef.current.client.conversations.replies).toHaveBeenCalledTimes(
      4,
    );
    const firstTailCall =
      appRef.current.client.conversations.replies.mock.calls[2]?.[0];
    const narrowedTailCall =
      appRef.current.client.conversations.replies.mock.calls[3]?.[0];
    expect(Number(narrowedTailCall.oldest)).toBeGreaterThan(
      Number(firstTailCall.oldest),
    );
    expect(result.coverage?.completeness).toEqual({
      kind: 'server_confirmed',
      exhausted: false,
    });
  });

  it('keeps Slack thread coverage non-exhausted when the full-range chain reaches its four-page cap', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const reply = (index: number) => ({
      channel: 'C123',
      ts: `1710000${String(index).padStart(3, '0')}.000100`,
      thread_ts: '1710000000.000100',
      user: 'U456',
      text: `reply ${index}`,
    });
    appRef.current.client.conversations.replies
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          {
            channel: 'C123',
            ts: '1710000000.000100',
            thread_ts: '1710000000.000100',
            user: 'U123',
            text: 'root',
          },
          reply(1),
        ],
        response_metadata: { next_cursor: 'thread-page-2' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: [reply(2)],
        response_metadata: { next_cursor: 'thread-page-3' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: [reply(3)],
        response_metadata: { next_cursor: 'thread-page-4' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: [reply(4)],
        response_metadata: { next_cursor: 'thread-page-5' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 49 }, (_, index) => reply(index + 41)),
      });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:01:35.000Z',
        external_message_id: '1710000095.000100',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    const threadRequests =
      result.coverage?.requests.filter(({ role }) => role === 'thread') ?? [];
    expect(threadRequests).toHaveLength(4);
    expect(
      threadRequests.map(({ effectiveBounds }) => effectiveBounds.cursor),
    ).toEqual([
      '1710000095.000100',
      'thread-page-2',
      'thread-page-3',
      'thread-page-4',
    ]);
    expect(threadRequests.at(-1)?.pagination).toEqual({
      kind: 'server_confirmed',
      hasMore: false,
      hadCursor: true,
    });
    expect(result.coverage?.completeness).toEqual({
      kind: 'server_confirmed',
      exhausted: false,
    });
  });

  it('keeps the newest bounded Slack replies when the thread root is unavailable', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    appRef.current.client.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: Array.from({ length: 12 }, (_, index) => ({
        channel: 'C123',
        ts: `171000000${index + 1}.000100`,
        thread_ts: '1710000000.000100',
        user: 'U456',
        text: `reply ${index + 1}`,
      })),
    });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:01:31.000Z',
        external_message_id: '1710000091.000100',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 10 },
    });

    expect(
      result.messages?.map((message) => message.external_message_id),
    ).toEqual(
      Array.from({ length: 10 }, (_, index) => `171000000${index + 3}.000100`),
    );
  });

  it('fetches a full latest-only Slack tail when a paginated thread root is unavailable', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const reply = (index: number) => ({
      channel: 'C123',
      ts: `1710000${String(index).padStart(3, '0')}.000100`,
      thread_ts: '1710000000.000100',
      user: 'U456',
      text: `reply ${index}`,
    });
    appRef.current.client.conversations.replies
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 50 }, (_, index) => reply(index + 1)),
        response_metadata: { next_cursor: 'thread-page-2' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 50 }, (_, index) => reply(index + 41)),
      });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:01:31.000Z',
        external_message_id: '1710000091.000100',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(appRef.current.client.conversations.replies).toHaveBeenCalledTimes(
      2,
    );
    expect(appRef.current.client.conversations.replies).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ limit: 50 }),
    );
    expect(
      result.messages?.map((message) => message.external_message_id),
    ).toEqual(
      Array.from(
        { length: 50 },
        (_, index) => `1710000${String(index + 41).padStart(3, '0')}.000100`,
      ),
    );
    expect(
      new Set(result.messages?.map((message) => message.external_message_id)),
    ).toHaveProperty('size', 50);
    expect(result.coverage?.deliveredMessageCount).toBe(50);
  });

  it('narrows dense Slack thread tail windows before selecting latest replies', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const reply = (index: number) => ({
      channel: 'C123',
      ts: `1710000${String(index).padStart(3, '0')}.000100`,
      thread_ts: '1710000000.000100',
      user: 'U456',
      text: `reply ${index}`,
    });
    appRef.current.client.conversations.replies
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          {
            channel: 'C123',
            ts: '1710000000.000100',
            thread_ts: '1710000000.000100',
            user: 'U123',
            text: 'root',
          },
          ...Array.from({ length: 49 }, (_, index) => reply(index + 1)),
        ],
        response_metadata: { next_cursor: 'thread-page-2' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 88 }, (_, index) => reply(index + 3)),
        response_metadata: { next_cursor: 'dense-tail-page' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: Array.from({ length: 88 }, (_, index) => reply(index + 3)),
      });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:01:31.000Z',
        external_message_id: '1710000091.000100',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(appRef.current.client.conversations.replies).toHaveBeenCalledTimes(
      3,
    );
    const firstTailCall =
      appRef.current.client.conversations.replies.mock.calls[1]?.[0];
    const narrowedTailCall =
      appRef.current.client.conversations.replies.mock.calls[2]?.[0];
    expect(Number(narrowedTailCall.oldest)).toBeGreaterThan(
      Number(firstTailCall.oldest),
    );
    expect(
      result.messages?.map((message) => message.external_message_id),
    ).toEqual([
      '1710000000.000100',
      ...Array.from(
        { length: 10 },
        (_, index) => `1710000${String(index + 1).padStart(3, '0')}.000100`,
      ),
      ...Array.from(
        { length: 39 },
        (_, index) => `1710000${String(index + 52).padStart(3, '0')}.000100`,
      ),
    ]);
    expect(result.coverage?.requests.slice(1)).toEqual([
      expect.objectContaining({
        role: 'thread_tail',
        effectiveBounds: {
          cursor: '1710000091.000100',
          oldest: firstTailCall.oldest,
        },
      }),
      expect.objectContaining({
        role: 'thread_tail',
        effectiveBounds: {
          cursor: '1710000091.000100',
          oldest: narrowedTailCall.oldest,
        },
      }),
    ]);
    expect(result.coverage?.completeness).toEqual({
      kind: 'server_confirmed',
      exhausted: false,
    });
  });

  it('caps Slack thread tail window retries', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const reply = (index: number) => ({
      channel: 'C123',
      ts: `1710000${String(index).padStart(3, '0')}.000100`,
      thread_ts: '1710000000.000100',
      user: 'U456',
      text: `reply ${index}`,
    });
    appRef.current.client.conversations.replies.mockResolvedValue({
      ok: true,
      messages: Array.from({ length: 39 }, (_, index) => reply(index + 11)),
      response_metadata: { next_cursor: 'still-dense' },
    });
    appRef.current.client.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          channel: 'C123',
          ts: '1710000000.000100',
          thread_ts: '1710000000.000100',
          user: 'U123',
          text: 'root',
        },
        ...Array.from({ length: 49 }, (_, index) => reply(index + 1)),
      ],
      response_metadata: { next_cursor: 'thread-page-2' },
    });

    await channel.hydrateConversationContext({
      conversationJid: 'sl:C123',
      threadId: '1710000000.000100',
      latestMessage: {
        id: 'current',
        timestamp: '2024-03-09T16:01:31.000Z',
        external_message_id: '1710000091.000100',
        thread_id: '1710000000.000100',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(appRef.current.client.conversations.replies).toHaveBeenCalledTimes(
      6,
    );
  });

  it('does not synthesize root threads for unrelated top-level channel chatter', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', null, null, 'slack_default')]: {
        folder: 'slack_ops',
        name: 'Ops',
        trigger: '@bot',
        requiresTrigger: true,
      },
    });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'hello ops',
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        external_message_id: '1710000000.000100',
        thread_id: undefined,
      }),
    );
  });

  it('does not force top-level Slack DMs into threads', async () => {
    const opts = createOpts();
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'D123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'hello',
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:D123',
      expect.objectContaining({
        external_message_id: '1710000000.000100',
        thread_id: undefined,
      }),
    );
  });

  it('stores Slack attachments for agent-qualified routes without exposing local paths', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
          providerAccountId: 'slack_default',
        },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
      }),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'see file',
        files: [
          {
            id: 'F123',
            name: 'report.pdf',
            mimetype: 'application/pdf',
            url_private_download: 'https://files.slack.test/report.pdf',
          },
        ],
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        content:
          'see file\nAttachment: report.pdf (gantry_attachment=slack-file:F123, content_type=application/pdf)',
        attachments: [
          expect.objectContaining({
            externalId: 'F123',
            storageRef: expect.stringMatching(
              /^attachments\/[a-f0-9]{16}-report\.pdf$/,
            ),
          }),
        ],
      }),
    );
    expect(opts.onMessage.mock.calls[0][1].content).not.toContain('/tmp/');
    const storageRef =
      opts.onMessage.mock.calls[0][1].attachments[0].storageRef;
    expect(opts.onMessage.mock.calls[0][1].attachments[0]).toEqual({
      id: 'slack-file:F123',
      kind: 'file',
      contentType: 'application/pdf',
      externalId: 'F123',
      file_name: 'report.pdf',
      provider_fetch: {
        provider: 'slack',
        kind: 'file_id',
        id: 'F123',
      },
      storageRef,
    });
    expect(
      fs.readFileSync(
        path.join(slackWorkspace.root, 'slack_ops', ...storageRef.split('/')),
      ),
    ).toEqual(Buffer.alloc(8));
  });

  it('does not expose a gantry attachment ref when Slack download fails', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
          providerAccountId: 'slack_default',
        },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        headers: { get: () => null },
      }),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'see file',
        files: [
          {
            id: 'F123',
            name: 'Scout_Agent_Skills.md',
            mimetype: 'text/markdown',
            url_private_download: 'https://files.slack.test/skills.md',
          },
        ],
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        content:
          'see file\nAttachment: Scout_Agent_Skills.md (gantry_attachment=slack-file:F123, content_type=text/markdown) (download unavailable: slack_http_403)',
        attachments: [
          expect.objectContaining({
            externalId: 'F123',
            contentType: 'text/markdown',
          }),
        ],
      }),
    );
    expect(opts.onMessage.mock.calls[0][1].attachments[0]).not.toHaveProperty(
      'storageRef',
    );
  });

  it('does not expose a gantry attachment ref when Slack returns an HTML page', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
          providerAccountId: 'slack_default',
        },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === 'content-type'
              ? 'text/html; charset=utf-8'
              : null,
        },
        arrayBuffer: vi
          .fn()
          .mockResolvedValue(Buffer.from('<html>Sign in to Slack</html>')),
      }),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'see file',
        files: [
          {
            id: 'F123',
            name: 'Scout_Agent_Skills.md',
            mimetype: 'text/markdown',
            url_private_download: 'https://files.slack.test/skills.md',
          },
        ],
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        content:
          'see file\nAttachment: Scout_Agent_Skills.md (gantry_attachment=slack-file:F123, content_type=text/markdown) (download unavailable: slack_html_response)',
        attachments: [
          expect.objectContaining({
            externalId: 'F123',
            contentType: 'text/markdown',
          }),
        ],
      }),
    );
    expect(opts.onMessage.mock.calls[0][1].attachments[0]).not.toHaveProperty(
      'storageRef',
    );
  });

  it('does not download Slack attachments through a different provider account route', async () => {
    const opts = createOpts();
    opts.providerAccountId = 'slack_alpha';
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:ops',
        undefined,
        'slack_beta',
      )]: {
        folder: 'slack_ops',
        name: 'Ops',
        providerAccountId: 'slack_beta',
      },
    });
    const mkdirSpy = vi.spyOn(fs, 'mkdirSync').mockReturnValue(undefined);
    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockReturnValue(undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
      }),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'see file',
        files: [
          {
            id: 'F123',
            name: 'report.pdf',
            mimetype: 'application/pdf',
            url_private_download: 'https://files.slack.test/report.pdf',
          },
        ],
      },
    });

    expect(opts.onMessage).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(mkdirSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('does not download Slack attachments for multiple matching route folders', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
          providerAccountId: 'slack_default',
        },
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:triage',
        null,
        'slack_default',
      )]: {
        folder: 'slack_triage',
        name: 'Triage',
        providerAccountId: 'slack_default',
      },
    });
    const mkdirSpy = vi.spyOn(fs, 'mkdirSync').mockReturnValue(undefined);
    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockReturnValue(undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => ({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
      })),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'see file',
        files: [
          {
            id: 'F123',
            name: 'report.pdf',
            mimetype: 'application/pdf',
            url_private_download: 'https://files.slack.test/report.pdf',
          },
        ],
      },
    });

    const message = opts.onMessage.mock.calls[0][1];
    expect(message.attachments[0]).toEqual(
      expect.objectContaining({ externalId: 'F123', kind: 'file' }),
    );
    expect(message.attachments[0]).not.toHaveProperty('storageRef');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(mkdirSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('stores Slack attachments for the selected multi-agent route', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey('sl:C123', 'agent:ops', null, 'slack_default')]:
        {
          folder: 'slack_ops',
          name: 'Ops',
          providerAccountId: 'slack_default',
        },
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:triage',
        null,
        'slack_default',
      )]: {
        folder: 'slack_triage',
        name: 'Triage',
        providerAccountId: 'slack_default',
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
      }),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: '@Ops see file',
        files: [
          {
            id: 'F123',
            name: 'report.pdf',
            mimetype: 'application/pdf',
            url_private_download: 'https://files.slack.test/report.pdf',
          },
        ],
      },
    });

    const message = opts.onMessage.mock.calls[0][1];
    expect(message.thread_id).toBeUndefined();
    expect(message.attachments[0]).toEqual(
      expect.objectContaining({
        storageRef: expect.stringMatching(
          /^attachments\/[a-f0-9]{16}-report\.pdf$/,
        ),
      }),
    );
    expect(
      fs.readFileSync(
        path.join(
          slackWorkspace.root,
          'slack_ops',
          ...message.attachments[0].storageRef.split('/'),
        ),
      ),
    ).toEqual(Buffer.alloc(8));
  });

  it('does not download Slack attachments for multiple exact thread route folders', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:ops',
        '1710000000.000111',
        'slack_default',
      )]: {
        folder: 'slack_ops',
        name: 'Ops',
      },
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:triage',
        '1710000000.000111',
        'slack_default',
      )]: {
        folder: 'slack_triage',
        name: 'Triage',
      },
    });
    const mkdirSpy = vi.spyOn(fs, 'mkdirSync').mockReturnValue(undefined);
    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockReturnValue(undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => ({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
      })),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        thread_ts: '1710000000.000111',
        user: 'U123',
        text: 'see file',
        files: [
          {
            id: 'F123',
            name: 'report.pdf',
            mimetype: 'application/pdf',
            url_private_download: 'https://files.slack.test/report.pdf',
          },
        ],
      },
    });

    const message = opts.onMessage.mock.calls[0][1];
    expect(message.thread_id).toBe('1710000000.000111');
    expect(message.attachments[0]).toEqual(
      expect.objectContaining({ externalId: 'F123', kind: 'file' }),
    );
    expect(message.attachments[0]).not.toHaveProperty('storageRef');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(mkdirSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('does not download top-level Slack attachments through thread-scoped routes', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:ops',
        '1710000000.000111',
        'slack_default',
      )]: {
        folder: 'slack_thread',
        name: 'Ops Thread',
        providerAccountId: 'slack_default',
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
      }),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000100',
        user: 'U123',
        text: 'see file',
        files: [
          {
            id: 'F123',
            name: 'report.pdf',
            mimetype: 'application/pdf',
            url_private_download: 'https://files.slack.test/report.pdf',
          },
        ],
      },
    });

    expect(opts.onMessage).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('stores Slack attachments for exact thread-scoped agent routes', async () => {
    const opts = createOpts();
    opts.conversationRoutes.mockReturnValue({
      [makeAgentThreadQueueKey(
        'sl:C123',
        'agent:ops',
        '1710000000.000111',
        'slack_default',
      )]: {
        folder: 'slack_thread',
        name: 'Ops Thread',
        providerAccountId: 'slack_default',
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
      }),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('message') || [];
    await handlers[0]({
      event: {
        channel: 'C123',
        ts: '1710000000.000222',
        thread_ts: '1710000000.000111',
        user: 'U123',
        text: 'see file',
        files: [
          {
            id: 'F123',
            name: 'report.pdf',
            mimetype: 'application/pdf',
            url_private_download: 'https://files.slack.test/report.pdf',
          },
        ],
      },
    });

    expect(opts.onMessage).toHaveBeenCalledWith(
      'sl:C123',
      expect.objectContaining({
        thread_id: '1710000000.000111',
        attachments: [
          expect.objectContaining({
            storageRef: expect.stringMatching(
              /^attachments\/[a-f0-9]{16}-report\.pdf$/,
            ),
          }),
        ],
      }),
    );
    const storageRef =
      opts.onMessage.mock.calls[0][1].attachments[0].storageRef;
    expect(
      fs.readFileSync(
        path.join(
          slackWorkspace.root,
          'slack_thread',
          ...storageRef.split('/'),
        ),
      ),
    ).toEqual(Buffer.alloc(8));
  });

  it('writes buffered Slack downloads through the real writer', async () => {
    const workspaceRoot = path.join(slackWorkspace.root, 'slack_buffered');
    fs.mkdirSync(path.join(workspaceRoot, 'attachments'), { recursive: true });

    await expect(
      writeSlackAttachmentResponse(
        {
          headers: { get: () => null },
          body: null,
          arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
        } as unknown as Response,
        workspaceRoot,
        'attachments/report.pdf',
      ),
    ).resolves.toBe(true);

    const attachmentPath = path.join(
      workspaceRoot,
      'attachments',
      'report.pdf',
    );
    expect(fs.readFileSync(attachmentPath)).toEqual(Buffer.from([1, 2, 3]));
    expect(fs.statSync(attachmentPath).mode & 0o777).toBe(0o600);
  });

  it('writes streamed Slack downloads through the real writer', async () => {
    const workspaceRoot = path.join(slackWorkspace.root, 'slack_streamed');
    fs.mkdirSync(path.join(workspaceRoot, 'attachments'), { recursive: true });
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({ done: false, value: new Uint8Array([1, 2]) })
        .mockResolvedValueOnce({ done: true }),
    };

    await expect(
      writeSlackAttachmentResponse(
        {
          headers: { get: () => null },
          body: { getReader: () => reader },
        } as unknown as Response,
        workspaceRoot,
        'attachments/report.pdf',
      ),
    ).resolves.toBe(true);

    const attachmentPath = path.join(
      workspaceRoot,
      'attachments',
      'report.pdf',
    );
    expect(fs.readFileSync(attachmentPath)).toEqual(Buffer.from([1, 2]));
    expect(fs.statSync(attachmentPath).mode & 0o777).toBe(0o600);
  });

  it('sends threaded Slack messages with thread_ts', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    await channel.sendMessage('sl:C1234567890', 'hello', {
      threadId: '1710000000.000111',
    });

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C1234567890',
        text: 'hello',
        thread_ts: '1710000000.000111',
      }),
    );
  });

  it('deletes a fully allowed job permission card and falls back to a receipt edit', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect({ inbound: false });
    const receipt = "Approved — this job's permission requests are done.";
    const allowed = {
      callbackKey: 'abcdef012345abcdef012345',
      revision: 2,
      operation: 'retire' as const,
      retireOutcome: 'allowed' as const,
    };

    const deleted = await channel.sendMessage('sl:C123', receipt, {
      deleteMessageId: 'card-1',
      jobPermissionCardRevision: allowed,
    });
    expect(appRef.current.client.chat.delete).toHaveBeenCalledWith({
      channel: 'C123',
      ts: 'card-1',
    });
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
    expect(deleted).toMatchObject({
      jobPermissionCardRetireDelivery: { deletedAt: expect.any(String) },
    });

    appRef.current.client.chat.delete.mockClear();
    const deleteFailedAt = '2026-08-28T12:00:00.000Z';
    const fallback = await channel.sendMessage('sl:C123', receipt, {
      deleteMessageId: 'card-2',
      jobPermissionCardRevision: {
        ...allowed,
        callbackKey: 'fedcba543210fedcba543210',
        retireDelivery: { deleteFailedAt },
      },
    });
    expect(appRef.current.client.chat.delete).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
      channel: 'C123',
      ts: 'card-2',
      text: receipt,
      blocks: [],
    });
    expect(fallback).toMatchObject({
      jobPermissionCardRetireDelivery: {
        deleteFailedAt,
        receiptMessageId: 'card-2',
      },
    });
    appRef.current.client.chat.delete.mockClear();
    appRef.current.client.chat.update.mockClear();
    const expired = await channel.sendMessage(
      'sl:C123',
      'Expired: Run Command: npm test',
      {
        replaceMessageId: 'card-expired',
        jobPermissionCardRevision: {
          ...allowed,
          callbackKey: '11223344556677889900aabb',
          retireOutcome: 'expired',
        },
      },
    );

    expect(appRef.current.client.chat.delete).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C123',
        ts: 'card-expired',
        text: 'Expired: Run Command: npm test',
        blocks: [],
      }),
    );
    expect(expired).toMatchObject({
      jobPermissionCardRetireDelivery: {
        receiptMessageId: 'card-expired',
      },
    });
    appRef.current.client.chat.delete.mockClear();
    appRef.current.client.chat.update.mockClear();
    const deletedAt = '2026-08-28T13:00:00.000Z';
    await channel.sendMessage('sl:C123', 'Approved', {
      deleteMessageId: 'card-settled',
      jobPermissionCardRevision: {
        ...allowed,
        revision: 4,
        retireDelivery: { deletedAt },
      },
    });
    expect(appRef.current.client.chat.delete).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('persists the delete failure before the receipt edit and edits on the next retry', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect({ inbound: false });
    const receipt = "Approved — this job's permission requests are done.";
    const revision = {
      callbackKey: 'abcdef012345abcdef012345',
      revision: 2,
      operation: 'retire' as const,
      retireOutcome: 'allowed' as const,
    };
    appRef.current.client.chat.delete.mockRejectedValueOnce(
      new Error('delete unavailable'),
    );

    const partial = await channel
      .sendMessage('sl:C123', receipt, {
        deleteMessageId: 'card-1',
        jobPermissionCardRevision: revision,
      })
      .catch((error) => error);
    expect(partial).toMatchObject({
      name: 'PartialSlackJobPermissionCardRetireError',
      retryTail: {
        providerPayload: {
          jobPermissionCard: {
            retireDelivery: { deleteFailedAt: expect.any(String) },
          },
        },
      },
    });
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
    const pendingCard = (partial as any).retryTail.providerPayload
      .jobPermissionCard;
    appRef.current.client.chat.delete.mockClear();

    const retried = await channel.sendMessage('sl:C123', receipt, {
      deleteMessageId: 'card-1',
      jobPermissionCardRevision: {
        ...revision,
        retireDelivery: pendingCard.retireDelivery,
      },
    });

    expect(appRef.current.client.chat.delete).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).toHaveBeenCalledOnce();
    expect(retried.jobPermissionCardRetireDelivery).toEqual({
      deleteFailedAt: pendingCard.retireDelivery.deleteFailedAt,
      receiptMessageId: 'card-1',
    });
  });

  it('uploads outbound file content through the Slack external upload flow', async () => {
    const uploadFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', uploadFetch);
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    await channel.sendMessage('sl:C1234567890', 'Rendered.', {
      threadId: '1710000000.000111',
      files: [
        {
          filename: 'clip.mp4',
          contentType: 'video/mp4',
          sizeBytes: 4,
          content: new Uint8Array([0, 1, 2, 3]),
        },
      ],
    });

    expect(
      appRef.current.client.files.getUploadURLExternal,
    ).toHaveBeenCalledWith({ filename: 'clip.mp4', length: 4 });
    expect(uploadFetch).toHaveBeenCalledWith(
      'https://files.slack.com/upload/v1/test',
      expect.objectContaining({
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
      }),
    );
    expect(
      Buffer.from(uploadFetch.mock.calls[0]?.[1]?.body as Uint8Array),
    ).toEqual(Buffer.from([0, 1, 2, 3]));
    expect(
      appRef.current.client.files.completeUploadExternal,
    ).toHaveBeenCalledWith({
      files: [{ id: 'F123', title: 'clip.mp4' }],
      channel_id: 'C1234567890',
      thread_ts: '1710000000.000111',
    });
  });

  it('posts a visible per-file fallback when Slack upload fails', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(
      appRef.current.client.files.getUploadURLExternal,
    ).mockRejectedValueOnce(new Error('upload unavailable'));

    const result = await channel.sendMessage('sl:C1234567890', 'Rendered.', {
      files: [
        {
          filename: 'clip.mp4',
          contentType: 'video/mp4',
          sizeBytes: 4,
          content: new Uint8Array([0, 1, 2, 3]),
        },
      ],
    });

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(2);
    expect(appRef.current.client.chat.postMessage).toHaveBeenNthCalledWith(2, {
      channel: 'C1234567890',
      text: 'Attachment unavailable in Slack: clip.mp4 upload failed.',
    });
    expect(result).toMatchObject({
      warnings: ['slack.attachment_upload_failed'],
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        jid: 'sl:C1234567890',
        path: 'clip.mp4',
        reason: 'clip.mp4 upload failed.',
      }),
      'Slack attachment upload failed',
    );
  });

  it('fails delivery when both Slack upload and visible fallback fail', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(
      appRef.current.client.files.getUploadURLExternal,
    ).mockRejectedValueOnce(new Error('upload unavailable'));
    vi.mocked(appRef.current.client.chat.postMessage)
      .mockResolvedValueOnce({ ok: true, ts: '1710000000.100200' })
      .mockRejectedValue(new Error('fallback unavailable'));

    await expect(
      channel.sendMessage('sl:C1234567890', 'Rendered.', {
        files: [
          {
            filename: 'clip.mp4',
            contentType: 'video/mp4',
            sizeBytes: 4,
            content: new Uint8Array([0, 1, 2, 3]),
          },
        ],
      }),
    ).rejects.toMatchObject({
      partialMessageDelivery: true,
      externalMessageIds: ['1710000000.100200'],
      cause: expect.objectContaining({ message: 'fallback unavailable' }),
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        jid: 'sl:C1234567890',
        path: 'clip.mp4',
        error: expect.objectContaining({ message: 'fallback unavailable' }),
      }),
      'Slack attachment fallback message failed',
    );
  });

  it('renders Slack todo plans inside their source thread', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const postMessage = vi.mocked(appRef.current.client.chat.postMessage);
    const update = vi.mocked(appRef.current.client.chat.update);
    postMessage.mockClear();
    update.mockClear();
    postMessage
      .mockResolvedValueOnce({ ok: true, ts: '1710000000.100201' })
      .mockResolvedValueOnce({ ok: true, ts: '1710000000.100202' });

    await channel.renderAgentTodo('sl:C1234567890', {
      threadId: '1710000000.000111',
      summary: 'Thread one',
      headline: 'Searching the web',
      status: 'running',
      items: [{ id: 'a', title: 'A', status: 'pending' }],
    });
    await channel.renderAgentTodo('sl:C1234567890', {
      threadId: '1710000000.000222',
      summary: 'Thread two',
      items: [{ id: 'b', title: 'B', status: 'pending' }],
    });
    await channel.renderAgentTodo('sl:C1234567890', {
      threadId: '1710000000.000111',
      summary: 'Thread one updated',
      status: 'done',
      items: [{ id: 'a', title: 'A', status: 'completed' }],
    });

    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        channel: 'C1234567890',
        thread_ts: '1710000000.000111',
      }),
    );
    expect(JSON.stringify(postMessage.mock.calls[0]?.[0])).toContain(
      '⏳ Searching the web',
    );
    expect(postMessage.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        channel: 'C1234567890',
        thread_ts: '1710000000.000222',
      }),
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C1234567890',
        ts: '1710000000.100201',
      }),
    );
  });

  it('renders scheduler dead-letter action affordances as Slack buttons', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    await channel.sendMessage('sl:C1234567890', 'Paused after failures', {
      actionAffordances: [
        { kind: 'scheduler_run_now', label: 'Retry now', jobId: 'job-1' },
        { kind: 'scheduler_pause_job', label: 'Pause job', jobId: 'job-1' },
      ],
    });

    const payload = appRef.current.client.chat.postMessage.mock.calls[0]?.[0];
    expect(
      payload.blocks[1].elements.map((button: any) => button.text.text),
    ).toEqual(['Retry now', 'Pause job']);
    // Slack rejects duplicate action_ids within one actions block
    // (invalid_blocks) — every button must carry a unique id.
    const ids = payload.blocks[1].elements.map(
      (button: any) => button.action_id,
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(payload.blocks[1].elements[0]).toEqual(
      expect.objectContaining({
        action_id: 'gantry_message_action:0',
        value: expect.stringContaining('"kind":"scheduler_run_now"'),
      }),
    );
  });

  it('routes Slack scheduler run-now action buttons through the message action callback', async () => {
    const opts = {
      ...createOptsWithApproverHook(['U_APPROVER']),
      onMessageAction: vi.fn(),
    };
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();

    const actionHandler = slackActionHandler('gantry_message_action:0');
    expect(actionHandler).toBeDefined();
    const ack = vi.fn();
    await actionHandler({
      ack,
      action: {
        value: JSON.stringify({
          kind: 'scheduler_run_now',
          jobId: 'job-1',
          runId: 'run-1',
        }),
      },
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U_APPROVER' },
        message: { thread_ts: '1710000000.000111' },
      },
    });

    expect(ack).toHaveBeenCalled();
    expect(opts.onMessageAction).toHaveBeenCalledWith({
      kind: 'scheduler_run_now',
      conversationJid: 'sl:C1234567890',
      providerAccountId: 'slack_default',
      threadId: '1710000000.000111',
      userId: 'U_APPROVER',
      jobId: 'job-1',
      runId: 'run-1',
    });
    expect(appRef.current.client.chat.postEphemeral).not.toHaveBeenCalled();
  });

  async function invokeSlackReviewAction(
    outcome: {
      state: string;
      receipt: string;
      replacementText?: string;
      clearActions?: boolean;
    },
    decision: 'approve' | 'reject' | 'edit' = 'approve',
  ) {
    const onMessageAction = vi.fn(async () => outcome);
    const opts = {
      ...createOptsWithApproverHook(['U_APPROVER']),
      onMessageAction,
    };
    const channel = new SlackChannel('xoxb-token', 'xapp-token', opts as any);
    await channel.connect();
    const actionHandler = slackActionHandler('gantry_message_action:0');
    const ack = vi.fn();
    await actionHandler({
      ack,
      action: {
        value: JSON.stringify({
          kind: 'memory_review_decision',
          reviewId: 'mrv_abc',
          decision,
        }),
      },
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U_APPROVER' },
        message: { ts: '1710000000.100201', thread_ts: '1710000000.000111' },
      },
    });
    return { ack, onMessageAction };
  }

  it('rebuilds the shared Slack message as a receipt with no buttons on applied', async () => {
    const { ack, onMessageAction } = await invokeSlackReviewAction({
      state: 'applied',
      receipt: 'Memory review approved.',
    });
    expect(ack).toHaveBeenCalled();
    expect(onMessageAction).toHaveBeenCalledWith({
      kind: 'memory_review_decision',
      conversationJid: 'sl:C1234567890',
      providerAccountId: 'slack_default',
      threadId: '1710000000.000111',
      userId: 'U_APPROVER',
      reviewId: 'mrv_abc',
      decision: 'approve',
      label: '',
    });
    const call = appRef.current.client.chat.update.mock.calls[0]?.[0];
    expect(call).toMatchObject({
      channel: 'C1234567890',
      ts: '1710000000.100201',
      text: 'Memory review approved.',
    });
    // Blocks are rebuilt (receipt section) with no actions block — buttons gone.
    expect(call.blocks).toEqual([
      {
        type: 'section',
        text: { type: 'mrkdwn', text: 'Memory review approved.' },
      },
    ]);
    expect(appRef.current.client.chat.postEphemeral).not.toHaveBeenCalled();
  });

  it('delivers the reply-command ephemerally and leaves the shared Slack message intact on edit', async () => {
    await invokeSlackReviewAction(
      {
        state: 'needs_input',
        receipt: 'Reply to edit this review.',
        replacementText: 'edit memory review mrv_abc: ',
      },
      'edit',
    );
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
    const ephemeral =
      appRef.current.client.chat.postEphemeral.mock.calls[0]?.[0];
    expect(ephemeral).toMatchObject({
      channel: 'C1234567890',
      user: 'U_APPROVER',
    });
    expect(ephemeral.text).toContain('edit memory review mrv_abc:');
  });

  it('delivers a denial ephemerally and leaves the shared Slack message intact', async () => {
    await invokeSlackReviewAction(
      { state: 'denied', receipt: 'Not authorized to decide this review.' },
      'approve',
    );
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
    const ephemeral =
      appRef.current.client.chat.postEphemeral.mock.calls[0]?.[0];
    expect(ephemeral).toMatchObject({
      channel: 'C1234567890',
      user: 'U_APPROVER',
      text: 'Not authorized to decide this review.',
    });
  });

  it('chunks outbound Slack messages to 4000-char parts and returns delivery metadata', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const result = await channel.sendMessage(
      'sl:C1234567890',
      'x'.repeat(4500),
      { replyTo: { messageId: 'late', providerRef: '1710000000.111222' } },
    );

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(2);
    expect(
      appRef.current.client.chat.postMessage.mock.calls.map(
        ([post]: [{ thread_ts?: string }]) => post.thread_ts,
      ),
    ).toEqual(['1710000000.111222', undefined]);
    expect(appRef.current.client.chat.postMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        channel: 'C1234567890',
        text: 'x'.repeat(4000),
      }),
    );
    expect(appRef.current.client.chat.postMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        channel: 'C1234567890',
        text: 'x'.repeat(500),
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        deliveredParts: 2,
        totalParts: 2,
        warnings: ['slack.message.chunked:2'],
      }),
    );
  });

  it('marks chunked Slack partial failures with retry-tail metadata for only unsent suffix', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    vi.mocked(appRef.current.client.chat.postMessage)
      .mockResolvedValueOnce({
        ok: true,
        ts: '1710000000.100200',
      } as any)
      .mockRejectedValueOnce(new Error('second chunk failed'));

    await expect(
      channel.sendMessage('sl:C1234567890', 'x'.repeat(4500)),
    ).rejects.toMatchObject({
      name: 'PartialSlackDeliveryError',
      partialMessageDelivery: true,
      deliveredChunks: 1,
      totalChunks: 2,
      retryTail: {
        canonicalText: 'x'.repeat(500),
        providerPayload: expect.objectContaining({
          provider: 'slack',
          channelId: 'C1234567890',
        }),
      },
    });
  });

  it('retries Slack outbound posts on rate limit responses', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    vi.mocked(appRef.current.client.chat.postMessage)
      .mockResolvedValueOnce({
        ok: false,
        error: 'ratelimited',
        retry_after: 0.001,
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        ts: '1710000000.200300',
      } as any);

    const result = await channel.sendMessage('sl:C1234567890', 'hello');

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(2);
    expect(result).toEqual(
      expect.objectContaining({
        deliveredParts: 1,
        totalParts: 1,
        warnings: ['slack.rate_limited_retry'],
      }),
    );
  });

  it('adds bounded jitter to Slack rate-limit retry delays', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999);

    const retryDelayMs = slackRateLimitRetryDelayMs({ status: 429 });

    expect(retryDelayMs).toBeGreaterThan(1000);
    expect(retryDelayMs).toBeLessThanOrEqual(1250);
  });

  it('clamps Slack outbound retry_after waits to a bounded maximum', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.useFakeTimers();

    try {
      vi.mocked(appRef.current.client.chat.postMessage)
        .mockResolvedValueOnce({
          ok: false,
          error: 'ratelimited',
          retry_after: 999_999,
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          ts: '1710000000.200300',
        } as any);

      const sendPromise = channel.sendMessage('sl:C1234567890', 'hello');
      await Promise.resolve();
      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(4999);
      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      const result = await sendPromise;
      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(2);
      expect(result).toEqual(
        expect.objectContaining({
          deliveredParts: 1,
          totalParts: 1,
          warnings: ['slack.rate_limited_retry'],
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the Slack snippet fallback hook for oversized payload failures', async () => {
    class SlackChannelWithSnippetFallback extends SlackChannel {
      protected override async sendSnippetFallback() {
        return {
          fallbackArtifactId: 'slack-artifact-1',
          externalMessageIds: ['1710000000.400500'],
        };
      }
    }

    const channel = new SlackChannelWithSnippetFallback(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    vi.mocked(appRef.current.client.chat.postMessage).mockRejectedValueOnce({
      status: 413,
      message: 'payload too large',
    } as any);

    const result = await channel.sendMessage('sl:C1234567890', 'hello');

    expect(result).toEqual(
      expect.objectContaining({
        deliveredParts: 1,
        fallbackArtifactId: 'slack-artifact-1',
        externalMessageId: '1710000000.400500',
        warnings: ['slack.snippet_fallback'],
      }),
    );
  });

  it.each(['outbound', 'stream'])(
    'resolves all Slack upload reply ids when completion omits shares for %s delivery',
    async (delivery) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, status: 200 }),
      );
      const channel = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts(),
      );
      await channel.connect();
      vi.mocked(appRef.current.client.files.info).mockResolvedValue({
        ok: true,
        file: {
          shares: {
            public: {
              C1234567890: [{ ts: 'upload-one' }, { ts: 'upload-two' }],
              OTHER: [{ ts: 'other-channel' }],
            },
            private: { C1234567890: [{ ts: 'upload-three' }] },
          },
        },
      });
      if (delivery === 'outbound') {
        const result = await channel.sendMessage(
          'sl:C1234567890',
          'Rendered.',
          {
            files: [
              {
                filename: 'report.txt',
                contentType: 'text/plain',
                sizeBytes: 1,
                content: new Uint8Array([120]),
              },
            ],
          },
        );
        expect(result).toEqual(
          expect.objectContaining({
            externalMessageIds: [
              '1710000000.100200',
              'upload-one',
              'upload-two',
              'upload-three',
            ],
          }),
        );
      } else {
        vi.mocked(appRef.current.client.apiCall).mockResolvedValue({
          ok: false,
        });
        await expect(
          channel.sendStreamingChunk('sl:C1234567890', 'x'.repeat(40_000), {
            done: true,
          }),
        ).resolves.toEqual({
          externalMessageIds: ['upload-one', 'upload-two', 'upload-three'],
        });
      }
      expect(appRef.current.client.files.info).toHaveBeenCalledWith({
        file: 'F123',
      });
    },
  );

  it('does not resend a visible Slack upload when receipt lookup fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200 }),
    );
    const channel = new SlackChannel('xoxb-token', 'xapp-token', createOpts());
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValue({ ok: false });
    vi.mocked(appRef.current.client.files.info).mockRejectedValue({
      data: { error: 'missing_scope' },
    });
    await expect(
      channel.sendStreamingChunk('sl:C1234567890', 'x'.repeat(40_000), {
        done: true,
      }),
    ).resolves.toBe(true);
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    expect(
      appRef.current.client.files.completeUploadExternal,
    ).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'F123' }),
      'Slack uploaded message references unavailable',
    );
  });

  it('uploads large Slack stream text as a UTF-8 snippet before split delivery', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200 }),
    );
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValue({ ok: false });
    vi.mocked(
      appRef.current.client.files.completeUploadExternal,
    ).mockResolvedValue({
      ok: true,
      files: [{ shares: { public: { C1234567890: [{ ts: 'snippet-ts' }] } } }],
    });
    await channel.sendStreamingChunk('sl:C1234567890', 'seed');

    await expect(
      channel.sendStreamingChunk('sl:C1234567890', '🙂'.repeat(8000), {
        done: true,
      }),
    ).resolves.toEqual({
      externalMessageIds: ['1710000000.100200', 'snippet-ts'],
    });

    expect(
      appRef.current.client.files.getUploadURLExternal,
    ).toHaveBeenCalledWith({
      filename: 'gantry-response.txt',
      length: 32_004,
      snippet_type: 'text',
    });
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
  });

  it('uploads Slack text above one UTF-8 MiB as a plain .txt file', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200 }),
    );
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValue({ ok: false });
    vi.mocked(
      appRef.current.client.files.completeUploadExternal,
    ).mockResolvedValue({
      ok: true,
      files: [{ shares: { private: { C1234567890: [{ ts: 'file-ts' }] } } }],
    });
    const text = `x${'🙂'.repeat(262_144)}`;

    await expect(
      channel.sendStreamingChunk('sl:C1234567890', text, { done: true }),
    ).resolves.toEqual({ externalMessageIds: ['file-ts'] });

    expect(
      appRef.current.client.files.getUploadURLExternal,
    ).toHaveBeenCalledWith({
      filename: 'gantry-response.txt',
      length: 1_048_577,
    });
  });

  it.each([0, 1])(
    'reports native and snippet reply ids after %i successful append parts',
    async (successfulParts) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, status: 200 }),
      );
      const channel = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts(),
      );
      await channel.connect();
      await askInThread('1710000000.000100');
      let appendCalls = 0;
      vi.mocked(appRef.current.client.apiCall).mockImplementation(
        async (method: string) => {
          if (method === 'chat.startStream')
            return { ok: true, stream_ts: 'native-ts' };
          if (method === 'chat.appendStream')
            return { ok: appendCalls++ < successfulParts };
          return { ok: true };
        },
      );
      vi.mocked(
        appRef.current.client.files.completeUploadExternal,
      ).mockResolvedValue({
        ok: true,
        files: [
          { shares: { public: { C1234567890: [{ ts: 'snippet-ts' }] } } },
        ],
      });
      const threadId = '1710000000.000100';
      await channel.sendStreamingChunk('sl:C1234567890', 'seed', { threadId });

      await expect(
        channel.sendStreamingChunk('sl:C1234567890', 'x'.repeat(40_000), {
          threadId,
          done: true,
        }),
      ).resolves.toEqual({ externalMessageIds: ['native-ts', 'snippet-ts'] });
      expect(
        appRef.current.client.files.completeUploadExternal,
      ).toHaveBeenCalledWith({
        files: [{ id: 'F123', title: 'Gantry response' }],
        channel_id: 'C1234567890',
        thread_ts: threadId,
      });
      expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    },
  );

  it('falls back to split Slack text when snippet upload fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 503 }),
    );
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValue({ ok: false });

    await expect(
      channel.sendStreamingChunk('sl:C1234567890', 'x'.repeat(20_000), {
        done: true,
      }),
    ).resolves.toEqual({ externalMessageIds: ['1710000000.100200'] });

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(5);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'stream_output_too_large' }),
      'Slack snippet fallback upload failed; using split text delivery',
    );
  });

  it('splits the rejected part when a snippet upload fails', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.chat.postMessage)
      .mockRejectedValueOnce({ status: 413, message: 'payload too large' })
      .mockResolvedValue({ ok: true, ts: '1710000000.500600' });
    vi.mocked(
      appRef.current.client.files.getUploadURLExternal,
    ).mockRejectedValueOnce(new Error('upload unavailable'));

    // A 413 is deterministic for the same payload: the fallback must post
    // smaller chunks, never replay the identical part.
    await expect(
      channel.sendMessage('sl:C1234567890', 'replay me', {
        replyTo: { messageId: 'late', providerRef: '1710000000.111222' },
      }),
    ).resolves.toMatchObject({ deliveredParts: 1, totalParts: 1 });

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(3);
    const calls = vi
      .mocked(appRef.current.client.chat.postMessage)
      .mock.calls.slice(1)
      .map(([payload]) => (payload as { text: string }).text);
    expect(
      appRef.current.client.chat.postMessage.mock.calls
        .slice(1)
        .map(([post]: [{ thread_ts?: string }]) => post.thread_ts),
    ).toEqual(['1710000000.111222', undefined]);
    expect(calls.join('')).toBe('replay me');
    expect(calls.every((text) => text.length < 'replay me'.length)).toBe(true);
  });

  it('clears Slack thread status for replace-only done without chat text', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValueOnce({
      ok: true,
    });

    await channel.sendProgressUpdate('sl:C1234567890', 'Done.', {
      done: true,
      replaceOnly: true,
      threadId: '1710000000.000111',
    });

    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      {
        channel_id: 'C1234567890',
        thread_ts: '1710000000.000111',
        status: 'active',
      },
    );
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('starts Slack thread status for action-only progress without chat text', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValueOnce({
      ok: true,
    });

    await channel.sendProgressUpdate('sl:C1234567890', '', {
      actionOnly: true,
      actionAffordances: [
        { kind: 'scheduler_pause_job', label: 'Pause', jobId: 'job-1' },
      ],
      threadId: '1710000000.000111',
    });

    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      {
        channel_id: 'C1234567890',
        thread_ts: '1710000000.000111',
        status: 'processing',
      },
    );
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('does not create a fresh Slack Done progress reply', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValueOnce({
      ok: true,
    });

    await channel.sendProgressUpdate('sl:C1234567890', 'Done.', {
      done: true,
      threadId: '1710000000.000111',
    });

    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      {
        channel_id: 'C1234567890',
        thread_ts: '1710000000.000111',
        status: 'active',
      },
    );
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('sets the session active for terminal Slack failure text without posting it', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValueOnce({
      ok: true,
    });

    await channel.sendProgressUpdate('sl:C1234567890', 'I hit an issue.', {
      done: true,
      threadId: '1710000000.000111',
    });

    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      {
        channel_id: 'C1234567890',
        thread_ts: '1710000000.000111',
        status: 'active',
      },
    );
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('falls back to chat for terminal Slack failure when thread status fails after status progress', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall)
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'missing_scope' });

    await channel.sendProgressUpdate('sl:C1234567890', 'Gathering context...', {
      threadId: '1710000000.000111',
    });
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    appRef.current.client.chat.postMessage.mockClear();
    appRef.current.client.chat.update.mockClear();

    await channel.sendProgressUpdate('sl:C1234567890', 'I hit an issue.', {
      done: true,
      threadId: '1710000000.000111',
    });

    expect(appRef.current.client.apiCall).toHaveBeenLastCalledWith(
      'agents.sessions.setStatus',
      {
        channel_id: 'C1234567890',
        thread_ts: '1710000000.000111',
        status: 'active',
      },
    );
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
      channel: 'C1234567890',
      text: 'I hit an issue.',
      thread_ts: '1710000000.000111',
    });
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('writes Slack assistant thread status from progress copy without chat text', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValueOnce({
      ok: true,
    });

    await channel.sendProgressUpdate('sl:C1234567890', 'Gathering context...', {
      threadId: '1710000000.000111',
    });

    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      {
        channel_id: 'C1234567890',
        thread_ts: '1710000000.000111',
        status: 'processing',
      },
    );
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('falls back to chat when Slack thread status returns ok false', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(logger.info).mockClear();
    vi.mocked(logger.warn).mockClear();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValueOnce({
      ok: false,
      error: 'missing_scope',
    });

    await channel.sendProgressUpdate('sl:C1234567890', 'Gathering context...', {
      threadId: '1710000000.000111',
    });

    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      {
        channel_id: 'C1234567890',
        thread_ts: '1710000000.000111',
        status: 'processing',
      },
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'C1234567890',
        threadTs: '1710000000.000111',
        key: 'progress:sl:C1234567890:1710000000.000111',
        statusText: 'Gathering context...',
        slackError: 'missing_scope',
      }),
      'Progress lifecycle slack thread status failed',
    );
    expect(logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      'Progress lifecycle slack thread status sent',
    );
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
      channel: 'C1234567890',
      text: 'Gathering context...',
      thread_ts: '1710000000.000111',
    });
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('falls back to chat when Slack thread status rejects', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(logger.info).mockClear();
    vi.mocked(logger.warn).mockClear();
    const err = new Error('slack unavailable');
    vi.mocked(appRef.current.client.apiCall).mockRejectedValueOnce(err);

    await channel.sendProgressUpdate('sl:C1234567890', 'Gathering context...', {
      threadId: '1710000000.000111',
    });

    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      {
        channel_id: 'C1234567890',
        thread_ts: '1710000000.000111',
        status: 'processing',
      },
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'C1234567890',
        threadTs: '1710000000.000111',
        key: 'progress:sl:C1234567890:1710000000.000111',
        statusText: 'Gathering context...',
        err,
      }),
      'Progress lifecycle slack thread status failed',
    );
    expect(logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      'Progress lifecycle slack thread status sent',
    );
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
      channel: 'C1234567890',
      text: 'Gathering context...',
      thread_ts: '1710000000.000111',
    });
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('falls back to the existing chat progress handle for terminal Slack failure text', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall)
      .mockResolvedValueOnce({ ok: false, error: 'missing_scope' })
      .mockResolvedValueOnce({ ok: false, error: 'missing_scope' });

    await channel.sendProgressUpdate('sl:C1234567890', 'Gathering context...', {
      threadId: '1710000000.000111',
    });
    appRef.current.client.chat.postMessage.mockClear();
    appRef.current.client.chat.update.mockClear();

    await channel.sendProgressUpdate('sl:C1234567890', 'I hit an issue.', {
      done: true,
      threadId: '1710000000.000111',
    });

    // Slack refused the first status, so the refusal holds. The terminal
    // write still asks once to set the session active, then the text goes to
    // the chat progress message.
    expect(appRef.current.client.apiCall).toHaveBeenCalledTimes(2);
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
      channel: 'C1234567890',
      ts: '1710000000.100200',
      text: 'I hit an issue.',
      blocks: [],
    });
  });

  it('keeps action-only Slack progress chat-silent when thread status fails', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValueOnce({
      ok: false,
      error: 'missing_scope',
    });

    await channel.sendProgressUpdate('sl:C1234567890', '', {
      actionOnly: true,
      actionAffordances: [
        { kind: 'scheduler_pause_job', label: 'Pause', jobId: 'job-1' },
      ],
      threadId: '1710000000.000111',
    });

    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'agents.sessions.setStatus',
      {
        channel_id: 'C1234567890',
        thread_ts: '1710000000.000111',
        status: 'processing',
      },
    );
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('edits and clears existing Slack progress for replace-only done', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    await channel.sendProgressUpdate('sl:C1234567890', 'Working on it...');
    await channel.sendProgressUpdate('sl:C1234567890', 'Done.', {
      done: true,
      replaceOnly: true,
    });
    expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
      channel: 'C1234567890',
      ts: '1710000000.100200',
      text: 'Done.',
      blocks: [],
    });
    appRef.current.client.chat.postMessage.mockClear();
    appRef.current.client.chat.update.mockClear();

    await channel.sendProgressUpdate('sl:C1234567890', 'Done.', {
      done: true,
      replaceOnly: true,
    });

    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
  });

  it('reports a replace-only Slack update without a card handle as not landed', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    const landed = await channel.sendProgressUpdate(
      'sl:C1234567890',
      'Still working',
      { replaceOnly: true },
    );

    expect(landed).toBe(false);
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
  });

  it('edits normal Slack done progress and clears the active handle', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    await channel.sendProgressUpdate('sl:C1234567890', 'Working on it...');
    await channel.sendProgressUpdate('sl:C1234567890', 'Done.', {
      done: true,
    });

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
    expect(appRef.current.client.chat.postMessage).toHaveBeenNthCalledWith(1, {
      channel: 'C1234567890',
      text: 'Working on it...',
    });
    expect(appRef.current.client.chat.update).toHaveBeenCalledTimes(1);
    expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
      channel: 'C1234567890',
      ts: '1710000000.100200',
      text: 'Done.',
      blocks: [],
    });

    appRef.current.client.chat.postMessage.mockClear();
    appRef.current.client.chat.update.mockClear();

    await channel.sendProgressUpdate('sl:C1234567890', 'Working on it...');

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('edits non-terminal Slack progress when its text changes beneath unchanged blocks', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    const view = {
      status: 'completed' as const,
      jobName: 'Lead enrichment',
      fallbackText: 'Completed plain fallback',
      result: {
        items: [{ outcome: 'done' as const, label: 'Added Acme' }],
      },
    };
    const actions = [
      {
        kind: 'scheduler_run_now' as const,
        label: 'Run again',
        jobId: 'job-1',
      },
    ];
    await channel.connect();

    await channel.sendProgressUpdate('sl:C1234567890', 'Working on it...', {
      jobNotificationView: view,
      actionAffordances: actions,
    });
    await channel.sendProgressUpdate('sl:C1234567890', 'Still working...', {
      jobNotificationView: view,
      actionAffordances: actions,
    });

    expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
      channel: 'C1234567890',
      ts: '1710000000.100200',
      text: 'Still working...',
      blocks: slackJobNotificationBlocks(view, actions, {
        providerAccountId: 'slack_default',
      }),
    });
  });

  it('deduplicates structured terminal Slack presentations by their blocks', () => {
    const view = {
      status: 'completed' as const,
      jobName: 'Lead enrichment',
      fallbackText: 'Completed plain fallback',
      result: {
        items: [{ outcome: 'done' as const, label: 'Added Acme' }],
      },
    };
    const options = { done: true, jobNotificationView: view };

    expect(
      slackProgressPresentation('First terminal text', options).contentKey,
    ).toBe(
      slackProgressPresentation('Replayed terminal text', options).contentKey,
    );
  });

  it('edits a terminal structured Slack notice with native blocks and actions', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    const view = {
      status: 'completed' as const,
      jobName: 'Lead enrichment',
      fallbackText: 'Completed plain fallback',
      result: {
        items: [{ outcome: 'done' as const, label: 'Added Acme' }],
      },
    };
    const actions = [
      {
        kind: 'scheduler_run_now' as const,
        label: 'Run again',
        jobId: 'job-1',
      },
    ];
    await channel.connect();
    await channel.sendProgressUpdate('sl:C1234567890', 'Working on it...');

    await channel.sendProgressUpdate('sl:C1234567890', view.fallbackText, {
      done: true,
      jobNotificationView: view,
      actionAffordances: actions,
    });

    expect(appRef.current.client.chat.update).toHaveBeenLastCalledWith({
      channel: 'C1234567890',
      ts: '1710000000.100200',
      text: view.fallbackText,
      blocks: slackJobNotificationBlocks(view, actions, {
        providerAccountId: 'slack_default',
      }),
    });
  });

  it('posts a no-handle terminal structured Slack notice with native blocks', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    const view = {
      status: 'completed' as const,
      jobName: 'Lead enrichment',
      fallbackText: 'Completed plain fallback',
      result: {
        items: [{ outcome: 'done' as const, label: 'Added Acme' }],
      },
    };
    await channel.connect();

    await channel.sendProgressUpdate('sl:C1234567890', view.fallbackText, {
      done: true,
      jobNotificationView: view,
    });

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
      channel: 'C1234567890',
      text: view.fallbackText,
      blocks: slackJobNotificationBlocks(view, undefined, {
        providerAccountId: 'slack_default',
      }),
    });
  });

  it('falls back to text when a terminal structured Slack update rejects blocks', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    const view = {
      status: 'completed' as const,
      jobName: 'Lead enrichment',
      fallbackText: 'Completed plain fallback',
      result: {
        items: [{ outcome: 'done' as const, label: 'Added Acme' }],
      },
    };
    const actions = [
      {
        kind: 'scheduler_run_now' as const,
        label: 'Run again',
        jobId: 'job-1',
      },
    ];
    await channel.connect();
    await channel.sendProgressUpdate('sl:C1234567890', 'Working on it...');
    appRef.current.client.chat.update.mockRejectedValueOnce(
      new Error('invalid_blocks'),
    );

    await channel.sendProgressUpdate('sl:C1234567890', view.fallbackText, {
      done: true,
      jobNotificationView: view,
      actionAffordances: actions,
    });

    expect(appRef.current.client.chat.update).toHaveBeenNthCalledWith(1, {
      channel: 'C1234567890',
      ts: '1710000000.100200',
      text: view.fallbackText,
      blocks: slackJobNotificationBlocks(view, actions, {
        providerAccountId: 'slack_default',
      }),
    });
    expect(appRef.current.client.chat.update).toHaveBeenNthCalledWith(2, {
      channel: 'C1234567890',
      ts: '1710000000.100200',
      text: view.fallbackText,
      blocks: slackMessageActionBlocks(view.fallbackText, actions, {
        actionOnly: true,
        providerAccountId: 'slack_default',
      }),
    });
  });

  it('falls back to text and action-only blocks when a terminal structured Slack post rejects blocks', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    const view = {
      status: 'completed' as const,
      jobName: 'Lead enrichment',
      fallbackText: 'Completed plain fallback',
      result: {
        items: [{ outcome: 'done' as const, label: 'Added Acme' }],
      },
    };
    const actions = [
      {
        kind: 'scheduler_run_now' as const,
        label: 'Run again',
        jobId: 'job-1',
      },
    ];
    await channel.connect();
    appRef.current.client.chat.postMessage.mockRejectedValueOnce(
      new Error('invalid_blocks'),
    );

    await channel.sendProgressUpdate('sl:C1234567890', view.fallbackText, {
      done: true,
      jobNotificationView: view,
      actionAffordances: actions,
    });

    expect(appRef.current.client.chat.postMessage).toHaveBeenNthCalledWith(1, {
      channel: 'C1234567890',
      text: view.fallbackText,
      blocks: slackJobNotificationBlocks(view, actions, {
        providerAccountId: 'slack_default',
      }),
    });
    expect(appRef.current.client.chat.postMessage).toHaveBeenNthCalledWith(2, {
      channel: 'C1234567890',
      text: view.fallbackText,
      blocks: slackMessageActionBlocks(view.fallbackText, actions, {
        actionOnly: true,
        providerAccountId: 'slack_default',
      }),
    });
  });

  it('rethrows a terminal structured Slack post transport error without retrying', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    const transportError = Object.assign(new Error('socket hang up'), {
      code: 'ETIMEDOUT',
    });
    await channel.connect();
    appRef.current.client.chat.postMessage.mockRejectedValueOnce(
      transportError,
    );

    await expect(
      channel.sendProgressUpdate('sl:C1234567890', 'Completed plain fallback', {
        done: true,
        jobNotificationView: {
          status: 'completed',
          jobName: 'Lead enrichment',
          fallbackText: 'Completed plain fallback',
          result: {
            items: [{ outcome: 'done', label: 'Added Acme' }],
          },
        },
      }),
    ).rejects.toBe(transportError);
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
  });

  it('rethrows a terminal structured Slack post rate-limit error', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    const rateLimitError = Object.assign(new Error('ratelimited'), {
      code: 'ratelimited',
    });
    await channel.connect();
    appRef.current.client.chat.postMessage.mockRejectedValueOnce(
      rateLimitError,
    );

    await expect(
      channel.sendProgressUpdate('sl:C1234567890', 'Completed plain fallback', {
        done: true,
        jobNotificationView: {
          status: 'completed',
          jobName: 'Lead enrichment',
          fallbackText: 'Completed plain fallback',
          result: {
            items: [{ outcome: 'done', label: 'Added Acme' }],
          },
        },
      }),
    ).rejects.toBe(rateLimitError);
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
  });

  it('drops stale Slack progress updates after a generation is done', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    await channel.sendProgressUpdate('sl:C1234567890', 'Working on it...', {
      generation: 1,
    });
    await channel.sendProgressUpdate('sl:C1234567890', 'Done.', {
      done: true,
      generation: 1,
    });

    appRef.current.client.chat.postMessage.mockClear();
    appRef.current.client.chat.update.mockClear();

    await channel.sendProgressUpdate('sl:C1234567890', 'Still working...', {
      generation: 1,
    });

    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
  });

  it('starts a fresh Slack progress handle when generation changes under the same chat key', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    await channel.sendProgressUpdate('sl:C1234567890', 'Working on it...', {
      generation: 1,
    });
    await channel.sendProgressUpdate('sl:C1234567890', 'Working on it...', {
      generation: 2,
    });

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(2);
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();

    await channel.sendProgressUpdate('sl:C1234567890', 'Done.', {
      done: true,
      replaceOnly: true,
      generation: 1,
    });
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();

    await channel.sendProgressUpdate('sl:C1234567890', 'Done.', {
      done: true,
      replaceOnly: true,
      generation: 3,
    });
    expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
      channel: 'C1234567890',
      ts: '1710000000.100200',
      text: 'Done.',
      blocks: [],
    });
  });

  it('lets newer replace-only Slack progress take over the existing generation', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    await channel.sendProgressUpdate('sl:C1234567890', 'Waiting...', {
      generation: 4,
    });
    appRef.current.client.chat.postMessage.mockClear();
    appRef.current.client.chat.update.mockClear();

    await channel.sendProgressUpdate('sl:C1234567890', 'Waiting...', {
      replaceOnly: true,
      generation: 7,
    });
    await channel.sendProgressUpdate('sl:C1234567890', 'Stale waiting...', {
      replaceOnly: true,
      generation: 6,
    });

    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();

    await channel.sendProgressUpdate('sl:C1234567890', 'Continuing...', {
      replaceOnly: true,
      generation: 8,
    });

    expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
      channel: 'C1234567890',
      ts: '1710000000.100200',
      text: 'Continuing...',
      blocks: [],
    });
  });

  it('restores Slack progress handles after restart for newer replace-only generations', async () => {
    const runtimeHome = fs.mkdtempSync('/tmp/gantry-slack-progress-');
    const savedHome = process.env.GANTRY_HOME;
    process.env.GANTRY_HOME = runtimeHome;
    try {
      const first = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await first.connect();
      await first.sendProgressUpdate('sl:C1234567890', 'Waiting...', {
        generation: 4,
      });

      const second = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await second.connect();
      appRef.current.client.chat.postMessage.mockClear();
      appRef.current.client.chat.update.mockClear();
      await second.sendProgressUpdate('sl:C1234567890', 'Waiting...', {
        replaceOnly: true,
        generation: 7,
      });
      await second.sendProgressUpdate('sl:C1234567890', 'Stale waiting...', {
        replaceOnly: true,
        generation: 6,
      });

      expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
      expect(appRef.current.client.chat.update).not.toHaveBeenCalled();

      await second.sendProgressUpdate('sl:C1234567890', 'Continuing...', {
        replaceOnly: true,
        generation: 8,
      });

      expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
        channel: 'C1234567890',
        ts: '1710000000.100200',
        text: 'Continuing...',
        blocks: [],
      });
    } finally {
      if (savedHome === undefined) delete process.env.GANTRY_HOME;
      else process.env.GANTRY_HOME = savedHome;
      fs.rmSync(runtimeHome, { recursive: true, force: true });
    }
  });

  it('lazily marks a prior-process Slack card stale and posts fresh work', async () => {
    const runtimeHome = fs.mkdtempSync('/tmp/gantry-slack-progress-');
    const savedHome = process.env.GANTRY_HOME;
    process.env.GANTRY_HOME = runtimeHome;
    try {
      const first = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await first.connect();
      await first.sendProgressUpdate('sl:C1234567890', 'Waiting...', {
        generation: 4,
      });

      const runDir = `${runtimeHome}/run`;
      const stateFile = fs
        .readdirSync(runDir)
        .find((name) => name.startsWith('slack-progress-state-'));
      expect(stateFile).toBeTruthy();
      const statePath = `${runDir}/${stateFile}`;
      const entries = JSON.parse(fs.readFileSync(statePath, 'utf8')) as any[];
      entries[0][1].ownerProcessId = process.pid;
      entries[0][1].ownerBootNonce = 'prior-process-boot';
      fs.writeFileSync(statePath, JSON.stringify(entries));

      appRef.current.client.chat.postMessage.mockClear();
      appRef.current.client.chat.update.mockClear();
      const second = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await second.connect();

      expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
      expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();

      await second.sendProgressUpdate('sl:C1234567890', 'Working again...', {
        generation: 5,
      });

      expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
        channel: 'C1234567890',
        ts: '1710000000.100200',
        text: 'Interrupted by a restart.',
        blocks: [],
      });
      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
        channel: 'C1234567890',
        text: 'Working again...',
      });
      expect(
        appRef.current.client.chat.update.mock.invocationCallOrder[0],
      ).toBeLessThan(
        appRef.current.client.chat.postMessage.mock.invocationCallOrder[0]!,
      );
    } finally {
      if (savedHome === undefined) delete process.env.GANTRY_HOME;
      else process.env.GANTRY_HOME = savedHome;
      fs.rmSync(runtimeHome, { recursive: true, force: true });
    }
  });

  it('cleans up prior-process Slack ownership before comparing reset generations', async () => {
    const runtimeHome = fs.mkdtempSync('/tmp/gantry-slack-progress-');
    const savedHome = process.env.GANTRY_HOME;
    process.env.GANTRY_HOME = runtimeHome;
    try {
      const first = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await first.connect();
      await first.sendProgressUpdate('sl:C1234567890', 'Newer work...', {
        generation: 5,
      });

      const runDir = `${runtimeHome}/run`;
      const stateFile = fs
        .readdirSync(runDir)
        .find((name) => name.startsWith('slack-progress-state-'));
      expect(stateFile).toBeTruthy();
      const statePath = `${runDir}/${stateFile}`;
      const entries = JSON.parse(fs.readFileSync(statePath, 'utf8')) as any[];
      entries[0][1].ownerBootNonce = 'prior-process-boot';
      fs.writeFileSync(statePath, JSON.stringify(entries));

      const second = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await second.connect();
      appRef.current.client.chat.postMessage.mockClear();
      appRef.current.client.chat.update.mockClear();

      await expect(
        second.sendProgressUpdate('sl:C1234567890', 'Restarted work...', {
          generation: 1,
        }),
      ).resolves.toBe(true);

      expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
        channel: 'C1234567890',
        ts: '1710000000.100200',
        text: 'Interrupted by a restart.',
        blocks: [],
      });
      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
        channel: 'C1234567890',
        text: 'Restarted work...',
      });
    } finally {
      if (savedHome === undefined) delete process.env.GANTRY_HOME;
      else process.env.GANTRY_HOME = savedHome;
      fs.rmSync(runtimeHome, { recursive: true, force: true });
    }
  });

  it('treats legacy Slack progress without ownership as prior-process work', async () => {
    const runtimeHome = fs.mkdtempSync('/tmp/gantry-slack-progress-');
    const savedHome = process.env.GANTRY_HOME;
    process.env.GANTRY_HOME = runtimeHome;
    try {
      const first = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await first.connect();
      await first.sendProgressUpdate('sl:C1234567890', 'Waiting...');

      const runDir = `${runtimeHome}/run`;
      const stateFile = fs
        .readdirSync(runDir)
        .find((name) => name.startsWith('slack-progress-state-'));
      expect(stateFile).toBeTruthy();
      const statePath = `${runDir}/${stateFile}`;
      const entries = JSON.parse(fs.readFileSync(statePath, 'utf8')) as any[];
      delete entries[0][1].ownerBootNonce;
      fs.writeFileSync(statePath, JSON.stringify(entries));

      const second = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await second.connect();
      appRef.current.client.chat.postMessage.mockClear();
      appRef.current.client.chat.update.mockClear();

      await second.sendProgressUpdate('sl:C1234567890', 'Working again...');

      expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
        channel: 'C1234567890',
        ts: '1710000000.100200',
        text: 'Interrupted by a restart.',
        blocks: [],
      });
      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
        channel: 'C1234567890',
        text: 'Working again...',
      });
    } finally {
      if (savedHome === undefined) delete process.env.GANTRY_HOME;
      else process.env.GANTRY_HOME = savedHome;
      fs.rmSync(runtimeHome, { recursive: true, force: true });
    }
  });

  it('posts fresh Slack work when the prior-process stale edit fails', async () => {
    const runtimeHome = fs.mkdtempSync('/tmp/gantry-slack-progress-');
    const savedHome = process.env.GANTRY_HOME;
    process.env.GANTRY_HOME = runtimeHome;
    try {
      const first = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await first.connect();
      await first.sendProgressUpdate('sl:C1234567890', 'Waiting...');

      const runDir = `${runtimeHome}/run`;
      const stateFile = fs
        .readdirSync(runDir)
        .find((name) => name.startsWith('slack-progress-state-'));
      expect(stateFile).toBeTruthy();
      const statePath = `${runDir}/${stateFile}`;
      const entries = JSON.parse(fs.readFileSync(statePath, 'utf8')) as any[];
      entries[0][1].ownerBootNonce = 'prior-process-boot';
      fs.writeFileSync(statePath, JSON.stringify(entries));

      const second = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await second.connect();
      appRef.current.client.chat.postMessage.mockClear();
      appRef.current.client.chat.update.mockRejectedValueOnce(
        new Error('stale edit failed'),
      );

      await expect(
        second.sendProgressUpdate('sl:C1234567890', 'Working again...'),
      ).resolves.toBe(true);

      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
        channel: 'C1234567890',
        text: 'Working again...',
      });
    } finally {
      if (savedHome === undefined) delete process.env.GANTRY_HOME;
      else process.env.GANTRY_HOME = savedHome;
      fs.rmSync(runtimeHome, { recursive: true, force: true });
    }
  });

  it('drops persisted Slack progress handles for a different channel', async () => {
    const runtimeHome = fs.mkdtempSync('/tmp/gantry-slack-progress-');
    const savedHome = process.env.GANTRY_HOME;
    process.env.GANTRY_HOME = runtimeHome;
    try {
      const first = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await first.connect();
      await first.sendProgressUpdate('sl:C1234567890', 'Waiting...', {
        generation: 4,
      });

      const runDir = `${runtimeHome}/run`;
      const stateFile = fs
        .readdirSync(runDir)
        .find((name) => name.startsWith('slack-progress-state-'));
      expect(stateFile).toBeTruthy();
      const statePath = `${runDir}/${stateFile}`;
      const entries = JSON.parse(fs.readFileSync(statePath, 'utf8')) as any[];
      entries[0][1].channelId = 'C9999999999';
      fs.writeFileSync(statePath, JSON.stringify(entries));

      const second = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await second.connect();
      appRef.current.client.chat.postMessage.mockClear();
      appRef.current.client.chat.update.mockClear();

      await second.sendProgressUpdate('sl:C1234567890', 'Continuing...', {
        replaceOnly: true,
        generation: 5,
      });

      expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
      expect(appRef.current.client.chat.update).not.toHaveBeenCalled();

      await second.sendProgressUpdate('sl:C1234567890', 'Working again...', {
        generation: 6,
      });

      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
        channel: 'C1234567890',
        text: 'Working again...',
      });
      expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
    } finally {
      if (savedHome === undefined) delete process.env.GANTRY_HOME;
      else process.env.GANTRY_HOME = savedHome;
      fs.rmSync(runtimeHome, { recursive: true, force: true });
    }
  });

  it('publishes Slack App Home without extra CTA buttons', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();

    const handlers = appRef.current.eventHandlers.get('app_home_opened') || [];
    expect(handlers.length).toBeGreaterThan(0);
    await handlers[0]({ event: { user: 'U123' } });

    const publishCall = vi
      .mocked(appRef.current.client.views.publish)
      .mock.calls.at(-1)?.[0];
    const serializedBlocks = JSON.stringify(publishCall?.view?.blocks || []);
    expect(serializedBlocks).not.toContain('Open');
  });

  it("passes an offered remember code verbatim into the durable claim settles it with its remembered receipt settles an unoffered code once-only with today's receipt and renders and settles a memory_forget tap on Slack", async () => {
    const runRemember = async (offered: boolean) => {
      const channel = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOptsWithApproverHook(['U_APPROVER']) as any,
      );
      await channel.connect();
      const request: PermissionApprovalRequest = {
        requestId: `slack-remember-${offered ? 'offered' : 'unoffered'}`,
        sourceAgentFolder: 'slack_main',
        targetJid: 'sl:C123',
        toolName: 'Bash',
        toolInput: { command: 'git log' },
        cardAffordances: {
          eligible: true,
          offered: offered ? ['remember_allow_exact'] : [],
          destructive: false,
          protected: false,
          preTapLines: [
            'Allow will remember: this exact action',
            'No will remember: this exact action.',
          ],
          postTapLines: {
            remember_allow_exact:
              'Remembered: this exact action. Change it any time with /permissions.',
          },
        },
      };
      const repository = configureSlackPermissionRequest(request);
      const approval = channel
        .requestPermissionApproval('sl:C123', request)
        .then(requirePermissionDecision);
      await flushSlackPromptRegistration();
      const respond = vi
        .fn()
        .mockRejectedValueOnce(new Error('show receipt'))
        .mockResolvedValueOnce({});
      const actionId = 'gantry_perm_decision_remember_allow_exact';
      const actionValue = offered
        ? latestSlackPermissionActionValue(actionId)
        : {
            ...latestSlackPermissionActionValue(
              'gantry_perm_decision_allow_once',
            ),
            decision: 'remember_allow_exact',
          };
      await appRef.current.actionHandlers.get(actionId)?.({
        ack: vi.fn().mockResolvedValue(undefined),
        respond,
        body: {
          channel: { id: 'C123' },
          response_url: 'https://hooks.slack.test/actions/remember',
          user: { id: 'U_APPROVER', name: 'Approver' },
        },
        action: {
          value: JSON.stringify(actionValue),
        },
      });
      return {
        repository,
        decision: await approval,
        receipt: respond.mock.calls.at(-1)?.[0]?.text,
      };
    };

    const offered = await runRemember(true);
    expect(
      offered.repository.claimPendingPermissionCallback,
    ).toHaveBeenCalledWith({
      claim: expect.objectContaining({
        intent: expect.objectContaining({ mode: 'remember_allow_exact' }),
      }),
    });
    expect(offered.decision.permissionCallbackClaim).toMatchObject({
      effectiveRememberCode: 'remember_allow_exact',
    });
    expect(offered.receipt).toBe(
      'Remembered: this exact action. Change it any time with /permissions.',
    );

    const unoffered = await runRemember(false);
    expect(
      unoffered.repository.claimPendingPermissionCallback,
    ).toHaveBeenCalledWith({
      claim: expect.objectContaining({
        intent: expect.objectContaining({ mode: 'remember_allow_exact' }),
      }),
    });
    expect(unoffered.decision).toMatchObject({
      approved: true,
      mode: 'allow_once',
    });
    expect(unoffered.decision.permissionCallbackClaim).not.toHaveProperty(
      'effectiveRememberCode',
    );
    expect(unoffered.receipt).toBe('Approved for this run only: this request.');

    const onMessageAction = vi.fn(async () => ({
      state: 'applied' as const,
      receipt: 'Forgot.',
    }));
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOptsWithApproverHook(['U_APPROVER']),
      onMessageAction,
    } as any);
    await channel.connect();
    await channel.sendMessage('sl:C1234567890', 'Permissions', {
      actionAffordances: [
        {
          kind: 'memory_forget',
          label: 'Forget a1b2c3',
          recordId: '30000000-0000-4000-8000-000000000001',
          agentRouteKey: 'agent-route',
        },
      ],
    });
    const message =
      appRef.current.client.chat.postMessage.mock.calls.at(-1)?.[0];
    const forgetButton = message.blocks
      .flatMap((block: any) => block.elements ?? [])
      .find((button: any) => button.text?.text === 'Forget a1b2c3');
    expect(forgetButton).toBeDefined();
    const ack = vi.fn().mockResolvedValue(undefined);
    await slackActionHandler(forgetButton.action_id)?.({
      ack,
      action: { value: forgetButton.value },
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U_APPROVER' },
        message: { thread_ts: '1710000000.000111' },
      },
    });
    expect(ack).toHaveBeenCalledOnce();
    expect(onMessageAction).toHaveBeenCalledWith({
      kind: 'memory_forget',
      conversationJid: 'sl:C1234567890',
      providerAccountId: 'slack_default',
      threadId: '1710000000.000111',
      userId: 'U_APPROVER',
      recordId: '30000000-0000-4000-8000-000000000001',
      agentRouteKey: 'agent-route',
    });
    expect(appRef.current.client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: 'C1234567890',
      user: 'U_APPROVER',
      text: 'Forgot.',
    });

    onMessageAction
      .mockResolvedValueOnce({ state: 'applied', receipt: 'Forgot once.' })
      .mockResolvedValueOnce({ state: 'stale', receipt: 'Already forgotten.' });
    const actionArgs = {
      ack: vi.fn().mockResolvedValue(undefined),
      action: { value: forgetButton.value },
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U_APPROVER' },
        message: { ts: '1710000000.000222', thread_ts: '1710000000.000111' },
      },
    };
    await Promise.all([
      slackActionHandler(forgetButton.action_id)?.(actionArgs),
      slackActionHandler(forgetButton.action_id)?.(actionArgs),
    ]);
    expect(
      appRef.current.client.chat.postEphemeral.mock.calls.slice(-2),
    ).toEqual([
      [
        {
          channel: 'C1234567890',
          user: 'U_APPROVER',
          text: 'Forgot once.',
        },
      ],
      [
        {
          channel: 'C1234567890',
          user: 'U_APPROVER',
          text: 'Already forgotten.',
        },
      ],
    ]);

    onMessageAction.mockResolvedValueOnce({
      state: 'applied',
      receipt: 'Forgot despite edit failure.',
      permissionMemoryListView: {
        text: 'Current permission mode: auto (agent/default).',
        affordances: [],
      },
    });
    appRef.current.client.chat.update.mockRejectedValueOnce(
      new Error('edit failed'),
    );
    await expect(
      slackActionHandler(forgetButton.action_id)?.(actionArgs),
    ).rejects.toThrow('edit failed');
    expect(appRef.current.client.chat.postEphemeral).toHaveBeenLastCalledWith({
      channel: 'C1234567890',
      user: 'U_APPROVER',
      text: 'Forgot despite edit failure.',
    });
  });

  it('replaces the list message with the re-listed view under the source-message lock and sends the confirmation reply on Slack', async () => {
    const onMessageAction = vi.fn(async () => ({
      state: 'applied' as const,
      receipt: 'Forgot.',
      permissionMemoryListView: {
        text: 'Current permission mode: auto (agent/default).\nAllow · read-only reads · anywhere · 2 Sep · Ada',
        affordances: [],
      },
    }));
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOptsWithApproverHook(['U_APPROVER']),
      onMessageAction,
    } as any);
    await channel.connect();
    await channel.sendMessage('sl:C1234567890', 'Permissions', {
      actionAffordances: [
        {
          kind: 'memory_forget',
          label: 'Forget a1b2c3',
          recordId: '30000000-0000-4000-8000-000000000001',
          agentRouteKey: 'agent-route',
        },
      ],
    });
    const message =
      appRef.current.client.chat.postMessage.mock.calls.at(-1)?.[0];
    const forgetButton = message.blocks
      .flatMap((block: any) => block.elements ?? [])
      .find((button: any) => button.text?.text === 'Forget a1b2c3');

    await slackActionHandler(forgetButton.action_id)?.({
      ack: vi.fn().mockResolvedValue(undefined),
      action: { value: forgetButton.value },
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U_APPROVER' },
        message: { ts: '1710000000.000222', thread_ts: '1710000000.000111' },
      },
    });

    expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
      channel: 'C1234567890',
      ts: '1710000000.000222',
      text: 'Current permission mode: auto (agent/default).\nAllow · read-only reads · anywhere · 2 Sep · Ada',
      blocks: [],
    });
    expect(appRef.current.client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: 'C1234567890',
      user: 'U_APPROVER',
      text: 'Forgot.',
    });
  });

  it('keeps Slack permission details in the private full-view modal', async () => {
    defaultSlackPermissionApproverIds.add('U_APPROVER');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const approvalPromise = requestSlackPermissionApproval(channel, 'sl:C123', {
      requestId: 'perm-cmd',
      sourceAgentFolder: 'slack_main',
      targetJid: 'sl:C123',
      threadId: '1711111111.000100',
      toolName: 'Bash',
      toolInput: {
        command: 'git status --short',
      },
    });
    await flushSlackPromptRegistration();
    expect(appRef.current.client.chat.postEphemeral).not.toHaveBeenCalled();
    const postCall = vi
      .mocked(appRef.current.client.chat.postMessage)
      .mock.calls.at(-1)?.[0];
    expect(postCall?.thread_ts).toBe('1711111111.000100');
    expect(JSON.stringify(postCall?.blocks || [])).not.toContain(
      'git status --short',
    );
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
    const actionsBlock = postCall?.blocks?.find(
      (block: any) => block.type === 'actions',
    ) as { elements?: Array<{ action_id?: string }> } | undefined;
    const actionIds = (actionsBlock?.elements || []).map(
      (element) => element.action_id,
    );
    expect(new Set(actionIds).size).toBe(actionIds.length);
    expect(actionIds).toContain('gantry_perm_full_view');
    expect(actionIds).toContain('gantry_perm_decision_allow_once');

    for (const actionId of SLACK_PERMISSION_DECISION_ACTION_IDS) {
      expect(appRef.current.actionHandlers.has(actionId)).toBe(true);
    }
    const fullViewHandler = appRef.current.actionHandlers.get(
      'gantry_perm_full_view',
    );
    await fullViewHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C123' },
        trigger_id: 'trigger-full-view',
        user: { id: 'U_APPROVER' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_full_view'),
        ),
      },
    });
    expect(appRef.current.client.views.open).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger_id: 'trigger-full-view',
        view: expect.objectContaining({
          callback_id: 'gantry_perm_full_view_modal',
          blocks: expect.arrayContaining([
            expect.objectContaining({
              text: expect.objectContaining({
                text: expect.stringContaining('git status --short'),
              }),
            }),
          ]),
        }),
      }),
    );
    const actionHandler = appRef.current.actionHandlers.get(
      'gantry_perm_decision_allow_once',
    );
    const respond = vi.fn().mockResolvedValue({});
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond,
      body: {
        response_url: 'https://hooks.slack.test/actions/perm-cmd',
        user: { id: 'U_APPROVER', name: 'Approver' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    await expect(approvalPromise).resolves.toEqual(
      expect.objectContaining({ approved: true }),
    );
    expect(respond).toHaveBeenCalledWith(
      expect.objectContaining({
        replace_original: true,
        text: expect.stringContaining('Approved for this run only:'),
      }),
    );
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
  });

  it('opens durable Slack permission full-view payloads after channel restart', async () => {
    const request: PermissionApprovalRequest = {
      requestId: 'perm-durable-full-view',
      sourceAgentFolder: 'slack_main',
      targetJid: 'sl:C123',
      decisionPolicy: 'same_channel' as const,
      toolName: 'Bash',
    };
    configureSlackPermissionRequest(request);
    await bindPendingPermissionInteractionMessage({
      request,
      decisionOptions: ['allow_once', 'cancel'],
      callbackId: 'slack-full-view-alias',
      fullView: {
        label: 'View full command',
        title: 'Full command',
        filename: 'permission-command.txt',
        content: 'git status --short',
      },
    });
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const fullViewHandler = appRef.current.actionHandlers.get(
      'gantry_perm_full_view',
    );
    await fullViewHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C123' },
        trigger_id: 'trigger-full-view',
        user: { id: 'U_APPROVER' },
      },
      action: {
        value: JSON.stringify({
          callback: {
            providerAlias: 'slack-full-view-alias',
            scope: {
              appId: 'default',
              sourceAgentFolder: 'slack_main',
              interactionId: 'perm-durable-full-view',
            },
            matchKind: 'individual',
          },
        }),
      },
    });

    expect(appRef.current.client.views.open).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger_id: 'trigger-full-view',
        view: expect.objectContaining({
          blocks: expect.arrayContaining([
            expect.objectContaining({
              text: expect.objectContaining({
                text: expect.stringContaining('git status --short'),
              }),
            }),
          ]),
        }),
      }),
    );
  });

  it('applies approval when the Slack prompt edit fails', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const respond = vi
      .fn()
      .mockRejectedValueOnce(new Error('Slack edit failed'));

    const approvalPromise = requestSlackPermissionApproval(channel, 'sl:C123', {
      requestId: 'perm-edit-fallback',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
    });
    await flushSlackPromptRegistration();
    await appRef.current.actionHandlers.get(
      'gantry_perm_decision_allow_once',
    )?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond,
      body: {
        channel: { id: 'C123' },
        response_url: 'https://hooks.slack.test/actions/perm-edit-fallback',
        user: { id: 'U_APPROVER', name: 'Approver' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    await expect(approvalPromise).resolves.toMatchObject({ approved: true });
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(
      expect.objectContaining({
        replace_original: true,
        text: expect.stringContaining('Approved for this run only:'),
      }),
    );
    expect(appRef.current.client.chat.update).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C123',
        text: expect.stringContaining('Approved for this run only:'),
      }),
    );
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
  });

  it('resolves every Slack permission waiter on disconnect after a retryable durable claim', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const first = requestSlackPermissionApproval(channel, 'sl:C123', {
      requestId: 'perm-disconnect-first',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
    });
    await flushSlackPromptRegistration();
    const second = requestSlackPermissionApproval(channel, 'sl:C123', {
      requestId: 'perm-disconnect-retryable',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
    });
    await flushSlackPromptRegistration();
    const repository = configureSlackPermissionRequest({
      requestId: 'perm-disconnect-retryable',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
    });
    repository.claimPendingPermissionCallback.mockRejectedValue(
      new Error('database unavailable'),
    );

    await appRef.current.actionHandlers.get('gantry_perm_decision_cancel')?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond: vi.fn().mockResolvedValue({}),
      body: {
        channel: { id: 'C123' },
        response_url: 'https://hooks.slack.test/actions/retryable',
        user: { id: 'U_APPROVER', name: 'Approver' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_cancel'),
        ),
      },
    });
    await channel.disconnect();

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({
        approved: false,
        mode: 'cancel',
        decidedBy: 'system',
        reason: 'Slack channel disconnected',
      }),
      expect.objectContaining({
        approved: false,
        mode: 'cancel',
        decidedBy: 'system',
        reason: 'Slack channel disconnected',
      }),
    ]);
  });

  it('preserves a Slack permission waiter owned by an in-flight winner on disconnect', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const request: PermissionApprovalRequest = {
      requestId: 'perm-disconnect-winner',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
    };
    const repository = configureSlackPermissionRequest(request);
    const approval = channel
      .requestPermissionApproval('sl:C123', request)
      .then(requirePermissionDecision);
    await flushSlackPromptRegistration();
    const scope = {
      appId: 'default',
      sourceAgentFolder: 'slack_main',
      interactionId: request.requestId,
    };
    const group = await repository.findPendingPermissionPrompt({ scope });
    group!.prompt.claim = {
      id: 'holder',
      scope,
      intent: {
        mode: 'allow_once',
        approverRef: 'owner',
        decidedAt: '2026-07-17T00:00:00.000Z',
      },
      match: {
        kind: 'individual',
        canonicalId: request.requestId,
        providerAliases: [],
      },
    };
    group!.prompt.settlementState = 'claimed';
    repository.claimPendingPermissionCallback.mockResolvedValue(null);
    let resolved = false;
    void approval.then(() => {
      resolved = true;
    });

    await channel.disconnect();
    await Promise.resolve();

    expect(resolved).toBe(false);
    const prompts = (channel as any).pendingPermissionPrompts as Map<
      string,
      any
    >;
    expect(prompts.size).toBe(1);
    const pending = prompts.values().next().value;
    clearTimeout(pending.timer);
    pending.resolve({ approved: true, mode: 'allow_once', decidedBy: 'owner' });
    prompts.clear();
    await approval;
  });

  it('resolves an ownerless Slack permission waiter on disconnect', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const request: PermissionApprovalRequest = {
      requestId: 'perm-disconnect-ownerless',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
    };
    const approval = requestSlackPermissionApproval(
      channel,
      'sl:C123',
      request,
    );
    await flushSlackPromptRegistration();
    configurePendingInteractionDurability({
      repository: {
        claimPendingPermissionCallback: vi.fn(async () => null),
        findPendingPermissionPrompt: vi.fn(async () => null),
      } as never,
    });

    await channel.disconnect();

    await expect(approval).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
      decidedBy: 'system',
      reason: 'Slack channel disconnected',
    });
    expect((channel as any).pendingPermissionPrompts.size).toBe(0);
  });

  it('drops matching Slack permission and question waiters without resolving them', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const permissionRequest: PermissionApprovalRequest = {
      requestId: 'permission-drop-shadow',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
    };
    const questionRequest = {
      requestId: 'question-drop-shadow',
      sourceAgentFolder: 'slack_main',
      questions: [
        {
          header: 'Continue',
          question: 'Continue?',
          multiSelect: false,
          options: [{ label: 'Yes', description: 'Continue' }],
        },
      ],
    };
    const approval = requestSlackPermissionApproval(
      channel,
      'sl:C123',
      permissionRequest,
    );
    await flushSlackPromptRegistration();
    const answer = requestSlackUserAnswer(
      channel,
      'sl:C1234567890',
      questionRequest,
    );
    await flushSlackPromptRegistration();
    expect((channel as any).pendingPermissionPrompts.size).toBe(1);
    expect((channel as any).pendingUserQuestions.size).toBe(1);
    let approvalResolved = 0;
    let answerResolved = 0;
    void approval.then(() => {
      approvalResolved += 1;
    });
    void answer.then(() => {
      answerResolved += 1;
    });

    channel.dropPendingInteraction('permission', permissionRequest);
    channel.dropPendingInteraction('question', questionRequest);
    await Promise.resolve();

    expect((channel as any).pendingPermissionPrompts.size).toBe(0);
    expect((channel as any).pendingUserQuestions.size).toBe(0);
    expect(approvalResolved).toBe(0);
    expect(answerResolved).toBe(0);
    await channel.disconnect();
  });

  it('claims an individual Slack permission once and resolves after terminalization', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_FIRST', 'U_SECOND']) as any,
    );
    await channel.connect();
    const request = {
      requestId: 'perm-individual-race',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
    };
    const raceRepository = configureSlackPermissionRequest(request);
    const approvalPromise = channel
      .requestPermissionApproval('sl:C123', request)
      .then(requirePermissionDecision);
    const resolved = vi.fn();
    void approvalPromise.then(resolved);
    await vi.waitFor(() =>
      expect(raceRepository.bindPendingPermissionPrompt).toHaveBeenCalledTimes(
        2,
      ),
    );

    let finishTerminalization!: () => void;
    const terminalization = new Promise<void>((resolve) => {
      finishTerminalization = resolve;
    });
    const firstRespond = vi.fn(async () => terminalization);
    const firstClick = appRef.current.actionHandlers.get(
      'gantry_perm_decision_allow_once',
    )?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond: firstRespond,
      body: {
        response_url: 'https://hooks.slack.test/actions/first',
        user: { id: 'U_FIRST', name: 'First Approver' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });
    await vi.waitFor(() =>
      expect(firstRespond).toHaveBeenCalledWith(
        expect.objectContaining({ replace_original: true }),
      ),
    );

    const secondRespond = vi.fn().mockResolvedValue({});
    await appRef.current.actionHandlers.get('gantry_perm_decision_cancel')?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond: secondRespond,
      body: {
        response_url: 'https://hooks.slack.test/actions/second',
        user: { id: 'U_SECOND', name: 'Second Approver' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_cancel'),
        ),
      },
    });

    expect(secondRespond).toHaveBeenCalledWith(
      expect.objectContaining({
        replace_original: true,
        text: 'This request was already answered.',
      }),
    );
    expect(resolved).not.toHaveBeenCalled();
    finishTerminalization();
    await firstClick;
    await expect(approvalPromise).resolves.toMatchObject({
      approved: true,
      mode: 'allow_once',
      decidedBy: 'U_FIRST',
    });
    expect(raceRepository.claimPendingPermissionCallback).toHaveBeenCalledTimes(
      2,
    );
  });

  it('settles a runner-cancelled Slack prompt and rejects a later persistent approval', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const request = {
      requestId: 'perm-runner-cancelled',
      appId: 'default',
      sourceAgentFolder: 'slack_main',
      targetJid: 'sl:C123',
      toolName: 'Bash',
      decisionOptions: ['allow_persistent_rule', 'cancel'] as const,
    };
    const repository = configureSlackPermissionRequest(request);
    const approvalPromise = channel
      .requestPermissionApproval('sl:C123', request)
      .then(requirePermissionDecision);
    await vi.waitFor(() =>
      expect(repository.bindPendingPermissionPrompt).toHaveBeenCalledTimes(2),
    );
    const persistentAction = latestSlackPermissionActionValue(
      'gantry_perm_decision_allow_persistent_rule',
    );

    await expect(
      channel.cancelPendingPermission({
        requestId: request.requestId,
        appId: request.appId,
        sourceAgentFolder: request.sourceAgentFolder,
        reason: 'Permission request cancelled.',
      }),
    ).resolves.toBe('settled');
    await expect(approvalPromise).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
      decidedBy: 'runtime',
      reason: 'Permission request cancelled.',
    });

    const respond = vi.fn().mockResolvedValue({});
    await appRef.current.actionHandlers.get(
      'gantry_perm_decision_allow_persistent_rule',
    )?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond,
      body: {
        channel: { id: 'C123' },
        response_url: 'https://hooks.slack.test/actions/late-persistent',
        user: { id: 'U_APPROVER', name: 'Approver' },
      },
      action: { value: JSON.stringify(persistentAction) },
    });

    expect(respond).toHaveBeenCalledWith(
      expect.objectContaining({
        replace_original: true,
        text: expect.stringMatching(/^Canceled:/),
      }),
    );
    expect(repository.claimPendingPermissionCallback).toHaveBeenCalledOnce();
    expect(repository.claimPendingPermissionCallback).toHaveBeenCalledWith({
      claim: expect.objectContaining({
        intent: expect.objectContaining({ mode: 'cancel' }),
      }),
    });
  });

  it('preserves the winner when an explicit expiry fires after another callback claimed', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_AUTONOMOUS_PERMISSION_TIMEOUT_MS', '300000');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_FIRST']) as any,
    );
    await channel.connect();
    const request = {
      requestId: 'perm-timeout-claim-race',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
      permissionLane: 'autonomous' as const,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    };
    const raceRepository = configureSlackPermissionRequest(request);
    const approvalPromise = channel
      .requestPermissionApproval('sl:C123', request)
      .then(requirePermissionDecision);
    const resolved = vi.fn();
    void approvalPromise.then(resolved);
    await vi.waitFor(() =>
      expect(raceRepository.bindPendingPermissionPrompt).toHaveBeenCalledTimes(
        2,
      ),
    );

    let finishTerminalization!: () => void;
    const terminalization = new Promise<void>((resolve) => {
      finishTerminalization = resolve;
    });
    const respond = vi.fn(async () => terminalization);
    const winner = appRef.current.actionHandlers.get(
      'gantry_perm_decision_allow_once',
    )?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond,
      body: {
        response_url: 'https://hooks.slack.test/actions/winner',
        user: { id: 'U_FIRST', name: 'First Approver' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });
    await vi.waitFor(() =>
      expect(respond).toHaveBeenCalledWith(
        expect.objectContaining({ replace_original: true }),
      ),
    );

    await vi.advanceTimersByTimeAsync(300_000);

    expect(resolved).not.toHaveBeenCalled();
    expect((channel as any).pendingPermissionPrompts.size).toBe(1);
    finishTerminalization();
    await winner;
    await expect(approvalPromise).resolves.toMatchObject({
      approved: true,
      mode: 'allow_once',
      decidedBy: 'U_FIRST',
    });
    expect(raceRepository.claimPendingPermissionCallback).toHaveBeenCalledTimes(
      2,
    );
    vi.useRealTimers();
  });

  it('allows an authorized approver whose display name is System', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_SYSTEM']) as any,
    );
    await channel.connect();
    const request = {
      requestId: 'perm-reserved-display-name',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
    };
    const repository = configureSlackPermissionRequest(request);
    const approvalPromise = channel
      .requestPermissionApproval('sl:C123', request)
      .then(requirePermissionDecision);
    await vi.waitFor(() =>
      expect(repository.bindPendingPermissionPrompt).toHaveBeenCalledTimes(2),
    );

    await appRef.current.actionHandlers.get(
      'gantry_perm_decision_allow_once',
    )?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond: vi.fn().mockResolvedValue({}),
      body: {
        response_url: 'https://hooks.slack.test/actions/system-display',
        user: { id: 'U_SYSTEM', name: 'System' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    await expect(approvalPromise).resolves.toMatchObject({
      approved: true,
      decidedBy: 'U_SYSTEM',
    });
    expect(repository.claimPendingPermissionCallback).toHaveBeenCalledWith({
      claim: expect.objectContaining({
        intent: expect.objectContaining({ approverRef: 'U_SYSTEM' }),
      }),
    });
  });

  it('edits the original Slack card without a response URL and keeps command details private', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const approvalPromise = requestSlackPermissionApproval(channel, 'sl:C123', {
      requestId: 'perm-no-response-url',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
      toolInput: { command: 'cat /private/customer.txt' },
    });
    await flushSlackPromptRegistration();
    const respond = vi.fn().mockResolvedValue({});
    const actionValue = latestSlackPermissionActionValue(
      'gantry_perm_decision_cancel',
    );

    await appRef.current.actionHandlers.get('gantry_perm_decision_cancel')?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond,
      body: {
        channel: { id: 'C123' },
        user: { id: 'U_APPROVER', name: 'Approver' },
      },
      action: {
        value: JSON.stringify(actionValue),
      },
    });

    expect(respond).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.delete).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.update).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C123',
        text: 'Canceled: this request. Nothing changed.',
      }),
    );
    expect(
      JSON.stringify(appRef.current.client.chat.update.mock.calls),
    ).not.toContain('/private/customer.txt');
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledOnce();
    await expect(approvalPromise).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
    });
  });

  it('keeps identical Slack request ids scoped to the authorized agent', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const firstRequest = {
      requestId: 'shared-request-id',
      sourceAgentFolder: 'agent_one',
      targetJid: 'sl:C123',
      toolName: 'Bash',
    };
    const firstRepository = configureSlackPermissionRequest(firstRequest);
    const firstApproval = channel
      .requestPermissionApproval('sl:C123', firstRequest)
      .then(requirePermissionDecision);
    await flushSlackPromptRegistration();
    const firstValue = latestSlackPermissionActionValue(
      'gantry_perm_decision_allow_once',
    );

    const secondRequest = {
      ...firstRequest,
      sourceAgentFolder: 'agent_two',
    };
    const secondRepository = configureSlackPermissionRequest(secondRequest);
    const secondApproval = channel
      .requestPermissionApproval('sl:C123', secondRequest)
      .then(requirePermissionDecision);
    await flushSlackPromptRegistration();
    const secondValue = latestSlackPermissionActionValue(
      'gantry_perm_decision_cancel',
    );
    configurePendingInteractionDurability({
      repository: {
        findPendingPermissionPrompt: vi.fn(async (input) => {
          const first =
            await firstRepository.findPendingPermissionPrompt(input);
          return (
            first ?? (await secondRepository.findPendingPermissionPrompt(input))
          );
        }),
        findPendingInteractionByIdempotencyKey: vi.fn(async (input) => {
          const first =
            await firstRepository.findPendingInteractionByIdempotencyKey(input);
          return (
            first ??
            (await secondRepository.findPendingInteractionByIdempotencyKey(
              input,
            ))
          );
        }),
        claimPendingPermissionCallback: vi.fn(async (input) => {
          const first =
            await firstRepository.claimPendingPermissionCallback(input);
          return (
            first ??
            (await secondRepository.claimPendingPermissionCallback(input))
          );
        }),
        releasePendingPermissionCallback: vi.fn(async (input) => {
          const first =
            await firstRepository.releasePendingPermissionCallback(input);
          return (
            first ||
            (await secondRepository.releasePendingPermissionCallback(input))
          );
        }),
        settlePendingPermissionCallback: vi.fn(async (input) => {
          const first =
            await firstRepository.settlePendingPermissionCallback(input);
          return (
            first ||
            (await secondRepository.settlePendingPermissionCallback(input))
          );
        }),
        resolvePendingInteraction: vi.fn(async (input) => {
          const first = await firstRepository.resolvePendingInteraction(input);
          return (
            first || (await secondRepository.resolvePendingInteraction(input))
          );
        }),
        findPendingPermissionPromptByMember: vi.fn(async (input) => {
          const first =
            await firstRepository.findPendingPermissionPromptByMember(input);
          return (
            first ??
            (await secondRepository.findPendingPermissionPromptByMember(input))
          );
        }),
      } as never,
    });

    await appRef.current.actionHandlers.get(
      'gantry_perm_decision_allow_once',
    )?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond: vi.fn().mockResolvedValue({}),
      body: {
        channel: { id: 'C123' },
        response_url: 'https://hooks.slack.test/actions/agent-one',
        user: { id: 'U_APPROVER', name: 'Approver' },
      },
      action: { value: JSON.stringify(firstValue) },
    });
    await expect(firstApproval).resolves.toMatchObject({ approved: true });
    let secondSettled = false;
    void secondApproval.then(() => {
      secondSettled = true;
    });
    await Promise.resolve();
    expect(secondSettled).toBe(false);

    await appRef.current.actionHandlers.get('gantry_perm_decision_cancel')?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond: vi.fn().mockResolvedValue({}),
      body: {
        channel: { id: 'C123' },
        response_url: 'https://hooks.slack.test/actions/agent-two',
        user: { id: 'U_APPROVER', name: 'Approver' },
      },
      action: { value: JSON.stringify(secondValue) },
    });
    await expect(secondApproval).resolves.toMatchObject({ approved: false });
  });

  it('posts one neutral Slack card and opens permission details on demand', async () => {
    defaultSlackPermissionApproverIds.add('U_APPROVER');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const approvalPromise = requestSlackPermissionApproval(channel, 'sl:C123', {
      requestId: 'perm-channel-prompt',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
      toolInput: { command: 'git status --short' },
    });
    await flushSlackPromptRegistration();

    expect(appRef.current.client.chat.postEphemeral).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C123',
        text: 'Approval required from a configured approver. Only configured approvers can decide this action.',
        blocks: expect.arrayContaining([
          expect.objectContaining({ type: 'actions' }),
        ]),
      }),
    );
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
    const visibleCard =
      appRef.current.client.chat.postMessage.mock.calls[0]?.[0];
    expect(JSON.stringify(visibleCard?.blocks)).not.toContain(
      'git status --short',
    );
    const fullViewAction = visibleCard?.blocks
      .flatMap((block: any) => block.elements ?? [])
      .find((element: any) => element.action_id === 'gantry_perm_full_view');
    expect(fullViewAction).toBeDefined();
    await appRef.current.actionHandlers.get('gantry_perm_full_view')?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C123' },
        trigger_id: 'trigger-private-prompt',
        user: { id: 'U_APPROVER' },
      },
      action: { value: fullViewAction.value },
    });
    expect(appRef.current.client.views.open).toHaveBeenCalledWith(
      expect.objectContaining({
        view: expect.objectContaining({
          blocks: expect.arrayContaining([
            expect.objectContaining({
              text: expect.objectContaining({
                text: expect.stringContaining('git status --short'),
              }),
            }),
          ]),
        }),
      }),
    );
    const actionHandler = appRef.current.actionHandlers.get(
      'gantry_perm_decision_allow_once',
    );
    const respond = vi.fn().mockResolvedValue({});
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond,
      body: {
        channel: { id: 'C123' },
        response_url: 'https://hooks.slack.test/actions/private-prompt',
        user: { id: 'U_APPROVER', name: 'Approver' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });
    await expect(approvalPromise).resolves.toEqual(
      expect.objectContaining({ approved: true }),
    );
  });

  it('returns a preflight failure when no approver can receive a Slack prompt', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook([]) as any,
    );
    await channel.connect();

    const approvalPromise = channel.requestPermissionApproval('sl:C123', {
      requestId: 'perm-no-approver',
      sourceAgentFolder: 'slack_main',
      toolName: 'request_skill_install',
      title: 'Install skill for this agent',
    });
    await flushSlackPromptRegistration();

    await expect(approvalPromise).resolves.toMatchObject({
      kind: 'delivery_failure',
      code: 'surface_unsupported',
      retryable: true,
      delivered: 'no',
    });
    expect(appRef.current.client.chat.postEphemeral).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
  });

  it('escapes permission metadata before rendering Slack mrkdwn blocks', () => {
    const blocks = buildPermissionPromptContentBlocks({
      title: 'Allow command?',
      bodyLines: [],
      contextLines: ['agent <@U123> & ops · scheduled job: <deploy>'],
    });
    const contextBlock = blocks.find((block: any) => block.type === 'context');
    expect((contextBlock as any).elements[0].text).toBe(
      'agent &lt;@U123&gt; &amp; ops · scheduled job: &lt;deploy&gt;',
    );

    expect(buildPermissionReceiptBlocks('Allowed by <@U123> & ops')).toEqual([
      {
        type: 'context',
        elements: [
          { type: 'mrkdwn', text: 'Allowed by &lt;@U123&gt; &amp; ops' },
        ],
      },
    ]);
  });

  it('denies same-channel Slack permission decisions when no approver IDs are configured', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const approvalPromise = requestSlackPermissionApproval(
      channel,
      'sl:C1234567890',
      {
        requestId: 'perm-no-approver',
        sourceAgentFolder: 'slack_main',
        decisionPolicy: 'same_channel',
        toolName: 'Bash',
      },
    );
    await flushSlackPromptRegistration();

    const actionHandler = appRef.current.actionHandlers.get(
      'gantry_perm_decision',
    );
    const respond = vi.fn().mockResolvedValue({});
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond,
      body: {
        channel: { id: 'C1234567890' },
        response_url: 'https://hooks.slack.test/actions/channel-allowlist',
        user: { id: 'U_ANY', name: 'Any User' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    expect(appRef.current.client.chat.postEphemeral).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C1234567890',
        user: 'U_ANY',
        text: 'You are not allowed to decide this permission request.',
      }),
    );

    await channel.disconnect();
    await expect(approvalPromise).resolves.toEqual(
      expect.objectContaining({ approved: false }),
    );
  });

  it('scopes Slack permission details to this account approvers', async () => {
    const isControlApproverAllowed = vi.fn(
      async (input: { providerAccountId?: string; userId: string }) =>
        input.providerAccountId === 'slack_default' &&
        input.userId === 'U_THIS_ACCOUNT',
    );
    const base = createOpts({ default: [], agents: {} });
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...base,
      isControlApproverAllowed,
      runtimeSettings: vi.fn(() => {
        const settings = base.runtimeSettings();
        return {
          ...settings,
          providerAccounts: {
            ...settings.providerAccounts,
            slack_other: {
              ...settings.providerAccounts.slack_default,
              label: 'Slack Other',
            },
          },
          conversations: {
            other_account_conversation: {
              ...settings.conversations.slack_test_conversation,
              providerAccount: 'slack_other',
              controlApprovers: ['U_OTHER_ACCOUNT'],
            },
            this_account_conversation: {
              ...settings.conversations.slack_test_conversation,
              providerAccount: 'slack_default',
              controlApprovers: ['U_THIS_ACCOUNT'],
            },
          },
        };
      }),
    } as any);
    await channel.connect();

    const approvalPromise = requestSlackPermissionApproval(channel, 'sl:C123', {
      requestId: 'perm-provider-account-scope',
      sourceAgentFolder: 'slack_main',
      toolName: 'Bash',
      toolInput: { command: 'git status --short' },
    });
    await flushSlackPromptRegistration();

    expect(appRef.current.client.chat.postEphemeral).not.toHaveBeenCalled();
    const visibleCard =
      appRef.current.client.chat.postMessage.mock.calls[0]?.[0];
    expect(JSON.stringify(visibleCard?.blocks)).not.toContain(
      'git status --short',
    );
    const fullViewAction = visibleCard?.blocks
      .flatMap((block: any) => block.elements ?? [])
      .find((element: any) => element.action_id === 'gantry_perm_full_view');
    expect(fullViewAction).toBeDefined();
    const openFullView = appRef.current.actionHandlers.get(
      'gantry_perm_full_view',
    );
    await openFullView?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C123' },
        trigger_id: 'trigger-wrong-account',
        user: { id: 'U_OTHER_ACCOUNT' },
      },
      action: { value: fullViewAction.value },
    });
    expect(appRef.current.client.views.open).not.toHaveBeenCalled();
    await openFullView?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C123' },
        trigger_id: 'trigger-right-account',
        user: { id: 'U_THIS_ACCOUNT' },
      },
      action: { value: fullViewAction.value },
    });
    for (const userId of ['U_OTHER_ACCOUNT', 'U_THIS_ACCOUNT']) {
      expect(isControlApproverAllowed).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'slack',
          providerAccountId: 'slack_default',
          conversationJid: 'sl:C123',
          sourceAgentFolder: 'slack_main',
          userId,
        }),
      );
    }
    expect(appRef.current.client.views.open).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger_id: 'trigger-right-account',
        view: expect.objectContaining({
          blocks: expect.arrayContaining([
            expect.objectContaining({
              text: expect.objectContaining({
                text: expect.stringContaining('git status --short'),
              }),
            }),
          ]),
        }),
      }),
    );

    await channel.disconnect();
    await expect(approvalPromise).resolves.toEqual(
      expect.objectContaining({ approved: false }),
    );
  });

  it('sends unauthorized Slack permission feedback to the callback channel', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const approvalPromise = requestSlackPermissionApproval(
      channel,
      'sl:C1234567890',
      {
        requestId: 'perm-origin-feedback',
        sourceAgentFolder: 'slack_main',
        toolName: 'Bash',
      },
    );
    await flushSlackPromptRegistration();

    const actionHandler = appRef.current.actionHandlers.get(
      'gantry_perm_decision',
    );
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C9999999999' },
        user: { id: 'U_ANY', name: 'Any User' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    expect(appRef.current.client.chat.postEphemeral).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C9999999999',
        user: 'U_ANY',
        text: 'You are not allowed to decide this permission request.',
      }),
    );

    await channel.disconnect();
    await expect(approvalPromise).resolves.toEqual(
      expect.objectContaining({ approved: false }),
    );
  });

  it('authorizes Slack permission decisions through conversation approver hook', async () => {
    const isControlApproverAllowed = vi.fn(async () => true);
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOpts({ default: ['U_CHANNEL_ADMIN'], agents: {} }),
      isControlApproverAllowed,
    } as any);
    await channel.connect();

    const approvalPromise = requestSlackPermissionApproval(
      channel,
      'sl:C1234567890',
      {
        requestId: 'perm-channel-allowlist',
        sourceAgentFolder: 'slack_main',
        providerAccountId: 'slack_beta',
        decisionPolicy: 'same_channel',
        toolName: 'Bash',
      },
    );
    await flushSlackPromptRegistration();
    const actionsBlock =
      appRef.current.client.chat.postMessage.mock.calls[0]?.[0].blocks.find(
        (block: any) => block.type === 'actions',
      );
    expect(actionsBlock.elements[0].value).toContain(
      '"providerAccountId":"slack_beta"',
    );

    const actionHandler = appRef.current.actionHandlers.get(
      'gantry_perm_decision',
    );
    const respond = vi.fn().mockResolvedValue({});
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond,
      body: {
        channel: { id: 'C1234567890' },
        response_url: 'https://hooks.slack.test/actions/channel-allowlist',
        user: { id: 'U_CHANNEL_ADMIN', name: 'ChannelAdmin' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    await expect(approvalPromise).resolves.toEqual(
      expect.objectContaining({
        approved: true,
        decidedBy: 'U_CHANNEL_ADMIN',
      }),
    );
    expect(isControlApproverAllowed).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'slack',
        providerAccountId: 'slack_beta',
        conversationJid: 'sl:C1234567890',
        userId: 'U_CHANNEL_ADMIN',
      }),
    );
  });

  it('authorizes Slack same-channel decisions from block action container channel', async () => {
    const isControlApproverAllowed = vi.fn(async () => true);
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOpts({ default: ['U_CHANNEL_ADMIN'], agents: {} }),
      isControlApproverAllowed,
    } as any);
    await channel.connect();

    const approvalPromise = requestSlackPermissionApproval(
      channel,
      'sl:C1234567890',
      {
        requestId: 'perm-container-channel',
        sourceAgentFolder: 'slack_main',
        decisionPolicy: 'same_channel',
        toolName: 'Bash',
      },
    );
    await flushSlackPromptRegistration();

    const actionHandler = appRef.current.actionHandlers.get(
      'gantry_perm_decision',
    );
    const respond = vi.fn().mockResolvedValue({});
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond,
      body: {
        container: { channel_id: 'C1234567890' },
        response_url: 'https://hooks.slack.test/actions/container-channel',
        user: { id: 'U_CHANNEL_ADMIN', name: 'ChannelAdmin' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    await expect(approvalPromise).resolves.toEqual(
      expect.objectContaining({
        approved: true,
        decidedBy: 'U_CHANNEL_ADMIN',
      }),
    );
    expect(isControlApproverAllowed).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'slack',
        conversationJid: 'sl:C1234567890',
        userId: 'U_CHANNEL_ADMIN',
      }),
    );
    expect(appRef.current.client.chat.postEphemeral).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith(
      expect.objectContaining({ replace_original: true }),
    );
  });

  it('fails closed when Slack same-channel callbacks omit channel context', async () => {
    const isControlApproverAllowed = vi.fn(async () => true);
    const channel = new SlackChannel('xoxb-token', 'xapp-token', {
      ...createOpts({ default: ['U_CHANNEL_ADMIN'], agents: {} }),
      isControlApproverAllowed,
    } as any);
    await channel.connect();

    const approvalPromise = requestSlackPermissionApproval(
      channel,
      'sl:C1234567890',
      {
        requestId: 'perm-missing-channel',
        sourceAgentFolder: 'slack_main',
        decisionPolicy: 'same_channel',
        toolName: 'Bash',
      },
    );
    await flushSlackPromptRegistration();

    const actionHandler = appRef.current.actionHandlers.get(
      'gantry_perm_decision',
    );
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        user: { id: 'U_CHANNEL_ADMIN', name: 'ChannelAdmin' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    expect(appRef.current.client.chat.postEphemeral).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C1234567890',
        user: 'U_CHANNEL_ADMIN',
        text: 'This approval request belongs to a different chat.',
      }),
    );
    expect(isControlApproverAllowed).not.toHaveBeenCalled();

    await channel.disconnect();
    await expect(approvalPromise).resolves.toEqual(
      expect.objectContaining({ approved: false }),
    );
  });

  it('does not let an agent-scoped Slack approver decide another agent request', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts({
        default: ['U_OTHER'],
        agents: {
          agent_one: ['U_APPROVER'],
          agent_two: ['U_OTHER'],
        },
      }) as any,
    );
    await channel.connect();

    const approvalPromise = requestSlackPermissionApproval(
      channel,
      'sl:C1234567890',
      {
        requestId: 'perm-agent-scope',
        sourceAgentFolder: 'agent_two',
        toolName: 'Bash',
      },
    );
    await flushSlackPromptRegistration();

    const actionHandler = appRef.current.actionHandlers.get(
      'gantry_perm_decision',
    );
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: { user: { id: 'U_APPROVER', name: 'Wrong Agent Approver' } },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    expect(appRef.current.client.chat.postEphemeral).toHaveBeenCalledWith(
      expect.objectContaining({
        user: 'U_APPROVER',
        text: 'You are not allowed to decide this permission request.',
      }),
    );

    await channel.disconnect();
    await expect(approvalPromise).resolves.toEqual(
      expect.objectContaining({ approved: false }),
    );
  });

  it('uses live Slack approver settings for permission decisions', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts({
        default: ['U_REVOKED'],
        agents: {},
      }) as any,
    );
    await channel.connect();

    const approvalPromise = requestSlackPermissionApproval(
      channel,
      'sl:C1234567890',
      {
        requestId: 'perm-revoked',
        sourceAgentFolder: 'slack_main',
        toolName: 'Bash',
      },
    );
    await flushSlackPromptRegistration();
    currentControlAllowlist.current = { default: [], agents: {} };

    const actionHandler = appRef.current.actionHandlers.get(
      'gantry_perm_decision',
    );
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: { user: { id: 'U_REVOKED', name: 'Revoked Approver' } },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    expect(appRef.current.client.chat.postEphemeral).toHaveBeenCalledWith(
      expect.objectContaining({
        user: 'U_REVOKED',
        text: 'You are not allowed to decide this permission request.',
      }),
    );

    await channel.disconnect();
    await expect(approvalPromise).resolves.toEqual(
      expect.objectContaining({ approved: false }),
    );
  });

  it('resolves Slack single-select user question from action callback', async () => {
    defaultSlackPermissionApproverIds.add('U123');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    const answerPromise = requestSlackUserAnswer(channel, 'sl:C1234567890', {
      requestId: 'userq-1',
      sourceAgentFolder: 'slack_main',
      threadId: '1711111111.000200',
      questions: [
        {
          header: 'Pick one',
          question: 'Preferred option?',
          options: [
            { label: 'Alpha', description: 'First option' },
            { label: 'Beta', description: 'Second option' },
          ],
          multiSelect: false,
        },
      ],
    });
    await flushSlackPromptRegistration();

    const postCall = vi
      .mocked(appRef.current.client.chat.postMessage)
      .mock.calls.at(-1)?.[0];
    expect(postCall?.thread_ts).toBe('1711111111.000200');
    expect(postCall?.text).toContain('*Pick one*');
    expect(postCall?.text).toContain('Preferred option?');
    expect(postCall?.text).not.toContain('Source: slack_main');
    expect(postCall?.text).not.toContain('Thread: 1711111111.000200');
    const actionBlock = (postCall?.blocks as any[])?.find(
      (block) => block.type === 'actions',
    );
    const actionIds = actionBlock?.elements?.map(
      (element: any) => element.action_id,
    );
    expect(new Set(actionIds).size).toBe(actionIds?.length);
    expect(actionIds).toEqual([
      'gantry_userq_select_0',
      'gantry_userq_select_1',
      'gantry_userq_other',
    ]);

    const actionHandler = slackActionHandler('gantry_userq_select_1');
    expect(actionHandler).toBeTypeOf('function');
    const ack = vi.fn().mockResolvedValue(undefined);
    await actionHandler?.({
      ack,
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U123', name: 'Alice' },
      },
      action: {
        value: JSON.stringify(
          latestSlackUserQuestionActionValue('gantry_userq_select', 1),
        ),
      },
    });

    const answer = await answerPromise;
    expect(ack).toHaveBeenCalledTimes(1);
    expect(answer.answers).toEqual({ 'Preferred option?': 'Beta' });
    expect(answer.answeredBy).toBe('Alice');
  });

  it('settles a runner-cancelled Slack question and rejects a late answer', async () => {
    defaultSlackPermissionApproverIds.add('U123');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();
    const request = {
      requestId: 'userq-runner-cancelled',
      sourceAgentFolder: 'slack_main',
      targetJid: 'sl:C1234567890',
      questions: [
        {
          header: 'Continue',
          question: 'Continue?',
          options: [
            { label: 'Yes', description: 'Proceed' },
            { label: 'No', description: 'Wait' },
          ],
          multiSelect: false,
        },
      ],
    };
    const answerPromise = requestSlackUserAnswer(
      channel,
      'sl:C1234567890',
      request,
    );
    await flushSlackPromptRegistration();
    const lateAction = latestSlackUserQuestionActionValue(
      'gantry_userq_select',
      0,
    );

    await expect(
      channel.cancelPendingQuestion({
        requestId: request.requestId,
        sourceAgentFolder: request.sourceAgentFolder,
        reason: 'Question cancelled. Nothing changed.',
      }),
    ).resolves.toBe('settled');
    await expect(answerPromise).resolves.toEqual({
      requestId: request.requestId,
      answers: {},
    });
    expect(
      answerPromise.repository.resolvePendingInteraction,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'cancelled',
        resolution: {
          answers: {},
          reason: 'Question cancelled. Nothing changed.',
        },
      }),
    );
    expect(appRef.current.client.chat.update).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('Question cancelled'),
      }),
    );

    const actionHandler = slackActionHandler('gantry_userq_select_0');
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U123', name: 'Alice' },
      },
      action: { value: JSON.stringify(lateAction) },
    });
    expect(
      answerPromise.repository.resolvePendingInteraction,
    ).toHaveBeenCalledTimes(1);
  });

  it('resolves Slack user question from the Other free-text modal', async () => {
    defaultSlackPermissionApproverIds.add('U123');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    const answerPromise = requestSlackUserAnswer(channel, 'sl:C1234567890', {
      requestId: 'userq-other-1',
      sourceAgentFolder: 'slack_main',
      questions: [
        {
          header: 'Pick one',
          question: 'Preferred option?',
          options: [
            { label: 'Alpha', description: 'First option' },
            { label: 'Beta', description: 'Second option' },
          ],
          multiSelect: false,
        },
      ],
    });
    await flushSlackPromptRegistration();

    const otherHandler =
      appRef.current.actionHandlers.get('gantry_userq_other');
    expect(otherHandler).toBeTypeOf('function');
    const ack = vi.fn().mockResolvedValue(undefined);
    await otherHandler?.({
      ack,
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U123', name: 'Alice' },
        trigger_id: 'trigger-123',
      },
      action: {
        value: JSON.stringify(
          latestSlackUserQuestionActionValue('gantry_userq_other'),
        ),
      },
    });
    expect(appRef.current.client.views.open).toHaveBeenCalledTimes(1);
    const openCall = vi
      .mocked(appRef.current.client.views.open)
      .mock.calls.at(-1)?.[0] as any;
    expect(openCall?.trigger_id).toBe('trigger-123');
    expect(openCall?.view?.callback_id).toBe('gantry_userq_other_modal');

    const viewHandler = appRef.current.viewHandlers.get(
      'gantry_userq_other_modal',
    );
    expect(viewHandler).toBeTypeOf('function');
    const viewAck = vi.fn().mockResolvedValue(undefined);
    await viewHandler?.({
      ack: viewAck,
      body: { user: { id: 'U123', name: 'Alice' } },
      view: {
        private_metadata: openCall?.view?.private_metadata,
        state: {
          values: {
            gantry_userq_other_block: {
              gantry_userq_other_input: { value: 'My custom answer' },
            },
          },
        },
      },
    });

    const answer = await answerPromise;
    expect(ack).toHaveBeenCalledTimes(1);
    expect(viewAck).toHaveBeenCalledTimes(1);
    expect(answer.answers).toEqual({ 'Preferred option?': 'My custom answer' });
    expect(answer.answeredBy).toBe('Alice');
  });

  it('blocks unauthorized Slack user-question answers when approvers are configured', async () => {
    defaultSlackPermissionApproverIds.add('U_APPROVER');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const answerPromise = requestSlackUserAnswer(channel, 'sl:C1234567890', {
      requestId: 'userq-auth-1',
      sourceAgentFolder: 'slack_main',
      questions: [
        {
          header: 'Pick one',
          question: 'Preferred option?',
          options: [
            { label: 'Alpha', description: 'First option' },
            { label: 'Beta', description: 'Second option' },
          ],
          multiSelect: false,
        },
      ],
    });
    await flushSlackPromptRegistration();

    const actionHandler = slackActionHandler('gantry_userq_select_1');
    expect(actionHandler).toBeTypeOf('function');

    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U_OTHER', name: 'Not Allowed' },
      },
      action: {
        value: JSON.stringify(
          latestSlackUserQuestionActionValue('gantry_userq_select', 1),
        ),
      },
    });

    expect(appRef.current.client.chat.postEphemeral).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C1234567890',
        user: 'U_OTHER',
      }),
    );

    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U_APPROVER', name: 'Allowed' },
      },
      action: {
        value: JSON.stringify(
          latestSlackUserQuestionActionValue('gantry_userq_select', 0),
        ),
      },
    });

    const answer = await answerPromise;
    expect(answer.answers).toEqual({ 'Preferred option?': 'Alpha' });
    expect(answer.answeredBy).toBe('Allowed');
  });

  it('resolves Slack multi-select user question after Done action', async () => {
    defaultSlackPermissionApproverIds.add('U123');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U123']) as any,
    );
    await channel.connect();

    const answerPromise = requestSlackUserAnswer(channel, 'sl:C1234567890', {
      requestId: 'userq-2',
      sourceAgentFolder: 'slack_main',
      questions: [
        {
          header: 'Pick many',
          question: 'Select options',
          options: [
            { label: 'Alpha', description: 'First option' },
            { label: 'Beta', description: 'Second option' },
            { label: 'Gamma', description: 'Third option' },
          ],
          multiSelect: true,
        },
      ],
    });
    await flushSlackPromptRegistration();

    const selectHandler = slackActionHandler('gantry_userq_select_0');
    const doneHandler = appRef.current.actionHandlers.get('gantry_userq_done');
    expect(selectHandler).toBeTypeOf('function');
    expect(doneHandler).toBeTypeOf('function');

    await selectHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U123', name: 'Alice' },
      },
      action: {
        value: JSON.stringify(
          latestSlackUserQuestionActionValue('gantry_userq_select', 0),
        ),
      },
    });
    await selectHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U123', name: 'Alice' },
      },
      action: {
        value: JSON.stringify(
          latestSlackUserQuestionActionValue('gantry_userq_select', 2),
        ),
      },
    });
    await doneHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      body: {
        channel: { id: 'C1234567890' },
        user: { id: 'U123', name: 'Alice' },
      },
      action: {
        value: JSON.stringify(
          latestSlackUserQuestionActionValue('gantry_userq_done'),
        ),
      },
    });

    const answer = await answerPromise;
    expect(answer.answers).toEqual({ 'Select options': ['Alpha', 'Gamma'] });
    expect(answer.answeredBy).toBe('Alice');
  });

  it('propagates Slack post-send permission persistence failure and retains the waiter', async () => {
    defaultSlackPermissionApproverIds.add('U_APPROVER');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const request = {
      requestId: 'perm-post-send-persist-failure',
      sourceAgentFolder: 'slack_main',
      targetJid: 'sl:C123',
      toolName: 'Bash',
    };
    const repository = configureSlackPermissionRequest(request);
    const persist = repository.bindPendingPermissionPrompt;
    const original = persist.getMockImplementation()!;
    let calls = 0;
    persist.mockImplementation(async (input) => {
      calls += 1;
      if (calls === 2) throw new Error('write failed');
      return await original(input);
    });

    // Post-send persistence failure = delivered:'unknown', never retried
    // (0128 transmission boundary); the local waiter is cleaned up.
    await expect(
      channel.requestPermissionApproval('sl:C123', request),
    ).resolves.toMatchObject({
      kind: 'delivery_failure',
      code: 'provider_failed',
      retryable: false,
      delivered: 'unknown',
    });
    expect((channel as any).pendingPermissionPrompts.size).toBe(0);
  });

  it('returns empty Slack user-question answers when prompt times out', async () => {
    vi.useFakeTimers();
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const answerPromise = requestSlackUserAnswer(channel, 'sl:C1234567890', {
      requestId: 'userq-timeout',
      sourceAgentFolder: 'slack_main',
      questions: [
        {
          header: 'Timeout',
          question: 'Will timeout',
          options: [
            { label: 'Alpha', description: 'First option' },
            { label: 'Beta', description: 'Second option' },
          ],
          multiSelect: false,
        },
      ],
    });

    await vi.advanceTimersByTimeAsync(300000);
    const answer = await answerPromise;
    expect(answer.answers).toEqual({});
    expect(
      answerPromise.interaction.payload.questionRecoveryEnvelope,
    ).toMatchObject({
      completedQuestionIndexes: [0],
    });
    vi.useRealTimers();
  });

  it('does not schedule an interactive sentinel Slack question timer', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_INTERACTIVE_PERMISSION_TIMEOUT_MS', '0');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const answer = requestSlackUserAnswer(channel, 'sl:C1234567890', {
      requestId: 'userq-interactive-no-timeout',
      sourceAgentFolder: 'slack_main',
      permissionLane: 'interactive',
      questions: [
        {
          header: 'Continue',
          question: 'Continue?',
          options: [{ label: 'Yes', description: 'Proceed' }],
          multiSelect: false,
        },
      ],
    } as import('@core/domain/types.js').UserQuestionRequest & {
      permissionLane: 'interactive';
    });
    await flushSlackPromptRegistration();

    const questions = (channel as any).pendingUserQuestions as Map<string, any>;
    const pending = [...questions.values()][0];
    expect(pending.timer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(questions.size).toBe(1);

    questions.clear();
    pending.resolve({ selected: 'Yes', answeredBy: 'Alice' });
    await expect(answer).resolves.toMatchObject({
      answers: { 'Continue?': 'Yes' },
      answeredBy: 'Alice',
    });
    await channel.disconnect();
  });

  it('cleans up pending Slack user-question prompts on disconnect', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();

    const answerPromise = requestSlackUserAnswer(channel, 'sl:C1234567890', {
      requestId: 'userq-disconnect',
      sourceAgentFolder: 'slack_main',
      questions: [
        {
          header: 'Disconnect',
          question: 'Pending question',
          options: [
            { label: 'Alpha', description: 'First option' },
            { label: 'Beta', description: 'Second option' },
          ],
          multiSelect: false,
        },
      ],
    });

    await flushSlackPromptRegistration();
    await channel.disconnect();
    await expect(answerPromise).resolves.toEqual(
      expect.objectContaining({ answers: {} }),
    );
  });

  it.each([
    { threadId: '1710000000.111222' },
    { replyTo: { messageId: 'late', providerRef: '1710000000.111222' } },
  ])(
    'does not duplicate first chunk when native Slack streaming starts with %j',
    async (options) => {
      const channel = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await channel.connect();
      await askInThread('1710000000.111222');

      vi.mocked(appRef.current.client.apiCall).mockImplementation(
        async (method: string) => {
          if (method === 'chat.startStream') {
            return { ok: true, stream_ts: '1710000000.222333' };
          }
          if (method === 'chat.appendStream') {
            return { ok: true };
          }
          if (method === 'chat.stopStream') {
            return { ok: true };
          }
          return { ok: false };
        },
      );

      await channel.sendStreamingChunk('sl:C1234567890', 'hello', options);

      const apiCallCalls = vi.mocked(appRef.current.client.apiCall).mock.calls;
      const startCalls = apiCallCalls.filter(
        ([method]: [string]) => method === 'chat.startStream',
      );
      const appendCalls = apiCallCalls.filter(
        ([method]: [string]) => method === 'chat.appendStream',
      );
      expect(startCalls).toHaveLength(1);
      expect(startCalls[0][1].thread_ts).toBe('1710000000.111222');
      expect(appendCalls).toHaveLength(0);
    },
  );

  describe('native stream recipients', () => {
    async function startedStreamParams(
      before: (channel: SlackChannel) => Promise<void>,
    ) {
      const channel = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts() as any,
      );
      await channel.connect();
      vi.mocked(appRef.current.client.apiCall).mockImplementation(
        async (method: string) =>
          method === 'chat.startStream'
            ? { ok: true, stream_ts: '1710000000.222333' }
            : { ok: true },
      );
      await before(channel);
      await channel.sendStreamingChunk('sl:C1234567890', 'hello', {
        threadId: '1710000000.000100',
      });
      return vi
        .mocked(appRef.current.client.apiCall)
        .mock.calls.filter(
          ([method]: [string]) => method === 'chat.startStream',
        )
        .map(([, params]: [string, Record<string, string>]) => params);
    }

    it('starts the thread reply stream for the workspace and the person who asked', async () => {
      const starts = await startedStreamParams(async () => {
        await askInThread('1710000000.000100', 'U_FIRST');
        await askInThread('1710000000.000100', 'U_LATEST');
      });

      expect(starts).toHaveLength(1);
      expect(starts[0]).toMatchObject({
        channel: 'C1234567890',
        thread_ts: '1710000000.000100',
        recipient_team_id: 'T_TEAM',
        recipient_user_id: 'U_LATEST',
      });
    });

    it('posts a normal reply when nobody is known to have asked in the thread', async () => {
      const starts = await startedStreamParams(async () => {
        await askInThread('1710000000.999999', 'U_ELSEWHERE');
      });

      expect(starts).toHaveLength(0);
      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'C1234567890', text: 'hello' }),
      );
    });

    it('prefers the workspace Slack reports for the asker', async () => {
      const starts = await startedStreamParams(async () => {
        await askInThread('1710000000.000100', 'U_GUEST', 'C1234567890', {
          user_team: 'T_GUEST',
        });
      });

      expect(starts[0]).toMatchObject({
        recipient_team_id: 'T_GUEST',
        recipient_user_id: 'U_GUEST',
      });
    });

    it('does not note the sender of a message in a conversation the employee ignores', async () => {
      const starts = await startedStreamParams(async () => {
        await askInThread('1710000000.000100', 'U_STRANGER', 'C9999999999');
      });

      expect(starts).toHaveLength(0);
    });

    it('keeps the asker when a bot or the employee itself writes in the thread', async () => {
      const starts = await startedStreamParams(async () => {
        await askInThread('1710000000.000100', 'U_ASKER');
        const handler = appRef.current.eventHandlers.get('message')?.[0];
        for (const sender of [
          { user: 'U_BOT' },
          { user: 'U_OTHER_APP', bot_id: 'B1' },
        ]) {
          await handler!({
            event: {
              channel: 'C1234567890',
              ts: '1710000000.000900',
              thread_ts: '1710000000.000100',
              text: 'automated',
              ...sender,
            },
          });
        }
      });

      expect(starts).toHaveLength(1);
      expect(starts[0].recipient_user_id).toBe('U_ASKER');
    });
  });

  it('appends only the new Markdown when a streamed heading grows', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.000100');
    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string) =>
        method === 'chat.startStream'
          ? { ok: true, stream_ts: '1710000000.222333' }
          : { ok: true },
    );
    const threadId = '1710000000.000100';

    await channel.sendStreamingChunk('sl:C1234567890', '# Ti', { threadId });
    await channel.sendStreamingChunk(
      'sl:C1234567890',
      'tle with **bold** and [a link](https://example.com/x)',
      {
        threadId,
        done: true,
      },
    );

    const calls = vi.mocked(appRef.current.client.apiCall).mock.calls;
    const bodies = (method: string) =>
      calls
        .filter(([m]: [string]) => m === method)
        .map(
          ([, params]: [string, Record<string, string>]) =>
            params.markdown_text,
        );
    expect(bodies('chat.startStream')).toEqual(['# Ti']);
    expect(bodies('chat.appendStream')).toEqual([
      'tle with **bold** and [a link](https://example.com/x)',
    ]);
    expect(calls.map(([m]: [string]) => m).at(-1)).toBe('chat.stopStream');
  });

  it('falls back to a regular message rather than starting a root-channel native stream', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();

    await channel.sendStreamingChunk('sl:C1234567890', 'hello');

    expect(vi.mocked(appRef.current.client.apiCall)).not.toHaveBeenCalledWith(
      'chat.startStream',
      expect.anything(),
    );
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
      channel: 'C1234567890',
      text: 'hello',
    });
  });

  it('splits native Slack stream append payloads to <=12000 chars', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.000100');

    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string, payload: Record<string, unknown>) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: '1710000000.222333' };
        }
        if (method === 'chat.appendStream') {
          return { ok: true, payload };
        }
        if (method === 'chat.stopStream') {
          return { ok: true };
        }
        return { ok: false };
      },
    );

    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(2200);
    const threadId = '1710000000.000100';

    await channel.sendStreamingChunk('sl:C1234567890', 'seed', { threadId });
    await channel.sendStreamingChunk('sl:C1234567890', 'x'.repeat(13050), {
      threadId,
    });

    const appendCalls = vi
      .mocked(appRef.current.client.apiCall)
      .mock.calls.filter(
        ([method]: [string]) => method === 'chat.appendStream',
      );
    expect(appendCalls).toHaveLength(2);
    expect((appendCalls[0]?.[1] as any).markdown_text.length).toBe(12000);
    expect((appendCalls[1]?.[1] as any).markdown_text.length).toBe(1050);
  });

  it('clamps native Slack append retry_after waits to a bounded maximum', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.000100');
    vi.useFakeTimers();

    let appendCallCount = 0;
    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: '1710000000.222333' };
        }
        if (method === 'chat.appendStream') {
          appendCallCount += 1;
          if (appendCallCount === 1) {
            return { ok: false, error: 'ratelimited', retry_after: 999_999 };
          }
          return { ok: true };
        }
        if (method === 'chat.stopStream') {
          return { ok: true };
        }
        return { ok: false };
      },
    );

    try {
      const nowSpy = vi.spyOn(Date, 'now');
      nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(2200);
      const threadId = '1710000000.000100';

      await channel.sendStreamingChunk('sl:C1234567890', 'seed', {
        threadId,
      });
      const flushPromise = channel.sendStreamingChunk('sl:C1234567890', 'x', {
        done: true,
        threadId,
      });

      await Promise.resolve();
      const appendCallsBeforeWait = vi
        .mocked(appRef.current.client.apiCall)
        .mock.calls.filter(
          ([method]: [string]) => method === 'chat.appendStream',
        );
      expect(appendCallsBeforeWait).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(4999);
      const appendCallsBeforeClamp = vi
        .mocked(appRef.current.client.apiCall)
        .mock.calls.filter(
          ([method]: [string]) => method === 'chat.appendStream',
        );
      expect(appendCallsBeforeClamp).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      await expect(flushPromise).resolves.toEqual({
        externalMessageIds: ['1710000000.222333'],
      });

      const appendCalls = vi
        .mocked(appRef.current.client.apiCall)
        .mock.calls.filter(
          ([method]: [string]) => method === 'chat.appendStream',
        );
      expect(appendCalls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drains unsent suffix through fallback when done append fails mid-delta', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.000100');

    let appendCallCount = 0;
    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string, payload: Record<string, unknown>) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: '1710000000.222333' };
        }
        if (method === 'chat.appendStream') {
          appendCallCount += 1;
          if (appendCallCount === 1) return { ok: true, payload };
          return { ok: false, error: 'append_failed' };
        }
        if (method === 'chat.stopStream') {
          return { ok: true };
        }
        return { ok: false };
      },
    );

    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(2200);
    const threadId = '1710000000.000100';

    await channel.sendStreamingChunk('sl:C1234567890', 'seed', { threadId });

    const delivered = await channel.sendStreamingChunk(
      'sl:C1234567890',
      'x'.repeat(13050),
      {
        done: true,
        threadId,
      },
    );

    expect(delivered).toEqual({
      externalMessageIds: ['1710000000.222333', '1710000000.100200'],
    });
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C1234567890',
        text: 'x'.repeat(1050),
      }),
    );
    const appendCalls = vi
      .mocked(appRef.current.client.apiCall)
      .mock.calls.filter(
        ([method]: [string]) => method === 'chat.appendStream',
      );
    expect(appendCalls).toHaveLength(2);
    expect((appendCalls[0]?.[1] as any).markdown_text.length).toBe(12000);
    expect((appendCalls[1]?.[1] as any).markdown_text.length).toBe(1050);
    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'chat.stopStream',
      expect.objectContaining({
        channel: 'C1234567890',
        ts: '1710000000.222333',
      }),
    );
  });

  it('does not let a reset partial fallback seal the replacement Slack stream', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.111222');

    let startCount = 0;
    let oldAppendCount = 0;
    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string, payload: Record<string, unknown>) => {
        if (method === 'chat.startStream') {
          startCount += 1;
          return {
            ok: true,
            stream_ts:
              startCount === 1 ? 'old-stream-ts' : 'replacement-stream-ts',
          };
        }
        if (method === 'chat.appendStream') {
          if (payload.ts === 'old-stream-ts') {
            oldAppendCount += 1;
            return oldAppendCount === 1
              ? { ok: true }
              : { ok: false, error: 'append_failed' };
          }
          return { ok: true };
        }
        if (method === 'chat.stopStream') return { ok: true };
        return { ok: false };
      },
    );
    let resolveFallback: ((value: { ok: boolean; ts: string }) => void) | null =
      null;
    vi.mocked(appRef.current.client.chat.postMessage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFallback = resolve;
        }),
    );
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.111222';
    await channel.sendStreamingChunk(jid, 'seed', {
      threadId,
      generation: 3,
    });

    const oldFinal = channel.sendStreamingChunk(jid, 'x'.repeat(13050), {
      threadId,
      generation: 3,
      done: true,
    });
    await vi.waitFor(() =>
      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1),
    );
    channel.resetStreaming(jid, { threadId });
    await channel.sendStreamingChunk(jid, 'new', {
      threadId,
      generation: 3,
    });

    resolveFallback?.({ ok: true, ts: 'fallback-message-ts' });
    await oldFinal;
    await channel.sendStreamingChunk(jid, ' tail', {
      threadId,
      generation: 3,
      done: true,
    });

    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'chat.appendStream',
      expect.objectContaining({
        ts: 'replacement-stream-ts',
        markdown_text: ' tail',
      }),
    );
  });

  it('best-effort stops native stream on done when append degrades with no sent prefix', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.000100');

    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: '1710000000.222333' };
        }
        if (method === 'chat.appendStream') {
          return { ok: false, error: 'append_failed' };
        }
        if (method === 'chat.stopStream') {
          return { ok: true };
        }
        return { ok: false };
      },
    );

    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(2200);
    const threadId = '1710000000.000100';

    await channel.sendStreamingChunk('sl:C1234567890', 'seed', { threadId });

    const delta = 'snake_case *literal* ~literal~';
    const delivered = await channel.sendStreamingChunk(
      'sl:C1234567890',
      delta,
      {
        done: true,
        threadId,
      },
    );

    expect(delivered).toEqual({
      externalMessageIds: ['1710000000.222333', '1710000000.100200'],
    });
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C1234567890',
        text: 'snake_case _literal_ ~literal~',
      }),
    );
    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'chat.stopStream',
      expect.objectContaining({
        channel: 'C1234567890',
        ts: '1710000000.222333',
      }),
    );
  });

  it('adds retry-tail metadata when done append fallback cannot send remaining suffix', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.000100');

    let appendCallCount = 0;
    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string, payload: Record<string, unknown>) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: '1710000000.222333' };
        }
        if (method === 'chat.appendStream') {
          appendCallCount += 1;
          if (appendCallCount === 1) return { ok: true, payload };
          return { ok: false, error: 'append_failed' };
        }
        if (method === 'chat.stopStream') {
          return { ok: true };
        }
        return { ok: false };
      },
    );
    vi.mocked(appRef.current.client.chat.postMessage).mockRejectedValueOnce(
      new Error('fallback delivery unavailable'),
    );

    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(2200);
    const threadId = '1710000000.000100';

    await channel.sendStreamingChunk('sl:C1234567890', 'seed', { threadId });

    await expect(
      channel.sendStreamingChunk('sl:C1234567890', 'x'.repeat(13050), {
        done: true,
        threadId,
      }),
    ).rejects.toMatchObject({
      name: 'PartialSlackStreamingFallbackDeliveryError',
      partialMessageDelivery: true,
      externalMessageIds: ['1710000000.222333'],
      retryTail: {
        canonicalText: 'x'.repeat(1050),
        providerPayload: expect.objectContaining({
          provider: 'slack',
          channelId: 'C1234567890',
        }),
      },
    });
    expect(appRef.current.client.apiCall).toHaveBeenCalledWith(
      'chat.stopStream',
      expect.objectContaining({
        channel: 'C1234567890',
        ts: '1710000000.222333',
      }),
    );
  });

  it('resumes fallback streaming from unsent suffix after native append partial failure', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.000100');

    let appendCallCount = 0;
    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string, payload: Record<string, unknown>) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: '1710000000.222333' };
        }
        if (method === 'chat.appendStream') {
          appendCallCount += 1;
          if (appendCallCount === 1) return { ok: true, payload };
          return { ok: false, error: 'append_failed' };
        }
        if (method === 'chat.stopStream') {
          return { ok: true };
        }
        return { ok: false };
      },
    );

    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(2200)
      .mockReturnValueOnce(3400);
    const threadId = '1710000000.000100';

    await channel.sendStreamingChunk('sl:C1234567890', 'seed', { threadId });

    await expect(
      channel.sendStreamingChunk('sl:C1234567890', 'x'.repeat(13050), {
        threadId,
      }),
    ).rejects.toMatchObject({
      name: 'PartialSlackNativeStreamAppendDeliveryError',
      partialMessageDelivery: true,
      deliveredChunks: 1,
      totalChunks: 2,
      sentPrefix: 'x'.repeat(12000),
      externalMessageIds: ['1710000000.222333'],
    });

    await channel.sendStreamingChunk('sl:C1234567890', 'y', {
      done: true,
      threadId,
    });

    const appendCalls = vi
      .mocked(appRef.current.client.apiCall)
      .mock.calls.filter(
        ([method]: [string]) => method === 'chat.appendStream',
      );
    expect(appendCalls).toHaveLength(2);
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C1234567890',
        text: `${'x'.repeat(1050)}y`,
      }),
    );
  });

  it('throttles native Slack stream appends by update interval', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.000100');

    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string, payload: Record<string, unknown>) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: '1710000000.222333' };
        }
        if (method === 'chat.appendStream') {
          return { ok: true, payload };
        }
        if (method === 'chat.stopStream') {
          return { ok: true };
        }
        return { ok: false };
      },
    );

    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1200)
      .mockReturnValueOnce(2200);
    const threadId = '1710000000.000100';

    await channel.sendStreamingChunk('sl:C1234567890', 'A', { threadId });
    await channel.sendStreamingChunk('sl:C1234567890', 'B', { threadId });
    await channel.sendStreamingChunk('sl:C1234567890', 'C', { threadId });

    const apiCallCalls = vi.mocked(appRef.current.client.apiCall).mock.calls;
    const startCalls = apiCallCalls.filter(
      ([method]: [string]) => method === 'chat.startStream',
    );
    const appendCalls = apiCallCalls.filter(
      ([method]: [string]) => method === 'chat.appendStream',
    );

    expect(startCalls).toHaveLength(1);
    expect(appendCalls).toHaveLength(1);
    expect(appendCalls[0]?.[1]).toEqual(
      expect.objectContaining({ markdown_text: 'BC' }),
    );
  });

  it('falls back to message streaming without duplicating native-rendered prefix', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.000100');

    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: '1710000000.222333' };
        }
        if (method === 'chat.appendStream') {
          return { ok: false };
        }
        return { ok: false };
      },
    );

    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(2200);
    const threadId = '1710000000.000100';

    await channel.sendStreamingChunk('sl:C1234567890', 'Hello', { threadId });
    await channel.sendStreamingChunk('sl:C1234567890', ' world', {
      threadId,
    });

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C1234567890',
        text: ' world',
      }),
    );
  });

  it('sends all Slack fallback stream parts in order', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();

    vi.mocked(appRef.current.client.apiCall).mockResolvedValue({ ok: false });

    await channel.sendStreamingChunk('sl:C1234567890', 'x'.repeat(4500), {
      done: true,
    });

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(2);
    expect(appRef.current.client.chat.postMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        channel: 'C1234567890',
        text: 'x'.repeat(4000),
      }),
    );
    expect(appRef.current.client.chat.postMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        channel: 'C1234567890',
        text: 'x'.repeat(500),
      }),
    );
  });

  it('stops Slack fallback parts when the stream epoch changes mid-send', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    vi.mocked(appRef.current.client.apiCall).mockResolvedValue({ ok: false });
    let resolveFirst!: (value: { ok: boolean; ts: string }) => void;
    vi.mocked(appRef.current.client.chat.postMessage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.111222';

    const delivery = channel.sendStreamingChunk(jid, 'x'.repeat(4500), {
      done: true,
      generation: 1,
      threadId,
    });
    await vi.waitFor(() =>
      expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1),
    );
    channel.resetStreaming(jid, { threadId });
    resolveFirst({ ok: true, ts: 'first-fallback-ts' });
    await delivery;

    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledTimes(1);
  });

  it('uses snippet fallback hook for very large Slack stream fallback output when configured', async () => {
    class SlackChannelWithStreamSnippetFallback extends SlackChannel {
      fallbackCalls: Array<Record<string, unknown>> = [];

      protected override async sendSnippetFallback(input: {
        channelId: string;
        text: string;
        threadId?: string;
        reason: string;
      }) {
        this.fallbackCalls.push(input);
        return {
          fallbackArtifactId: 'slack-stream-artifact-1',
          externalMessageIds: ['1710000000.888999'],
        };
      }
    }

    const channel = new SlackChannelWithStreamSnippetFallback(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();

    vi.mocked(appRef.current.client.apiCall).mockResolvedValue({ ok: false });

    const delivered = await channel.sendStreamingChunk(
      'sl:C1234567890',
      'x'.repeat(20000),
      { done: true },
    );

    expect(delivered).toEqual({
      externalMessageIds: ['1710000000.888999'],
    });
    expect(channel.fallbackCalls).toEqual([
      expect.objectContaining({
        channelId: 'C1234567890',
        reason: 'stream_output_too_large',
      }),
    ]);
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
  });

  it('skips Slack snippet fallback when a targeted reset lands during native failure', async () => {
    class SlackChannelWithStreamSnippetFallback extends SlackChannel {
      fallbackCalls: Array<Record<string, unknown>> = [];

      protected override async sendSnippetFallback(input: {
        channelId: string;
        text: string;
        threadId?: string;
        reason: string;
      }) {
        this.fallbackCalls.push(input);
        return {
          fallbackArtifactId: 'slack-stream-artifact-reset',
          externalMessageIds: ['1710000000.889000'],
        };
      }
    }
    const channel = new SlackChannelWithStreamSnippetFallback(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.111222');
    let resolveAppend!: (value: { ok: boolean; error: string }) => void;
    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: 'reset-native-stream' };
        }
        if (method === 'chat.appendStream') {
          return new Promise((resolve) => {
            resolveAppend = resolve;
          });
        }
        if (method === 'chat.stopStream') return { ok: true };
        return { ok: false };
      },
    );
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.111222';
    await channel.sendStreamingChunk(jid, 'seed', { threadId });

    const delivery = channel.sendStreamingChunk(jid, 'x'.repeat(20_000), {
      done: true,
      threadId,
    });
    await vi.waitFor(() => expect(resolveAppend).toBeTypeOf('function'));
    channel.resetStreaming(jid, { threadId });
    resolveAppend({ ok: false, error: 'append failed' });

    await expect(delivery).resolves.toBe(false);
    expect(channel.fallbackCalls).toEqual([]);
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
  });

  it('skips catch-path Slack snippet fallback when reset lands during a partial native failure', async () => {
    class SlackChannelWithStreamSnippetFallback extends SlackChannel {
      fallbackCalls: Array<Record<string, unknown>> = [];

      protected override async sendSnippetFallback(input: {
        channelId: string;
        text: string;
        threadId?: string;
        reason: string;
      }) {
        this.fallbackCalls.push(input);
        return {
          fallbackArtifactId: 'slack-stream-artifact-partial-reset',
          externalMessageIds: ['1710000000.889001'],
        };
      }
    }
    const channel = new SlackChannelWithStreamSnippetFallback(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.111223');
    let appendCount = 0;
    let resolveSecondAppend!: (value: { ok: boolean; error: string }) => void;
    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: 'reset-partial-native-stream' };
        }
        if (method === 'chat.appendStream') {
          appendCount += 1;
          if (appendCount === 1) return { ok: true };
          return new Promise((resolve) => {
            resolveSecondAppend = resolve;
          });
        }
        if (method === 'chat.stopStream') return { ok: true };
        return { ok: false };
      },
    );
    const jid = 'sl:C1234567890';
    const threadId = '1710000000.111223';
    await channel.sendStreamingChunk(jid, 'seed', { threadId });

    const delivery = channel.sendStreamingChunk(jid, 'x'.repeat(40_000), {
      done: true,
      threadId,
    });
    await vi.waitFor(() => expect(resolveSecondAppend).toBeTypeOf('function'));
    channel.resetStreaming(jid, { threadId });
    resolveSecondAppend({ ok: false, error: 'append failed' });

    await expect(delivery).resolves.toBe(false);
    expect(channel.fallbackCalls).toEqual([]);
    expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
  });

  it.each([0, 1])(
    'reports a visible Slack snippet after a targeted reset with %i successful native append parts',
    async (successfulParts) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, status: 200 }),
      );
      const channel = new SlackChannel(
        'xoxb-token',
        'xapp-token',
        createOpts(),
      );
      await channel.connect();
      await askInThread('1710000000.111224');
      let resolveUpload!: (value: {
        ok: boolean;
        files: Array<{ id: string; title: string }>;
      }) => void;
      vi.mocked(
        appRef.current.client.files.completeUploadExternal,
      ).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveUpload = resolve;
          }),
      );
      vi.mocked(appRef.current.client.files.info).mockResolvedValue({
        ok: true,
        file: {
          shares: { public: { C1234567890: [{ ts: '1710000000.889002' }] } },
        },
      });
      let appendCount = 0;
      vi.mocked(appRef.current.client.apiCall).mockImplementation(
        async (method: string) => {
          if (method === 'chat.startStream') {
            return { ok: true, stream_ts: 'deferred-snippet-native-stream' };
          }
          if (method === 'chat.appendStream') {
            return {
              ok: appendCount++ < successfulParts,
              error: 'append failed',
            };
          }
          if (method === 'chat.stopStream') return { ok: true };
          return { ok: false };
        },
      );
      const jid = 'sl:C1234567890';
      const threadId = '1710000000.111224';
      await expect
        .soft(channel.sendStreamingChunk(jid, 'seed', { threadId }))
        .resolves.toEqual({
          externalMessageIds: ['deferred-snippet-native-stream'],
        });

      const delivery = channel.sendStreamingChunk(jid, 'x'.repeat(40_000), {
        done: true,
        threadId,
      });
      await vi.waitFor(() => expect(resolveUpload).toBeTypeOf('function'));
      channel.resetStreaming(jid, { threadId });
      resolveUpload({
        ok: true,
        files: [{ id: 'F123', title: 'Gantry response' }],
      });
      await expect(delivery).resolves.toEqual({
        externalMessageIds: [
          'deferred-snippet-native-stream',
          '1710000000.889002',
        ],
      });
      expect(appRef.current.client.files.info).toHaveBeenCalledWith({
        file: 'F123',
      });
      expect(appRef.current.client.chat.postMessage).not.toHaveBeenCalled();
    },
  );

  it('surfaces partial delivery when Slack fallback stream part delivery fails', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();

    vi.mocked(appRef.current.client.apiCall).mockResolvedValue({ ok: false });
    vi.mocked(appRef.current.client.chat.postMessage)
      .mockResolvedValueOnce({
        ok: true,
        ts: '1710000000.200300',
      } as any)
      .mockRejectedValueOnce(new Error('fallback second part failed'));

    await expect(
      channel.sendStreamingChunk('sl:C1234567890', 'x'.repeat(4500), {
        done: true,
      }),
    ).rejects.toMatchObject({
      name: 'PartialSlackStreamingFallbackDeliveryError',
      partialMessageDelivery: true,
      deliveredChunks: 1,
      totalChunks: 2,
      retryTail: {
        canonicalText: 'x'.repeat(500),
        providerPayload: expect.objectContaining({
          provider: 'slack',
          channelId: 'C1234567890',
        }),
      },
    });
  });

  it('throws retry-tail partial delivery when a stale fallback message update fails', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();

    vi.mocked(appRef.current.client.apiCall).mockResolvedValue({ ok: false });
    vi.mocked(appRef.current.client.chat.postMessage).mockResolvedValue({
      ok: true,
      ts: '1710000000.200300',
    } as any);
    vi.mocked(appRef.current.client.chat.update).mockRejectedValueOnce(
      new Error('fallback update failed'),
    );

    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(2200);

    await channel.sendStreamingChunk('sl:C1234567890', 'visible');

    await expect(
      channel.sendStreamingChunk('sl:C1234567890', ' suffix', {
        done: true,
      }),
    ).rejects.toMatchObject({
      name: 'PartialSlackStreamingFallbackDeliveryError',
      partialMessageDelivery: true,
      deliveredChunks: 1,
      totalChunks: 2,
      deliveredParts: 0,
      totalParts: 2,
      externalMessageId: '1710000000.200300',
      externalMessageIds: ['1710000000.200300'],
      retryTail: {
        canonicalText: ' suffix',
        providerPayload: expect.objectContaining({
          provider: 'slack',
          channelId: 'C1234567890',
          externalMessageId: '1710000000.200300',
          externalMessageIds: ['1710000000.200300'],
          deliveredParts: 0,
          totalParts: 2,
        }),
      },
    });
    expect(appRef.current.client.chat.update).toHaveBeenCalledWith({
      channel: 'C1234567890',
      ts: '1710000000.200300',
      text: 'visible suffix',
    });
  });

  it('ignores stale streaming generations for the same chat', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();

    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string) => {
        if (method === 'chat.startStream') {
          return { ok: true, stream_ts: '1710000000.222333' };
        }
        if (method === 'chat.appendStream' || method === 'chat.stopStream') {
          return { ok: true };
        }
        return { ok: false };
      },
    );

    await channel.sendStreamingChunk('sl:C1234567890', 'fresh', {
      generation: 2,
    });

    const callsBeforeStale = vi.mocked(appRef.current.client.apiCall).mock.calls
      .length;

    await channel.sendStreamingChunk('sl:C1234567890', 'stale', {
      generation: 1,
    });

    expect(vi.mocked(appRef.current.client.apiCall).mock.calls.length).toBe(
      callsBeforeStale,
    );
  });

  it('does not restore a targeted Slack stream after an in-flight send', async () => {
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOpts() as any,
    );
    await channel.connect();
    await askInThread('1710000000.111222');
    let resolveFirstStart!: (result: {
      ok: boolean;
      stream_ts: string;
    }) => void;
    const firstStart = new Promise<{ ok: boolean; stream_ts: string }>(
      (resolve) => {
        resolveFirstStart = resolve;
      },
    );
    let startCount = 0;
    vi.mocked(appRef.current.client.apiCall).mockImplementation(
      async (method: string) => {
        if (method === 'chat.startStream') {
          startCount += 1;
          return startCount === 1
            ? firstStart
            : { ok: true, stream_ts: '1710000000.444555' };
        }
        if (method === 'chat.appendStream' || method === 'chat.stopStream') {
          return { ok: true };
        }
        return { ok: false };
      },
    );

    const inFlight = channel.sendStreamingChunk('sl:C1234567890', 'old', {
      threadId: '1710000000.111222',
    });
    await vi.waitFor(() => expect(startCount).toBe(1));
    channel.resetStreaming('sl:C1234567890', {
      threadId: '1710000000.111222',
    });
    resolveFirstStart({ ok: true, stream_ts: '1710000000.222333' });
    await inFlight;

    expect(vi.mocked(appRef.current.client.apiCall)).toHaveBeenCalledWith(
      'chat.stopStream',
      { channel: 'C1234567890', ts: '1710000000.222333' },
    );

    await channel.sendStreamingChunk('sl:C1234567890', 'new', {
      threadId: '1710000000.111222',
    });

    expect(
      vi
        .mocked(appRef.current.client.apiCall)
        .mock.calls.filter(([method]) => method === 'chat.startStream'),
    ).toEqual([
      ['chat.startStream', expect.objectContaining({ markdown_text: 'old' })],
      ['chat.startStream', expect.objectContaining({ markdown_text: 'new' })],
    ]);
  });

  it('resolves the Slack timeout internally without sending another message', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_PERMISSION_TIMEOUT_MS', '300000');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const decisionPromise = requestSlackPermissionApproval(
      channel,
      'sl:C1234567890',
      {
        requestId: 'req-timeout',
        sourceAgentFolder: 'test',
        toolName: 'shell',
        permissionLane: 'autonomous',
      },
    );
    await flushSlackPromptRegistration();

    await vi.advanceTimersByTimeAsync(300000);
    await expect(decisionPromise).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
      decidedBy: 'system',
      reason: 'timed out',
    });
    expect(appRef.current.client.chat.update).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.delete).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('does not schedule an interactive sentinel Slack permission timer', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_INTERACTIVE_PERMISSION_TIMEOUT_MS', '0');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const approval = requestSlackPermissionApproval(channel, 'sl:C1234567890', {
      requestId: 'req-interactive-no-timeout',
      sourceAgentFolder: 'test',
      toolName: 'shell',
      permissionLane: 'interactive',
    });
    await flushSlackPromptRegistration();

    const prompts = (channel as any).pendingPermissionPrompts as Map<
      string,
      any
    >;
    const pending = [...prompts.values()][0];
    expect(pending.timer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(prompts.size).toBe(1);

    prompts.clear();
    pending.resolve({ approved: false, mode: 'cancel', decidedBy: 'system' });
    await approval;
    await channel.disconnect();
  });

  it('uses the supplied finite timeout for a lane-less Slack permission', async () => {
    vi.useFakeTimers();
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const approval = requestSlackPermissionApproval(channel, 'sl:C1234567890', {
      requestId: 'req-lane-less-fallback',
      sourceAgentFolder: 'test',
      toolName: 'shell',
    });
    await flushSlackPromptRegistration();

    const prompts = (channel as any).pendingPermissionPrompts as Map<
      string,
      any
    >;
    const pending = [...prompts.values()][0];
    expect(pending.timer).toBeDefined();

    clearTimeout(pending.timer);
    prompts.clear();
    pending.resolve({ approved: false, mode: 'cancel', decidedBy: 'system' });
    await approval;
    await channel.disconnect();
  });

  it('resolves the Slack waiter after retryable timeout claims exhaust bounded retries', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_PERMISSION_TIMEOUT_MS', '300000');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();
    const request = {
      requestId: 'req-timeout-retryable',
      sourceAgentFolder: 'test',
      toolName: 'shell',
      permissionLane: 'autonomous' as const,
    };
    const repository = configureSlackPermissionRequest(request);
    repository.claimPendingPermissionCallback.mockRejectedValue(
      new Error('postgres unavailable'),
    );

    const decisionPromise = channel
      .requestPermissionApproval('sl:C1234567890', request)
      .then(requirePermissionDecision);
    await flushSlackPromptRegistration();
    await vi.advanceTimersByTimeAsync(600_000);

    await expect(decisionPromise).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
      decidedBy: 'system',
      reason: 'timed out',
    });
    expect(repository.claimPendingPermissionCallback).toHaveBeenCalledTimes(3);
    expect((channel as any).pendingPermissionPrompts.size).toBe(0);
    vi.useRealTimers();
  });

  it('resolves permission prompt once even if timeout is reached later', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_AUTONOMOUS_PERMISSION_TIMEOUT_MS', '300000');
    defaultSlackPermissionApproverIds.add('U_APPROVER');
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      createOptsWithApproverHook(['U_APPROVER']) as any,
    );
    await channel.connect();

    const decisionPromise = requestSlackPermissionApproval(
      channel,
      'sl:C1234567890',
      {
        requestId: 'req-1',
        sourceAgentFolder: 'test',
        toolName: 'shell',
        permissionLane: 'autonomous',
      },
    );
    await flushSlackPromptRegistration();

    const actionHandler = appRef.current.actionHandlers.get(
      'gantry_perm_decision',
    );
    expect(actionHandler).toBeTypeOf('function');
    const respond = vi.fn().mockResolvedValue({});
    await actionHandler?.({
      ack: vi.fn().mockResolvedValue(undefined),
      respond,
      body: {
        response_url: 'https://hooks.slack.test/actions/req-1',
        user: { id: 'U_APPROVER', name: 'Approver' },
      },
      action: {
        value: JSON.stringify(
          latestSlackPermissionActionValue('gantry_perm_decision_allow_once'),
        ),
      },
    });

    const decision = await decisionPromise;
    expect(decision).toEqual(
      expect.objectContaining({ approved: true, decidedBy: 'U_APPROVER' }),
    );
    expect(respond).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(300000);
    expect(respond).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe('provider group join parity', () => {
  it('slack inviter bootstraps; discord manual fallback dedups', async () => {
    const { channelOpts, coordinator } = createGroupJoinOpts();
    const channel = new SlackChannel(
      'xoxb-token',
      'xapp-token',
      channelOpts as any,
    );
    await channel.connect();
    const handler = appRef.current.eventHandlers.get(
      'member_joined_channel',
    )?.[0];
    expect(handler).toBeTypeOf('function');

    await handler?.({
      event: {
        user: 'U_BOT',
        channel: 'C_NEW',
        inviter: 'U_INSTALLER',
      },
    });

    expect(channelOpts.onChatMetadata).toHaveBeenCalledWith(
      'sl:C_NEW',
      expect.any(String),
      'ops',
      'slack',
      true,
      { providerAccountId: 'slack_default' },
    );
    expect(coordinator.seedInstaller).toHaveBeenCalledWith({
      id: 'join-1',
      provider: 'slack',
      externalId: 'C_NEW',
      title: 'ops',
      installerExternalId: 'U_INSTALLER',
    });
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
      channel: 'C_NEW',
      text: "I'm set up. The person who added me can approve what I'm allowed to do here.",
    });

    coordinator.seedInstaller.mockClear();
    vi.mocked(appRef.current.client.chat.postMessage).mockClear();
    await handler?.({
      event: { user: 'U_BOT', channel: 'C_MANUAL' },
    });
    expect(coordinator.seedInstaller).not.toHaveBeenCalled();
    expect(appRef.current.client.chat.postMessage).toHaveBeenCalledWith({
      channel: 'C_MANUAL',
      text: "I don't know who added me. An existing approver can register this group from settings.",
    });

    // Discord manual fallback: one notice per guild, settled terminally so a
    // reconnect refire (second call) sends nothing.
    const discordSend = vi.fn(async () => undefined);
    const seedNoticeSettled = vi.fn(async () => null);
    const discordCoordinator = {
      beginBootstrap: vi
        .fn()
        .mockResolvedValueOnce({ id: 'notice-1' })
        .mockResolvedValueOnce(null),
      seedInstaller: vi.fn(),
      seedNoticeSettled,
      markLeft: vi.fn(),
    };
    const discordOpts = {
      groupJoinOnboarding: discordCoordinator,
    } as never;
    await expect(
      noticeManualGroupInstall({
        opts: discordOpts,
        providerAccountId: 'discord_default',
        dedupJid: 'dc:guild:G1',
        send: discordSend,
      }),
    ).resolves.toBe('manual');
    expect(discordSend).toHaveBeenCalledWith(
      "I don't know who added me. An existing approver can register this group from settings.",
    );
    expect(seedNoticeSettled).toHaveBeenCalledWith({ id: 'notice-1' });
    discordSend.mockClear();
    await expect(
      noticeManualGroupInstall({
        opts: discordOpts,
        providerAccountId: 'discord_default',
        dedupJid: 'dc:guild:G1',
        send: discordSend,
      }),
    ).resolves.toBe('deduplicated');
    expect(discordSend).not.toHaveBeenCalled();

    const installerExtractors: Record<string, unknown> = {
      slack: handleSlackMemberJoinedChannel,
      telegram: handleTelegramGroupMembershipUpdate,
    };
    for (const provider of listChannelProviders().filter(
      (candidate) => candidate.extractsGroupInstaller,
    )) {
      expect(installerExtractors[provider.id], provider.id).toBeTypeOf(
        'function',
      );
    }
  });
});
