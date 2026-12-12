import { afterEach, describe, expect, it, vi } from 'vitest';

const durabilityMocks = vi.hoisted(() => ({
  DurableInteractionPersistenceError: class DurableInteractionPersistenceError extends Error {
    constructor(message: string, cause?: unknown) {
      super(message, cause === undefined ? undefined : { cause });
      this.name = 'DurableInteractionPersistenceError';
    }
  },
  bindPendingPermissionInteractionMessage: vi.fn(async () => true),
  claimPermissionInteractionCallback: vi.fn(async (input: any) => ({
    status: 'claimed',
    claim: input.recoveredClaim ?? { id: 'claim-1', scope: input.scope },
    ...(input.recoveredClaim ? { persistedClaim: input.recoveredClaim } : {}),
  })),
  findDurablePermissionInteractionByPromptMessage: vi.fn(),
  findDurablePermissionInteractionByRequestId: vi.fn(),
  recoverDurablePermissionDecision: vi.fn(),
  recordDurableQuestionAnswerProgress: vi.fn(async () => true),
  releasePermissionInteractionCallback: vi.fn(async () => true),
  resolveDurablePermissionInteractionByRequestId: vi.fn(),
  resolveDurableQuestionInteractionByRequestId: vi.fn(),
}));

vi.mock(
  '@core/application/interactions/pending-interaction-durability.js',
  () => durabilityMocks,
);

import {
  createDiscordChannel,
  DiscordChannel,
} from '@core/channels/discord/index.js';
import { createInboundUnpackWiring } from '@core/app/bootstrap/inbound-unpack-wiring.js';
import type {
  InboundEventRepository,
  InboundSaveResult,
  InboundEvent,
} from '@core/domain/ports/inbound-events.js';
import { DiscordGatewayConnection } from '@core/channels/discord/gateway.js';
import {
  parsePermissionCustomId,
  permissionCustomId,
} from '@core/channels/discord/components.js';
import { createPermissionBatchRequest } from '@core/channels/permission-batch-coalescer.js';
import {
  consume as consumeDiscordPermissionPrompt,
  pending as pendingDiscordPermissionPrompt,
  settle as settleDiscordPermissionPrompt,
} from '@core/channels/discord/permission-prompt-settlement.js';
import {
  InboundMessageDeliveryError,
  type ChannelOpts,
} from '@core/channels/channel-provider.js';
import type { PermissionApprovalRequest } from '@core/domain/types.js';
import { DISCORD_LIVE_ATTACHMENT_DEADLINE_MS } from '@core/channels/discord/live-attachment-capture.js';
import { DISCORD_MESSAGE_MAX_LENGTH } from '@core/channels/discord/limits.js';
import { discordMessageContent } from '@core/channels/discord/conversation-context.js';
import { createLiveReactionLifecycle } from '@core/app/bootstrap/live-reaction-lifecycle.js';
import { logger } from '@core/infrastructure/logging/logger.js';
import { requirePermissionDecision } from '../permission-approval-result-helpers.js';

class FakeWebSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: (() => void) | null = null;
  readonly sent: string[] = [];

  constructor(readonly url: string) {}

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.onclose?.();
  }

  receive(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

function opts(overrides: Partial<ChannelOpts> = {}): ChannelOpts {
  return {
    onMessage: vi.fn(),
    onChatMetadata: vi.fn(),
    ...overrides,
  };
}

function deletionOpts(overrides: Partial<ChannelOpts> = {}): ChannelOpts {
  return opts({
    providerAccountId: 'discord-default',
    conversationRoutes: () => ({
      'dc:channel-1': {
        name: 'Discord deletion route',
        folder: 'main_agent',
        trigger: '@Main',
        added_at: '2026-08-01T00:00:00.000Z',
        providerAccountId: 'discord-default',
      },
    }),
    ...overrides,
  });
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function discordPermissionCallback(
  interactionId: string,
  providerAlias = `alias-${interactionId}`,
) {
  return {
    providerAlias,
    scope: {
      appId: 'default',
      sourceAgentFolder: 'main_agent',
      interactionId,
    },
    matchKind: interactionId.startsWith('batch:')
      ? ('batch' as const)
      : ('individual' as const),
  };
}

function latestDiscordPermissionAlias(): string {
  return durabilityMocks.bindPendingPermissionInteractionMessage.mock.calls.at(
    -1,
  )?.[0].callbackId;
}

describe('DiscordChannel', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    durabilityMocks.findDurablePermissionInteractionByRequestId.mockReset();
    durabilityMocks.bindPendingPermissionInteractionMessage.mockReset();
    durabilityMocks.bindPendingPermissionInteractionMessage.mockResolvedValue(
      true,
    );
    durabilityMocks.findDurablePermissionInteractionByPromptMessage.mockReset();
    durabilityMocks.recoverDurablePermissionDecision.mockReset();
    durabilityMocks.claimPermissionInteractionCallback
      .mockReset()
      .mockImplementation(async (input: any) => ({
        status: 'claimed',
        claim: input.recoveredClaim ?? { id: 'claim-1', scope: input.scope },
        ...(input.recoveredClaim
          ? { persistedClaim: input.recoveredClaim }
          : {}),
      }));
    durabilityMocks.releasePermissionInteractionCallback
      .mockReset()
      .mockResolvedValue(true);
    durabilityMocks.recordDurableQuestionAnswerProgress
      .mockReset()
      .mockResolvedValue(true);
    durabilityMocks.resolveDurablePermissionInteractionByRequestId.mockReset();
    durabilityMocks.resolveDurableQuestionInteractionByRequestId
      .mockReset()
      .mockResolvedValue(true);
  });

  it('creates the runtime channel from configured runtime secret refs', async () => {
    const channel = await createDiscordChannel(
      opts({
        conversationRoutes: vi.fn(() => ({})),
        providerAccountId: 'discord_default',
        runtimeSettings: () =>
          ({
            providers: { discord: { enabled: true } },
            providerAccounts: {
              discord_default: {
                agentId: 'default',
                provider: 'discord',
                label: 'Discord',
                runtimeSecretRefs: {
                  bot_token: 'gantry-secret:DISCORD_BOT_TOKEN',
                  application_id: 'gantry-secret:DISCORD_APPLICATION_ID',
                },
              },
            },
          }) as never,
        runtimeSecrets: {
          getSecret: vi.fn(),
          getOptionalSecret: vi.fn(),
          getOptionalSecretAsync: vi.fn(async (ref) =>
            ref.ref === 'gantry-secret:DISCORD_BOT_TOKEN'
              ? 'bot-token'
              : ref.ref === 'gantry-secret:DISCORD_APPLICATION_ID'
                ? 'app-id'
                : undefined,
          ),
        },
      }),
    );

    expect(channel).toBeInstanceOf(DiscordChannel);
  });

  it('sends messages through Discord REST with scheduler actions', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await expect(
      channel.sendMessage('dc:channel-1', 'Working', {
        actionAffordances: [
          { kind: 'scheduler_pause_job', label: 'Pause', jobId: 'job-1' },
        ],
      }),
    ).resolves.toMatchObject({ externalMessageId: 'message-1' });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          content: 'Working',
          allowed_mentions: { parse: [] },
          components: [
            {
              type: 1,
              components: [
                {
                  type: 2,
                  style: 2,
                  label: 'Pause',
                  custom_id: 'gantry:scheduler_pause_job:job-1',
                },
              ],
            },
          ],
        }),
      }),
    );
    fetchMock.mockRestore();
  });

  it('deletes a fully allowed job permission card and falls back to a receipt edit', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const receipt = "Approved — this job's permission requests are done.";
    const allowed = {
      callbackKey: 'abcdef012345abcdef012345',
      revision: 2,
      operation: 'retire' as const,
      retireOutcome: 'allowed' as const,
    };

    const deleted = await channel.sendMessage('dc:channel-1', receipt, {
      deleteMessageId: 'card-1',
      jobPermissionCardRevision: allowed,
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://discord.com/api/v10/channels/channel-1/messages/card-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(deleted).toMatchObject({
      jobPermissionCardRetireDelivery: { deletedAt: expect.any(String) },
    });

    const fallback = await channel.sendMessage('dc:channel-1', receipt, {
      deleteMessageId: 'card-2',
      jobPermissionCardRevision: {
        ...allowed,
        callbackKey: 'fedcba543210fedcba543210',
        retireDelivery: {
          deleteFailedAt: '2026-08-28T12:00:00.000Z',
        },
      },
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://discord.com/api/v10/channels/channel-1/messages/card-2',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          content: receipt,
          allowed_mentions: { parse: [] },
          components: [],
          embeds: [],
        }),
      }),
    );
    expect(fallback).toMatchObject({
      jobPermissionCardRetireDelivery: {
        deleteFailedAt: '2026-08-28T12:00:00.000Z',
        receiptMessageId: 'card-2',
      },
    });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const expired = await channel.sendMessage(
      'dc:channel-1',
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

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages/card-expired',
      expect.objectContaining({ method: 'PATCH' }),
    );
    expect(expired).toMatchObject({
      jobPermissionCardRetireDelivery: {
        receiptMessageId: 'card-expired',
      },
    });
    fetchMock.mockClear();
    const receiptMessageId = 'card-receipt';
    await channel.sendMessage('dc:channel-1', 'Approved', {
      deleteMessageId: 'card-settled',
      jobPermissionCardRevision: {
        ...allowed,
        revision: 4,
        retireDelivery: { receiptMessageId },
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('persists the delete failure before the receipt edit and edits on the next retry', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'delete unavailable' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const receipt = "Approved — this job's permission requests are done.";
    const revision = {
      callbackKey: 'abcdef012345abcdef012345',
      revision: 2,
      operation: 'retire' as const,
      retireOutcome: 'allowed' as const,
    };

    const partial = await channel
      .sendMessage('dc:channel-1', receipt, {
        deleteMessageId: 'card-1',
        jobPermissionCardRevision: revision,
      })
      .catch((error) => error);
    expect(partial).toMatchObject({
      name: 'PartialDiscordJobPermissionCardRetireError',
      retryTail: {
        providerPayload: {
          jobPermissionCard: {
            retireDelivery: { deleteFailedAt: expect.any(String) },
          },
        },
      },
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages/card-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
    const pendingCard = (partial as any).retryTail.providerPayload
      .jobPermissionCard;

    const retried = await channel.sendMessage('dc:channel-1', receipt, {
      deleteMessageId: 'card-1',
      jobPermissionCardRevision: {
        ...revision,
        retireDelivery: pendingCard.retireDelivery,
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://discord.com/api/v10/channels/channel-1/messages/card-1',
      expect.objectContaining({ method: 'PATCH' }),
    );
    expect(retried.jobPermissionCardRetireDelivery).toEqual({
      deleteFailedAt: pendingCard.retireDelivery.deleteFailedAt,
      receiptMessageId: 'card-1',
    });
  });

  it('renders structured job notifications as Discord embeds and otherwise keeps plain text', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.sendMessage('dc:channel-1', 'plain fallback text', {
      jobNotificationView: {
        status: 'completed',
        jobName: 'Lead enrichment',
        durationMs: 65_000,
        stats: {
          toolCount: 2,
          browserUsed: true,
          lastAction: 'browser_act',
        },
        result: {
          headline: "Enriched this morning's leads",
          items: [
            { outcome: 'done', label: 'Added Acme', detail: 'owner found' },
            { outcome: 'skipped', label: 'Skipped Globex' },
          ],
          nextAction: 'Review the new leads',
        },
        fallbackText: 'plain fallback text',
        nextRunAt: '2026-08-21T09:00:00.000Z',
      },
      actionAffordances: [
        { kind: 'scheduler_run_now', label: 'Retry now', jobId: 'job-1' },
      ],
    });

    const nativePayload = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body),
    ) as Record<string, unknown>;
    expect(nativePayload).not.toHaveProperty('content');
    expect(nativePayload.embeds).toEqual([
      expect.objectContaining({
        title: '✅ Completed · Lead enrichment',
        color: 0x57f287,
        description: expect.stringContaining(
          '1m 05s · 2 tools · browser used · last browser_act',
        ),
        footer: { text: 'Next run: 2026-08-21T09:00:00.000Z' },
      }),
    ]);
    const description = (
      nativePayload.embeds as Array<{ description: string }>
    )[0].description;
    expect(description).toContain('✅ Added Acme — owner found');
    expect(description).toContain('⏭️ Skipped Globex');
    expect(nativePayload.components).toMatchObject([
      { components: [{ label: 'Retry now' }] },
    ]);

    await channel.sendMessage('dc:channel-1', 'plain fallback text');

    const plainPayload = JSON.parse(
      String(fetchMock.mock.calls[1]?.[1]?.body),
    ) as Record<string, unknown>;
    expect(plainPayload.content).toBe('plain fallback text');
    expect(plainPayload).not.toHaveProperty('embeds');
    fetchMock.mockRestore();
  });

  it('sends messages through Discord REST with scheduler retry buttons', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await expect(
      channel.sendMessage('dc:channel-1', 'Paused after failures', {
        actionAffordances: [
          { kind: 'scheduler_run_now', label: 'Retry now', jobId: 'job-1' },
          { kind: 'scheduler_pause_job', label: 'Pause job', jobId: 'job-1' },
        ],
      }),
    ).resolves.toMatchObject({ externalMessageId: 'message-1' });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          content: 'Paused after failures',
          allowed_mentions: { parse: [] },
          components: [
            {
              type: 1,
              components: [
                {
                  type: 2,
                  style: 1,
                  label: 'Retry now',
                  custom_id: 'gantry:scheduler_run_now:job-1',
                },
                {
                  type: 2,
                  style: 2,
                  label: 'Pause job',
                  custom_id: 'gantry:scheduler_pause_job:job-1',
                },
              ],
            },
          ],
        }),
      }),
    );
    fetchMock.mockRestore();
  });

  it('skips Discord scheduler retry buttons when the job id cannot fit custom_id', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.sendMessage('dc:channel-1', 'Paused after failures', {
      actionAffordances: [
        {
          kind: 'scheduler_run_now',
          label: 'Retry now',
          jobId: 'j'.repeat(90),
        },
      ],
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body || '{}'));
    expect(body.components).toBeUndefined();
    fetchMock.mockRestore();
  });

  it('adds Discord reactions idempotently', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({}));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const messageChannelIds = Reflect.get(channel, 'messageChannelIds') as {
      remember(jid: string, messageRef: string, channelId: string): void;
    };
    messageChannelIds.remember('dc:channel-1', 'message-1', 'channel-1');

    await channel.addReaction('dc:channel-1', 'message-1', 'seen');
    await channel.addReaction('dc:channel-1', 'message-1', 'seen');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages/message-1/reactions/%F0%9F%91%80/@me',
      expect.objectContaining({ method: 'PUT' }),
    );
    fetchMock.mockRestore();
  });

  it('reacts in a plain Discord channel when the message cache is cold', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({}));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.addReaction('dc:channel-1', 'queued-message', 'seen');

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages/queued-message/reactions/%F0%9F%91%80/@me',
      expect.objectContaining({ method: 'PUT' }),
    );
    fetchMock.mockRestore();
  });

  it('uses explicit Discord thread context when the message cache is cold', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({}));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.addReaction('dc:parent-1', 'thread-message', 'seen', {
      threadId: 'thread-1',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/thread-1/messages/thread-message/reactions/%F0%9F%91%80/@me',
      expect.objectContaining({ method: 'PUT' }),
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/parent-1/messages/thread-message/reactions/%F0%9F%91%80/@me',
      expect.anything(),
    );
    fetchMock.mockRestore();
  });

  it('removes Discord reactions and permits the same reaction to be re-added', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({}));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const messageChannelIds = Reflect.get(channel, 'messageChannelIds') as {
      remember(jid: string, messageRef: string, channelId: string): void;
    };
    messageChannelIds.remember('dc:channel-1', 'message-1', 'channel-1');

    await channel.addReaction('dc:channel-1', 'message-1', 'seen');
    await channel.removeReaction('dc:channel-1', 'message-1', 'seen');
    await channel.addReaction('dc:channel-1', 'message-1', 'seen');

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages/message-1/reactions/%F0%9F%91%80/@me',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    fetchMock.mockRestore();
  });

  it('invalidates Discord reaction cache before failed forced add and remove repairs', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({}));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const messageChannelIds = Reflect.get(channel, 'messageChannelIds') as {
      remember(jid: string, messageRef: string, channelId: string): void;
    };
    messageChannelIds.remember('dc:channel-1', 'message-1', 'channel-1');

    await channel.addReaction('dc:channel-1', 'message-1', 'seen');
    fetchMock.mockResolvedValueOnce(
      new Response('{}', {
        status: 500,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(
      channel.removeReaction('dc:channel-1', 'message-1', 'seen', {
        reconcile: true,
      }),
    ).rejects.toThrow('Discord reaction removal failed');
    await channel.addReaction('dc:channel-1', 'message-1', 'seen');

    fetchMock.mockResolvedValueOnce(
      new Response('{}', {
        status: 500,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(
      channel.addReaction('dc:channel-1', 'message-1', 'seen', {
        reconcile: true,
      }),
    ).rejects.toThrow('Discord reaction update failed');
    await channel.addReaction('dc:channel-1', 'message-1', 'seen');

    expect(fetchMock.mock.calls.map((call) => call[1]?.method)).toEqual([
      'PUT',
      'DELETE',
      'PUT',
      'PUT',
      'PUT',
    ]);
    fetchMock.mockRestore();
  });

  it('posts typing to the Discord thread and ignores typing false', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({}));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.setTyping('dc:parent-1', true, { threadId: 'thread-1' });
    await channel.setTyping('dc:parent-1', false, { threadId: 'thread-1' });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/thread-1/typing',
      expect.objectContaining({
        method: 'POST',
        body: '{}',
      }),
    );
    fetchMock.mockRestore();
  });

  it('uses the explicit thread over a fresh parent-channel reaction cache entry', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({}));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const messageChannelIds = Reflect.get(channel, 'messageChannelIds') as {
      remember(jid: string, messageRef: string, channelId: string): void;
    };
    messageChannelIds.remember('dc:parent-1', 'cached-message', 'parent-1');

    await channel.addReaction('dc:parent-1', 'cached-message', 'seen', {
      threadId: 'thread-1',
    });
    await channel.removeReaction('dc:parent-1', 'cached-message', 'seen', {
      threadId: 'thread-1',
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://discord.com/api/v10/channels/thread-1/messages/cached-message/reactions/%F0%9F%91%80/@me',
      expect.objectContaining({ method: 'PUT' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://discord.com/api/v10/channels/thread-1/messages/cached-message/reactions/%F0%9F%91%80/@me',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/channels/parent-1/'),
      expect.anything(),
    );
    fetchMock.mockRestore();
  });

  it('uploads message files with Discord multipart delivery', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({ id: 'file-message-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.sendMessage('dc:channel-1', 'Report attached', {
      files: [
        {
          filename: 'report.txt',
          contentType: 'text/plain',
          sizeBytes: 6,
          content: new TextEncoder().encode('report'),
        },
      ],
    });

    const body = fetchMock.mock.calls[0]?.[1]?.body;
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get('payload_json')).toContain('report.txt');
    expect(fetchMock.mock.calls[0]?.[1]?.headers).not.toHaveProperty(
      'content-type',
    );
    fetchMock.mockRestore();
  });

  it('uploads valid Discord files on the user message before oversized warnings', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'file-message-1' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'warning-message-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.sendMessage('dc:channel-1', 'Report attached', {
      files: [
        {
          filename: 'report.txt',
          contentType: 'text/plain',
          sizeBytes: 6,
          content: new TextEncoder().encode('report'),
        },
        {
          filename: 'large.txt',
          contentType: 'text/plain',
          sizeBytes: 26 * 1024 * 1024,
          content: new Uint8Array(),
        },
      ],
    });

    const payload = (fetchMock.mock.calls[0]?.[1]?.body as FormData).get(
      'payload_json',
    );
    expect(payload).toContain('Report attached');
    expect(payload).toContain('report.txt');
    const warning = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(warning.content).toBe(
      'Attachment unavailable in Discord: large.txt exceeds 25 MB.',
    );
    fetchMock.mockRestore();
  });

  it('keeps Discord text delivery when multipart file upload fails', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('upload failed'))
      .mockResolvedValueOnce(jsonResponse({ id: 'text-message-1' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'warning-message-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await expect(
      channel.sendMessage('dc:channel-1', 'Report attached', {
        files: [
          {
            filename: 'report.txt',
            contentType: 'text/plain',
            sizeBytes: 6,
            content: new TextEncoder().encode('report'),
          },
        ],
      }),
    ).resolves.toMatchObject({
      externalMessageId: 'text-message-1',
      externalMessageIds: ['text-message-1', 'warning-message-1'],
    });

    const textBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(textBody.content).toBe('Report attached');
    const warningBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
    expect(warningBody.content).toBe(
      'Attachment unavailable in Discord: file upload failed.',
    );
    fetchMock.mockRestore();
  });

  it('keeps Discord text delivery when files exceed the upload cap', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.sendMessage('dc:channel-1', 'Report attached', {
      files: [
        {
          filename: 'large.txt',
          contentType: 'text/plain',
          sizeBytes: 26 * 1024 * 1024,
          content: new Uint8Array(),
        },
      ],
    });

    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({
        content: 'Report attached',
        allowed_mentions: { parse: [] },
        components: undefined,
      }),
    );
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({
        content: 'Attachment unavailable in Discord: large.txt exceeds 25 MB.',
        allowed_mentions: { parse: [] },
        components: undefined,
      }),
    );
    fetchMock.mockRestore();
  });

  it('renders todo messages in place', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'todo-1' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'todo-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.renderAgentTodo('dc:channel-1', {
      headline: 'Searching the web',
      status: 'running',
      items: [{ id: '1', title: 'First', status: 'pending' }],
    });
    await channel.renderAgentTodo('dc:channel-1', {
      headline: 'Done',
      status: 'done',
      items: [{ id: '1', title: 'First', status: 'completed' }],
    });

    const posted = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(posted.content).toContain('⏳ Searching the web');
    expect(posted.components).toEqual([]);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'https://discord.com/api/v10/channels/channel-1/messages/todo-1',
    );
    const updated = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(updated.content).toContain('✅ Done');
    expect(updated.components).toEqual([]);
  });

  it('renders todo messages in the originating thread', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'todo-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.renderAgentTodo('dc:channel-1', {
      headline: 'Searching the web',
      status: 'running',
      threadId: 'thread-1',
      items: [{ id: '1', title: 'First', status: 'pending' }],
    });

    const posted = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(posted.components).toEqual([]);
    fetchMock.mockRestore();
  });

  it('splits long Discord messages and attaches buttons only to the final chunk', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'message-1' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'message-2' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await expect(
      channel.sendMessage('dc:channel-1', 'x'.repeat(2001), {
        actionAffordances: [
          { kind: 'scheduler_pause_job', label: 'Pause', jobId: 'job-1' },
        ],
      }),
    ).resolves.toMatchObject({
      externalMessageIds: ['message-1', 'message-2'],
      deliveredParts: 2,
      totalParts: 2,
      warnings: ['discord.message.chunked:2'],
    });

    const firstBody = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body || '{}'),
    );
    const secondBody = JSON.parse(
      String(fetchMock.mock.calls[1]?.[1]?.body || '{}'),
    );
    expect(firstBody.content).toHaveLength(2000);
    expect(firstBody.components).toBeUndefined();
    expect(secondBody.content).toHaveLength(1);
    expect(secondBody.components).toEqual([
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 2,
            label: 'Pause',
            custom_id: 'gantry:scheduler_pause_job:job-1',
          },
        ],
      },
    ]);
    fetchMock.mockRestore();
  });

  it('marks long Discord message failures after an earlier chunk as partial delivery', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'message-1' }))
      .mockRejectedValueOnce(new Error('discord down'));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await expect(
      channel.sendMessage('dc:channel-1', `${'a'.repeat(2000)}tail`),
    ).rejects.toMatchObject({
      partialMessageDelivery: true,
      provider: 'discord',
      deliveredParts: 1,
      totalParts: 2,
      externalMessageIds: ['message-1'],
      retryTail: {
        canonicalText: 'tail',
        providerPayload: {
          provider: 'discord',
          channelId: 'channel-1',
        },
      },
    });
    fetchMock.mockRestore();
  });

  it('edits a terminal Discord progress message with a structured embed', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'progress-1' }))
      .mockResolvedValue(new Response('{}', { status: 200 }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.sendProgressUpdate('dc:channel-1', 'Working', {
      generation: 1,
      actionAffordances: [
        { kind: 'scheduler_pause_job', label: 'Pause', jobId: 'job-1' },
      ],
    });
    await channel.sendProgressUpdate('dc:channel-1', '**Completed** in text', {
      generation: 1,
      done: true,
      jobNotificationView: {
        status: 'completed',
        jobName: 'Nightly report',
        fallbackText: 'Report completed',
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://discord.com/api/v10/channels/channel-1/messages/progress-1',
      expect.objectContaining({ method: 'PATCH' }),
    );
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body || '{}'));
    expect(body).toMatchObject({
      content: '',
      allowed_mentions: { parse: [] },
      components: [],
      embeds: [
        expect.objectContaining({
          title: '✅ Completed · Nightly report',
          description: 'Report completed',
        }),
      ],
    });
    expect(body.content).not.toContain('**Completed** in text');
    fetchMock.mockRestore();
  });

  it('posts one structured terminal Discord progress message without a handle', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ id: 'terminal-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await expect(
      channel.sendProgressUpdate('dc:channel-1', '**Completed** in text', {
        generation: 1,
        done: true,
        jobNotificationView: {
          status: 'completed',
          jobName: 'Nightly report',
          fallbackText: 'Report completed',
        },
      }),
    ).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages',
      expect.objectContaining({ method: 'POST' }),
    );
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body || '{}'));
    expect(body).toMatchObject({
      allowed_mentions: { parse: [] },
      components: [],
      embeds: [
        expect.objectContaining({ title: '✅ Completed · Nightly report' }),
      ],
    });
    expect(body.content).toBeUndefined();
    fetchMock.mockRestore();
  });

  it('keeps terminal Discord progress without a structured view byte-identical', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'progress-1' }))
      .mockResolvedValue(new Response('{}', { status: 200 }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.sendProgressUpdate('dc:channel-1', 'Working', {
      generation: 1,
      actionAffordances: [
        { kind: 'scheduler_pause_job', label: 'Pause', jobId: 'job-1' },
      ],
    });
    await channel.sendProgressUpdate('dc:channel-1', 'Still working', {
      generation: 1,
      replaceOnly: true,
      actionAffordances: [
        { kind: 'scheduler_pause_job', label: 'Pause', jobId: 'job-1' },
      ],
    });
    await channel.sendProgressUpdate('dc:channel-1', 'Done', {
      generation: 1,
      done: true,
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://discord.com/api/v10/channels/channel-1/messages',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://discord.com/api/v10/channels/channel-1/messages/progress-1',
      expect.objectContaining({ method: 'PATCH' }),
    );
    const doneBody = JSON.parse(
      String(fetchMock.mock.calls[2]?.[1]?.body || '{}'),
    );
    expect(String(fetchMock.mock.calls[2]?.[1]?.body)).toBe(
      JSON.stringify({
        content: 'Done',
        allowed_mentions: { parse: [] },
        components: [],
      }),
    );
    expect(doneBody).toEqual({
      content: 'Done',
      allowed_mentions: { parse: [] },
      components: [],
    });
    fetchMock.mockRestore();
  });

  it('falls back to text when Discord rejects a terminal progress embed', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'progress-1' }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 50_035,
            message: 'Invalid Form Body',
            errors: { embeds: { _errors: [] } },
          }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' },
          },
        ),
      )
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.sendProgressUpdate('dc:channel-1', 'Working', {
      generation: 1,
    });
    await channel.sendProgressUpdate('dc:channel-1', 'Completed in text', {
      generation: 1,
      done: true,
      jobNotificationView: {
        status: 'completed',
        jobName: 'Nightly report',
        fallbackText: 'Report completed',
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const rejectedBody = JSON.parse(
      String(fetchMock.mock.calls[1]?.[1]?.body || '{}'),
    );
    expect(rejectedBody.embeds).toEqual([
      expect.objectContaining({ title: '✅ Completed · Nightly report' }),
    ]);
    expect(String(fetchMock.mock.calls[2]?.[1]?.body)).toBe(
      JSON.stringify({
        content: 'Completed in text',
        allowed_mentions: { parse: [] },
        components: [],
        embeds: [],
      }),
    );
    fetchMock.mockRestore();
  });

  it('rethrows terminal progress errors that target embeds and components', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'progress-1' }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 50_035,
            message: 'Invalid Form Body: embeds and components',
            errors: {
              embeds: { _errors: [] },
              components: { _errors: [] },
            },
          }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' },
          },
        ),
      );
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.sendProgressUpdate('dc:channel-1', 'Working', {
      generation: 1,
    });
    await expect(
      channel.sendProgressUpdate('dc:channel-1', 'Completed in text', {
        generation: 1,
        done: true,
        jobNotificationView: {
          status: 'completed',
          jobName: 'Nightly report',
          fallbackText: 'Report completed',
        },
      }),
    ).rejects.toMatchObject({
      status: 400,
      errors: {
        embeds: { _errors: [] },
        components: { _errors: [] },
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockRestore();
  });

  it('posts one truncated text message when Discord rejects a terminal progress embed', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 50_035,
            message: 'Invalid Form Body',
            errors: { embeds: { _errors: [] } },
          }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' },
          },
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ id: 'terminal-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const text = `${'a'.repeat(DISCORD_MESSAGE_MAX_LENGTH)}tail`;

    await expect(
      channel.sendProgressUpdate('dc:channel-1', text, {
        generation: 1,
        done: true,
        jobNotificationView: {
          status: 'completed',
          jobName: 'Nightly report',
          fallbackText: 'Report completed',
        },
      }),
    ).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[1]?.body)).toBe(
      JSON.stringify({
        content: `${'a'.repeat(DISCORD_MESSAGE_MAX_LENGTH - 1)}…`,
        allowed_mentions: { parse: [] },
        components: [],
      }),
    );
    fetchMock.mockRestore();
  });

  it('drops replace-only Discord progress when no card handle exists', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({ id: 'unexpected' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const landed = await channel.sendProgressUpdate(
      'dc:channel-1',
      'Still working',
      {
        generation: 1,
        replaceOnly: true,
      },
    );

    expect(landed).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
  });

  it('keeps a terminal replace-only after a completed create returns no message id', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({}));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const progressOptions = {
      generation: 1,
      actionOnly: true,
      actionAffordances: [
        {
          kind: 'scheduler_pause_job' as const,
          label: 'Pause',
          jobId: 'job-1',
        },
      ],
    };
    const currentIdentity = channel.progressCardIdentity(
      'dc:channel-1',
      progressOptions,
    );

    await expect(
      channel.sendProgressUpdate('dc:channel-1', '', progressOptions),
    ).resolves.toBe(true);
    await expect(
      channel.sendProgressUpdate('dc:channel-1', 'I hit an issue.', {
        generation: 1,
        done: true,
        progressCardIdentity: currentIdentity,
      }),
    ).resolves.toBe(false);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://discord.com/api/v10/channels/channel-1/messages',
    );
    fetchMock.mockRestore();
  });

  it('keeps a terminal replace-only after the initial card POST rejects ambiguously', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('response lost after POST'));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const progressOptions = {
      generation: 1,
      actionOnly: true,
      actionAffordances: [
        {
          kind: 'scheduler_pause_job' as const,
          label: 'Pause',
          jobId: 'job-1',
        },
      ],
    };
    const currentIdentity = channel.progressCardIdentity(
      'dc:channel-1',
      progressOptions,
    );

    await expect(
      channel.sendProgressUpdate('dc:channel-1', '', progressOptions),
    ).rejects.toThrow('response lost after POST');
    await expect(
      channel.sendProgressUpdate('dc:channel-1', 'I hit an issue.', {
        generation: 1,
        done: true,
        progressCardIdentity: currentIdentity,
      }),
    ).resolves.toBe(false);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockRestore();
  });

  it('clears stale Discord progress buttons before replacing with long chunks', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'progress-1' }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({ id: 'progress-2' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'progress-3' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await channel.sendProgressUpdate('dc:channel-1', 'Working', {
      generation: 1,
      actionAffordances: [
        { kind: 'scheduler_pause_job', label: 'Pause', jobId: 'job-1' },
      ],
    });
    await channel.sendProgressUpdate('dc:channel-1', `${'a'.repeat(2000)}b`, {
      generation: 1,
      replaceOnly: true,
      actionAffordances: [
        { kind: 'scheduler_pause_job', label: 'Pause', jobId: 'job-1' },
      ],
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://discord.com/api/v10/channels/channel-1/messages/progress-1',
      expect.objectContaining({ method: 'PATCH' }),
    );
    const clearBody = JSON.parse(
      String(fetchMock.mock.calls[1]?.[1]?.body || '{}'),
    );
    expect(clearBody).toMatchObject({
      content: 'Continued below.',
      components: [],
    });
    fetchMock.mockRestore();
  });

  it('streams Discord output by editing one active message at the provider interval', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'stream-1' }))
      .mockResolvedValue(new Response('{}', { status: 200 }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    try {
      await expect(
        channel.sendStreamingChunk('dc:channel-1', 'Hello'),
      ).resolves.toEqual({ externalMessageIds: ['stream-1'] });
      await expect(
        channel.sendStreamingChunk('dc:channel-1', ' world'),
      ).resolves.toEqual({ externalMessageIds: ['stream-1'] });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1200);
      await channel.sendStreamingChunk('dc:channel-1', '!');
      await channel.sendStreamingChunk('dc:channel-1', '', { done: true });

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        'https://discord.com/api/v10/channels/channel-1/messages',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        'https://discord.com/api/v10/channels/channel-1/messages/stream-1',
        expect.objectContaining({ method: 'PATCH' }),
      );
      const finalBody = JSON.parse(
        String(fetchMock.mock.calls[2]?.[1]?.body || '{}'),
      );
      expect(finalBody).toEqual(
        expect.objectContaining({
          content: 'Hello world!',
          components: [],
        }),
      );
    } finally {
      vi.useRealTimers();
      fetchMock.mockRestore();
    }
  });

  it('resets only the targeted Discord thread stream', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'stream-a' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'stream-b' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'stream-a-2' }))
      .mockResolvedValue(new Response('{}', { status: 200 }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    try {
      await channel.sendStreamingChunk('dc:channel-1', 'A', {
        threadId: 'thread-a',
      });
      await channel.sendStreamingChunk('dc:channel-1', 'B', {
        threadId: 'thread-b',
      });

      channel.resetStreaming('dc:channel-1', { threadId: 'thread-a' });
      await vi.advanceTimersByTimeAsync(1200);
      await channel.sendStreamingChunk('dc:channel-1', 'A2', {
        threadId: 'thread-a',
      });
      await channel.sendStreamingChunk('dc:channel-1', 'B2', {
        threadId: 'thread-b',
      });

      expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
        'https://discord.com/api/v10/channels/thread-a/messages',
        'https://discord.com/api/v10/channels/thread-b/messages',
        'https://discord.com/api/v10/channels/thread-a/messages',
        'https://discord.com/api/v10/channels/thread-b/messages/stream-b',
      ]);
    } finally {
      vi.useRealTimers();
      fetchMock.mockRestore();
    }
  });

  it('does not restore a targeted Discord stream after an in-flight send', async () => {
    let resolveFirstSend!: (response: Response) => void;
    const firstSend = new Promise<Response>((resolve) => {
      resolveFirstSend = resolve;
    });
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async () => firstSend)
      .mockImplementation(async () => jsonResponse({ id: 'stream-new' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const inFlight = channel.sendStreamingChunk('dc:channel-1', 'old', {
      threadId: 'thread-a',
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    channel.resetStreaming('dc:channel-1', { threadId: 'thread-a' });
    resolveFirstSend(jsonResponse({ id: 'stream-old' }));
    await expect(inFlight).resolves.toEqual({
      externalMessageIds: ['stream-old'],
    });

    await channel.sendStreamingChunk('dc:channel-1', 'new', {
      threadId: 'thread-a',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      'https://discord.com/api/v10/channels/thread-a/messages',
      'https://discord.com/api/v10/channels/thread-a/messages',
    ]);
  });

  it('stops Discord overflow sends when the stream resets between parts', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => {
        if (fetchMock.mock.calls.length === 2)
          channel.resetStreaming('dc:channel-1');
        return jsonResponse({ id: `stream-${fetchMock.mock.calls.length}` });
      });
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await expect(
      channel.sendStreamingChunk('dc:channel-1', 'a'.repeat(8000), {
        done: true,
      }),
    ).resolves.toEqual({ externalMessageIds: ['stream-1', 'stream-2'] });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      'https://discord.com/api/v10/channels/channel-1/messages',
      'https://discord.com/api/v10/channels/channel-1/messages',
    ]);
  });

  it.each([-1, 0, 1])(
    'retains Discord stream receipts when part %i fails (-1 is the final edit)',
    async (failedPart) => {
      const deliveredOverflow = Math.max(0, failedPart);
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(jsonResponse({ id: 'stream-1' }));
      if (failedPart >= 0)
        fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
      if (deliveredOverflow)
        fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'overflow-1' }));
      fetchMock.mockResolvedValueOnce(new Response('{}', { status: 500 }));
      const channel = new DiscordChannel('bot-token', 'app-id', opts());

      await expect(
        channel.sendStreamingChunk('dc:channel-1', 'a'.repeat(4001)),
      ).resolves.toEqual({ externalMessageIds: ['stream-1'] });
      await expect(
        channel.sendStreamingChunk('dc:channel-1', '', { done: true }),
      ).rejects.toMatchObject({
        partialMessageDelivery: true,
        deliveredChunks: 1 + deliveredOverflow,
        externalMessageIds: deliveredOverflow
          ? ['stream-1', 'overflow-1']
          : ['stream-1'],
        ...(failedPart >= 0
          ? {
              retryTail: {
                canonicalText: 'a'.repeat(deliveredOverflow ? 1 : 2001),
              },
            }
          : {}),
      });

      expect(fetchMock).toHaveBeenCalledTimes(2 + Math.max(0, failedPart + 1));
      fetchMock.mockRestore();
    },
  );

  it('retries Discord REST calls after rate-limit headers', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response('{}', {
          status: 429,
          headers: { 'x-ratelimit-reset-after': '0.001' },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    try {
      const sendPromise = channel.sendMessage('dc:channel-1', 'Working');
      await Promise.resolve();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);

      await expect(sendPromise).resolves.toMatchObject({
        externalMessageId: 'message-1',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      fetchMock.mockRestore();
    }
  });

  it('identifies on gateway hello and routes message create events', async () => {
    let socket!: FakeWebSocket;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ url: 'wss://gateway.discord.test' }),
    );
    const onMessage = vi.fn();
    const onChatMetadata = vi.fn();
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ onMessage, onChatMetadata }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });
    socket.receive({
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: {
        id: 'message-2',
        channel_id: 'channel-1',
        content: 'hello',
        timestamp: '2026-06-22T00:00:00.000Z',
        author: { id: 'user-1', username: 'Ravi' },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(JSON.parse(socket.sent[1] || '{}')).toMatchObject({
      op: 2,
      d: {
        token: 'bot-token',
        intents: 37377,
      },
    });
    expect(onChatMetadata).toHaveBeenCalledWith(
      'dc:channel-1',
      '2026-06-22T00:00:00.000Z',
      undefined,
      'discord',
      true,
    );
    expect(onMessage).toHaveBeenCalledWith(
      'dc:channel-1',
      expect.objectContaining({
        provider: 'discord',
        sender: 'user-1',
        sender_name: 'Ravi',
        content: 'hello',
      }),
    );
    await channel.disconnect();
    vi.restoreAllMocks();
  });

  it('covers the registered Discord paired-message shape at the adapter seam', async () => {
    let socket!: FakeWebSocket;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ url: 'wss://gateway.discord.test' }),
    );
    const onMessage = vi.fn();
    const onChatMetadata = vi.fn();
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({
        providerAccountId: 'discord_default',
        conversationRoutes: () => ({
          'dc:channel-1': {
            name: 'Discord Latency',
            folder: 'main_agent',
            trigger: '@Main',
            added_at: '2026-07-29T00:00:00.000Z',
            providerAccountId: 'discord_default',
          },
        }),
        onMessage,
        onChatMetadata,
      }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });
    socket.receive({
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: {
        id: 'message-2',
        channel_id: 'channel-1',
        content: 'hello',
        timestamp: '2026-07-29T00:00:00.000Z',
        author: { id: 'user-1', username: 'Ravi' },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onChatMetadata).not.toHaveBeenCalled();
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage).toHaveBeenCalledWith(
      'dc:channel-1',
      expect.objectContaining({
        name: 'Discord Latency',
        isGroup: true,
      }),
    );
    await channel.disconnect();
    vi.restoreAllMocks();
  });

  it('routes live Discord attachment-only messages with metadata only', async () => {
    let socket!: FakeWebSocket;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ url: 'wss://gateway.discord.test' }),
    );
    const onMessage = vi.fn();
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ onMessage }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });
    socket.receive({
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: {
        id: 'message-2',
        channel_id: 'channel-1',
        content: '',
        timestamp: '2026-06-22T00:00:00.000Z',
        author: { id: 'user-1', username: 'Ravi' },
        attachments: [
          {
            id: 'attachment-image',
            filename: 'screen.png',
            content_type: 'image/png',
            size: 4096,
            url: 'https://cdn.discordapp.com/attachments/private/image',
          },
          {
            id: 'attachment-file',
            filename: 'report.pdf',
            content_type: 'application/pdf',
            size: 8192,
            url: 'https://cdn.discordapp.com/attachments/private/file',
          },
          {
            id: 'attachment-voice',
            filename: 'voice-message.ogg',
            content_type: 'audio/ogg',
            size: 2048,
            url: 'https://cdn.discordapp.com/attachments/private/voice',
          },
          {
            id: 'attachment-ephemeral',
            filename: 'secret.txt',
            content_type: 'text/plain',
            size: 12,
            url: 'https://cdn.discordapp.com/attachments/private/ephemeral',
            ephemeral: true,
          },
        ],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onMessage).toHaveBeenCalledWith(
      'dc:channel-1',
      expect.objectContaining({
        content: '',
        attachments: [
          {
            id: 'discord-attachment:attachment-image',
            kind: 'image',
            contentType: 'image/png',
            sizeBytes: 4096,
            externalId: 'attachment-image',
            file_name: 'screen.png',
            provider_fetch: {
              provider: 'discord',
              kind: 'attachment_id',
              id: 'attachment-image',
              channelId: 'channel-1',
              messageId: 'message-2',
            },
          },
          {
            id: 'discord-attachment:attachment-file',
            kind: 'file',
            contentType: 'application/pdf',
            sizeBytes: 8192,
            externalId: 'attachment-file',
            file_name: 'report.pdf',
            provider_fetch: {
              provider: 'discord',
              kind: 'attachment_id',
              id: 'attachment-file',
              channelId: 'channel-1',
              messageId: 'message-2',
            },
          },
          {
            id: 'discord-attachment:attachment-voice',
            kind: 'audio',
            contentType: 'audio/ogg',
            sizeBytes: 2048,
            externalId: 'attachment-voice',
            file_name: 'voice-message.ogg',
            provider_fetch: {
              provider: 'discord',
              kind: 'attachment_id',
              id: 'attachment-voice',
              channelId: 'channel-1',
              messageId: 'message-2',
            },
          },
        ],
      }),
    );
    const delivered = onMessage.mock.calls[0]?.[1];
    expect(delivered.attachments).toHaveLength(3);
    expect(delivered.attachments[0]).not.toHaveProperty('url');
    await channel.disconnect();
    vi.restoreAllMocks();
  });

  it('folds all human-readable Discord embed text under a UTF-8 byte cap', () => {
    const content = discordMessageContent({
      content: 'Body',
      embeds: [
        {
          title: 'Title',
          description: 'Description',
          url: 'https://example.com',
          fields: [{ name: 'Field name', value: 'Field value' }],
          author: { name: 'Author name' },
          footer: { text: 'Footer text' },
          image: { description: 'Image description' },
          thumbnail: { description: 'Thumbnail description' },
          video: { description: `Video description ${'🙂'.repeat(2000)}` },
        },
      ],
    });
    const foldedEmbed = content.slice(content.indexOf('\n\n') + 2);

    expect(content).toContain('Body');
    expect(content).toContain('Title: Title');
    expect(content).toContain('Description: Description');
    expect(content).toContain('URL: https://example.com');
    expect(content).toContain('Field: Field name');
    expect(content).toContain('Value: Field value');
    expect(content).toContain('Author: Author name');
    expect(content).toContain('Footer: Footer text');
    expect(content).toContain('Image: Image description');
    expect(content).toContain('Thumbnail: Thumbnail description');
    expect(content).toContain('Video: Video description');
    expect(Buffer.byteLength(foldedEmbed, 'utf8')).toBeLessThanOrEqual(6000);
    expect(foldedEmbed).toContain('...[truncated]');
  });

  it('admits the route before attachment network I/O or materialization', async () => {
    let socket!: FakeWebSocket;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      );
    const ensureMessageRoute = vi.fn(async () => false);
    const materializeProviderAttachment = vi.fn();
    const onMessage = vi.fn();
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({
        ensureMessageRoute,
        materializeProviderAttachment,
        onMessage,
      }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });
    socket.receive({
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: {
        id: 'message-unconfigured',
        channel_id: 'channel-1',
        author: { id: 'user-1' },
        attachments: [
          {
            id: 'attachment-1',
            filename: 'private.txt',
            url: 'https://cdn.discordapp.com/attachments/private/file',
          },
        ],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(ensureMessageRoute).toHaveBeenCalledOnce();
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).startsWith('https://cdn.discordapp.com/'),
      ),
    ).toHaveLength(0);
    expect(materializeProviderAttachment).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
    await channel.disconnect();
  });

  it('keeps partial live capture metadata and reclaims captures after delivery rejection', async () => {
    let socket!: FakeWebSocket;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/gateway/bot')) {
        return jsonResponse({ url: 'wss://gateway.discord.test' });
      }
      if (url.endsWith('/channels/channel-1')) {
        return jsonResponse({ id: 'channel-1', type: 0 });
      }
      if (url.endsWith('/success')) return new Response('captured bytes');
      return new Response('unreachable', { status: 403 });
    });
    const reclaim = vi.fn(async () => undefined);
    const materializeProviderAttachment = vi.fn(async () => ({
      storageRef: 'provider-attachments/captured.txt',
      reclaim,
    }));
    const onMessage = vi.fn(async () => {
      throw new Error('persistence rejected');
    });
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({
        ensureMessageRoute: vi.fn(async () => true),
        materializeProviderAttachment,
        onMessage,
      }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });
    socket.receive({
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: {
        id: 'message-2',
        channel_id: 'channel-1',
        author: { id: 'user-1' },
        attachments: [
          {
            id: 'success',
            filename: 'captured.txt',
            url: 'https://cdn.discordapp.com/attachments/private/success',
          },
          {
            id: 'failed',
            filename: 'failed.txt',
            url: 'https://cdn.discordapp.com/attachments/private/failed',
          },
        ],
      },
    });

    await vi.waitFor(() => expect(reclaim).toHaveBeenCalledOnce());
    expect(onMessage).toHaveBeenCalledWith(
      'dc:channel-1',
      expect.objectContaining({
        attachments: [
          expect.objectContaining({
            externalId: 'success',
            storageRef: 'provider-attachments/captured.txt',
          }),
          expect.objectContaining({ externalId: 'failed' }),
        ],
      }),
    );
    expect(onMessage.mock.calls[0]?.[1].attachments?.[1]).not.toHaveProperty(
      'storageRef',
    );
    await channel.disconnect();
  });

  it('bounds a stalled live CDN body while persisting metadata and capturing its sibling', async () => {
    let socket!: FakeWebSocket;
    let stalledSignal: AbortSignal | undefined;
    const stalledCancel = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/gateway/bot')) {
        return jsonResponse({ url: 'wss://gateway.discord.test' });
      }
      if (url.endsWith('/channels/channel-1')) {
        return jsonResponse({ id: 'channel-1', type: 0 });
      }
      if (url.endsWith('/stalled')) {
        stalledSignal = init?.signal ?? undefined;
        return new Response(
          new ReadableStream<Uint8Array>({ pull() {}, cancel: stalledCancel }),
        );
      }
      return new Response('sibling bytes');
    });
    const materializeProviderAttachment = vi.fn(
      async ({ fileName, content }) => {
        let bytes = 0;
        for (;;) {
          const chunk = await content.read();
          if (chunk.done) break;
          bytes += chunk.value?.byteLength ?? 0;
        }
        if (bytes === 0) throw new Error('empty aborted capture');
        return {
          storageRef: `provider-attachments/${fileName}`,
          reclaim: vi.fn(async () => undefined),
        };
      },
    );
    const onMessage = vi.fn(async () => 'stored' as const);
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({
        ensureMessageRoute: vi.fn(async () => true),
        materializeProviderAttachment,
        onMessage,
      }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });
    vi.useFakeTimers();
    socket.receive({
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: {
        id: 'message-stalled-live-file',
        channel_id: 'channel-1',
        author: { id: 'user-1' },
        attachments: [
          {
            id: 'stalled',
            filename: 'stalled.txt',
            url: 'https://cdn.discordapp.com/attachments/private/stalled',
          },
          {
            id: 'sibling',
            filename: 'sibling.txt',
            url: 'https://cdn.discordapp.com/attachments/private/sibling',
          },
        ],
      },
    });

    await vi.advanceTimersByTimeAsync(DISCORD_LIVE_ATTACHMENT_DEADLINE_MS);
    await vi.advanceTimersByTimeAsync(0);

    expect(stalledSignal?.aborted).toBe(true);
    expect(stalledCancel).toHaveBeenCalledOnce();
    expect(onMessage).toHaveBeenCalledWith(
      'dc:channel-1',
      expect.objectContaining({
        attachments: [
          expect.objectContaining({ externalId: 'stalled' }),
          expect.objectContaining({
            externalId: 'sibling',
            storageRef: 'provider-attachments/sibling.txt',
          }),
        ],
      }),
    );
    expect(onMessage.mock.calls[0]?.[1].attachments?.[0]).not.toHaveProperty(
      'storageRef',
    );
    await channel.disconnect();
  });

  it.each([
    ['stored', 0],
    ['dropped', 1],
    [new InboundMessageDeliveryError([new Error('target rejected')], true), 0],
  ] as const)(
    '%s delivery acknowledgment controls live attachment ownership',
    async (deliveryResult, expectedReclaims) => {
      let socket!: FakeWebSocket;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
        String(input).endsWith('/gateway/bot')
          ? jsonResponse({ url: 'wss://gateway.discord.test' })
          : String(input).endsWith('/channels/channel-1')
            ? jsonResponse({ id: 'channel-1', type: 0 })
            : new Response('captured bytes'),
      );
      const reclaim = vi.fn(async () => undefined);
      const channel = new DiscordChannel(
        'bot-token',
        'app-id',
        opts({
          ensureMessageRoute: vi.fn(async () => true),
          materializeProviderAttachment: vi.fn(async () => ({
            storageRef: 'provider-attachments/captured.txt',
            reclaim,
          })),
          onMessage: vi.fn(async () => {
            if (deliveryResult instanceof Error) throw deliveryResult;
            return deliveryResult;
          }),
        }),
        (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      );

      await channel.connect();
      socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
      socket.receive({
        op: 0,
        t: 'READY',
        s: 1,
        d: { user: { id: 'bot-1' } },
      });
      socket.receive({
        op: 0,
        t: 'MESSAGE_CREATE',
        s: 2,
        d: {
          id: `message-${deliveryResult}`,
          channel_id: 'channel-1',
          author: { id: 'user-1' },
          attachments: [
            {
              id: 'attachment-1',
              filename: 'captured.txt',
              url: 'https://cdn.discordapp.com/attachments/private/file',
            },
          ],
        },
      });

      if (expectedReclaims > 0) {
        await vi.waitFor(() =>
          expect(reclaim).toHaveBeenCalledTimes(expectedReclaims),
        );
      } else {
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(reclaim).not.toHaveBeenCalled();
      }
      await channel.disconnect();
    },
  );

  it('drops live ephemeral Discord messages before metadata or message ingress', async () => {
    let socket!: FakeWebSocket;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ url: 'wss://gateway.discord.test' }),
    );
    const onMessage = vi.fn();
    const onChatMetadata = vi.fn();
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ onMessage, onChatMetadata }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });
    socket.receive({
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: {
        id: 'ephemeral-message',
        channel_id: 'channel-1',
        flags: 64,
        content: 'secret text',
        author: { id: 'user-1', username: 'Ravi' },
        attachments: [
          {
            id: 'secret-file',
            filename: 'secret.txt',
            url: 'https://cdn.discordapp.com/attachments/private/secret',
          },
        ],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onChatMetadata).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
    await channel.disconnect();
  });

  it('does not distrust history coverage when Discord attachment capture is unreachable', async () => {
    const distrustHistoryCoverage = vi.fn();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ code: 50001 }), { status: 403 }),
      );
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({
        providerAccountId: 'discord-default',
        distrustHistoryCoverage,
      }),
    );

    await expect(
      channel.fetchHistoricalAttachment({
        conversationJid: 'dc:channel-1',
        identity: {
          provider: 'discord',
          kind: 'attachment_id',
          id: 'attachment-1',
          channelId: 'channel-1',
          messageId: 'message-1',
        },
      }),
    ).resolves.toEqual({ status: 'unreachable', reason: 'auth' });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages/message-1',
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: 'Bot bot-token' }),
      }),
    );
    expect(distrustHistoryCoverage).not.toHaveBeenCalled();
  });

  it('normalizes Discord thread channel events to the parent conversation', async () => {
    let socket!: FakeWebSocket;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url === 'https://discord.com/api/v10/gateway/bot') {
          return jsonResponse({ url: 'wss://gateway.discord.test' });
        }
        if (url === 'https://discord.com/api/v10/channels/thread-1') {
          return jsonResponse({
            id: 'thread-1',
            type: 11,
            parent_id: 'parent-1',
          });
        }
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages/message-2/reactions/%F0%9F%91%80/@me'
        ) {
          return jsonResponse({});
        }
        return new Response('{}', { status: 404 });
      });
    const onMessage = vi.fn(
      async (
        jid: string,
        message: { external_message_id?: string; id: string },
      ) => {
        await channel.addReaction(
          jid,
          message.external_message_id || message.id,
          'seen',
        );
      },
    );
    const onChatMetadata = vi.fn();
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ onMessage, onChatMetadata }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });
    socket.receive({
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: {
        id: 'message-2',
        channel_id: 'thread-1',
        content: 'thread reply',
        timestamp: '2026-06-22T00:00:00.000Z',
        author: { id: 'user-1', username: 'Ravi' },
        attachments: [
          {
            id: 'thread-attachment',
            filename: 'thread.txt',
            url: 'https://cdn.discordapp.com/attachments/private/thread',
          },
        ],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onChatMetadata).toHaveBeenCalledWith(
      'dc:parent-1',
      '2026-06-22T00:00:00.000Z',
      undefined,
      'discord',
      true,
    );
    expect(onMessage).toHaveBeenCalledWith(
      'dc:parent-1',
      expect.objectContaining({
        chat_jid: 'dc:parent-1',
        thread_id: 'thread-1',
        external_message_id: 'message-2',
        attachments: [
          expect.objectContaining({
            provider_fetch: expect.objectContaining({
              id: 'thread-attachment',
              channelId: 'thread-1',
              messageId: 'message-2',
              parentChannelId: 'parent-1',
            }),
          }),
        ],
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/thread-1/messages/message-2/reactions/%F0%9F%91%80/@me',
      expect.objectContaining({ method: 'PUT' }),
    );
    await channel.disconnect();
    vi.restoreAllMocks();
  });

  it.each([
    { name: 'a brief outage', failedLookups: 1, deliveredTo: 'dc:parent-1' },
    { name: 'a lasting outage', failedLookups: 99, deliveredTo: null },
  ])(
    'routes a Discord thread message only to its parent conversation through $name of the parent lookup',
    async ({ failedLookups, deliveredTo }) => {
      let socket!: FakeWebSocket;
      let lookups = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url === 'https://discord.com/api/v10/gateway/bot') {
          return jsonResponse({ url: 'wss://gateway.discord.test' });
        }
        if (url === 'https://discord.com/api/v10/channels/thread-1') {
          lookups += 1;
          return lookups <= failedLookups
            ? new Response('{}', { status: 503 })
            : jsonResponse({ id: 'thread-1', type: 11, parent_id: 'parent-1' });
        }
        return new Response('{}', { status: 404 });
      });
      const onMessage = vi.fn(async () => 'stored' as const);
      const distrustHistoryCoverage = vi.fn();
      const channel = new DiscordChannel(
        'bot-token',
        'app-id',
        opts({
          onMessage,
          distrustHistoryCoverage,
          providerAccountId: 'discord-account',
        }),
        (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      );

      await channel.connect();
      socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
      socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });
      socket.receive({
        op: 0,
        t: 'MESSAGE_CREATE',
        s: 2,
        d: {
          id: 'message-2',
          channel_id: 'thread-1',
          content: 'thread reply',
          timestamp: '2026-06-22T00:00:00.000Z',
          author: { id: 'user-1', username: 'Ravi' },
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));

      if (deliveredTo) {
        expect(onMessage).toHaveBeenCalledWith(
          deliveredTo,
          expect.objectContaining({ thread_id: 'thread-1' }),
        );
        expect(distrustHistoryCoverage).not.toHaveBeenCalled();
      } else {
        expect(onMessage).not.toHaveBeenCalled();
        expect(distrustHistoryCoverage).toHaveBeenCalledWith([
          'discord-account',
        ]);
      }
      await channel.disconnect();
      vi.restoreAllMocks();
    },
  );

  it('retains Discord thread message channel ids used after the cache TTL', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(0);
    let socket!: FakeWebSocket;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url === 'https://discord.com/api/v10/gateway/bot') {
          return jsonResponse({ url: 'wss://gateway.discord.test' });
        }
        if (url === 'https://discord.com/api/v10/channels/thread-1') {
          return jsonResponse({
            id: 'thread-1',
            type: 11,
            parent_id: 'parent-1',
          });
        }
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages/message-2/reactions/%F0%9F%91%80/@me'
        ) {
          return jsonResponse({});
        }
        return new Response('{}', { status: 404 });
      });
    const channel = new DiscordChannel('bot-token', 'app-id', opts(), (url) => {
      socket = new FakeWebSocket(url);
      return socket;
    });

    await channel.connect();
    socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });
    socket.receive({
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: {
        id: 'message-2',
        channel_id: 'thread-1',
        content: 'thread reply',
        timestamp: '2026-06-22T00:00:00.000Z',
        author: { id: 'user-1', username: 'Ravi' },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    nowSpy.mockReturnValue(11 * 60 * 1000);
    const target = channel.liveUx.canonicalTarget({
      operation: 'reaction',
      jid: 'dc:parent-1',
      messageRef: 'message-2',
      emoji: 'seen',
    });
    await channel.addReaction('dc:parent-1', 'message-2', 'seen', {
      resolvedTarget: target.resolvedTarget,
    });

    expect(fetchMock).not.toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/parent-1/messages/message-2/reactions/%F0%9F%91%80/@me',
      expect.anything(),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/thread-1/messages/message-2/reactions/%F0%9F%91%80/@me',
      expect.objectContaining({ method: 'PUT' }),
    );
    await channel.disconnect();
  });

  it('completes a plain-channel reaction flip after the cache TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({}));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const messageChannelIds = Reflect.get(channel, 'messageChannelIds') as {
      remember(jid: string, messageRef: string, channelId: string): void;
    };
    messageChannelIds.remember('dc:channel-1', 'message-1', 'channel-1');
    const lifecycle = createLiveReactionLifecycle({
      addReaction: channel.addReaction.bind(channel),
      removeReaction: channel.removeReaction.bind(channel),
      removalMode: 'exact',
    });

    await lifecycle.onFirstProgress({
      jid: 'dc:channel-1',
      messageRef: 'message-1',
    });
    vi.setSystemTime(11 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(5_000);
    await lifecycle.onTerminal();

    expect(
      fetchMock.mock.calls.map(([url, init]) => [
        String(url),
        (init as RequestInit | undefined)?.method,
      ]),
    ).toEqual([
      [
        'https://discord.com/api/v10/channels/channel-1/messages/message-1/reactions/%F0%9F%91%80/@me',
        'PUT',
      ],
      [
        'https://discord.com/api/v10/channels/channel-1/messages/message-1/reactions/%F0%9F%91%80/@me',
        'DELETE',
      ],
      [
        'https://discord.com/api/v10/channels/channel-1/messages/message-1/reactions/%E2%8F%B3/@me',
        'PUT',
      ],
      [
        'https://discord.com/api/v10/channels/channel-1/messages/message-1/reactions/%E2%8F%B3/@me',
        'DELETE',
      ],
      [
        'https://discord.com/api/v10/channels/channel-1/messages/message-1/reactions/%F0%9F%91%80/@me',
        'PUT',
      ],
    ]);
  });

  it('keeps a thread reaction flip in its thread after the cache TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({}));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const messageChannelIds = Reflect.get(channel, 'messageChannelIds') as {
      remember(jid: string, messageRef: string, channelId: string): void;
    };
    messageChannelIds.remember('dc:parent-1', 'message-1', 'thread-1');
    const lifecycle = createLiveReactionLifecycle({
      addReaction: channel.addReaction.bind(channel),
      removeReaction: channel.removeReaction.bind(channel),
      removalMode: 'exact',
      options: { threadId: 'thread-1' },
    });

    await lifecycle.onFirstProgress({
      jid: 'dc:parent-1',
      messageRef: 'message-1',
    });
    vi.setSystemTime(11 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(5_000);
    await lifecycle.onTerminal();

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(
      fetchMock.mock.calls.every(([url]) =>
        String(url).includes('/channels/thread-1/'),
      ),
    ).toBe(true);
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes('/channels/parent-1/'),
      ),
    ).toBe(false);
  });

  it('hydrates Discord attachment-only messages with provider metadata only', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (
          url ===
          'https://discord.com/api/v10/channels/channel-1/messages?limit=3&before=message-4'
        ) {
          return jsonResponse([
            {
              id: 'message-3',
              channel_id: 'channel-1',
              content: '',
              timestamp: '2026-06-22T00:00:03.000Z',
              author: { id: 'user-2', username: 'Maya' },
              attachments: [
                {
                  id: 'att-image',
                  filename: 'screen.png',
                  content_type: 'image/png',
                  size: 4096,
                  url: 'https://cdn.discordapp.com/attachments/private/image',
                },
              ],
            },
            {
              id: 'message-2',
              channel_id: 'channel-1',
              content: 'report attached',
              timestamp: '2026-06-22T00:00:02.000Z',
              author: { id: 'user-1', username: 'Ravi' },
              attachments: [
                {
                  id: 'att-file',
                  filename: 'report.pdf',
                  content_type: 'application/pdf',
                  size: 8192,
                  url: 'https://cdn.discordapp.com/attachments/private/file',
                },
              ],
            },
            {
              id: 'message-1',
              channel_id: 'channel-1',
              content: '',
              timestamp: '2026-06-22T00:00:01.000Z',
              author: { id: 'user-3', username: 'Isha' },
            },
          ]);
        }
        if (url === 'https://discord.com/api/v10/channels/channel-1') {
          return jsonResponse({ id: 'channel-1', type: 0 });
        }
        return new Response('{}', { status: 404 });
      });
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const result = await channel.hydrateConversationContext({
      conversationJid: 'dc:channel-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:00:04.000Z',
        external_message_id: 'message-4',
      },
      limits: { channelMessages: 3, threadMessages: 50 },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.messages).toEqual([
      expect.objectContaining({
        external_message_id: 'message-2',
        content: 'report attached',
        attachments: [
          expect.objectContaining({
            kind: 'file',
            contentType: 'application/pdf',
            sizeBytes: 8192,
            externalId: 'att-file',
            file_name: 'report.pdf',
            provider_fetch: {
              provider: 'discord',
              kind: 'attachment_id',
              id: 'att-file',
              channelId: 'channel-1',
              messageId: 'message-2',
            },
          }),
        ],
      }),
      expect.objectContaining({
        external_message_id: 'message-3',
        content: '',
        attachments: [
          expect.objectContaining({
            kind: 'image',
            contentType: 'image/png',
            sizeBytes: 4096,
            externalId: 'att-image',
            file_name: 'screen.png',
            provider_fetch: {
              provider: 'discord',
              kind: 'attachment_id',
              id: 'att-image',
              channelId: 'channel-1',
              messageId: 'message-3',
            },
          }),
        ],
      }),
    ]);
    expect(result.coverage).toEqual({
      requestedLatestMessage: {
        externalMessageId: 'message-4',
        timestamp: '2026-06-22T00:00:04.000Z',
      },
      scope: 'channel',
      requests: [
        {
          role: 'channel',
          limit: 3,
          effectiveBounds: { cursor: 'message-4' },
          rawMessageCount: 3,
          pagination: { kind: 'request_bounded' },
        },
      ],
      completeness: { kind: 'request_bounded' },
      deliveredMessageCount: 2,
      threadRoot: 'not_applicable',
    });
    expect(
      result.messages?.map(({ external_message_id, content }) => ({
        external_message_id,
        content,
      })),
    ).toEqual([
      { external_message_id: 'message-2', content: 'report attached' },
      { external_message_id: 'message-3', content: '' },
    ]);
    fetchMock.mockRestore();
  });

  it('drops ephemeral Discord messages and attachments from hydrated context', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/messages?')) {
        return jsonResponse([
          {
            id: 'message-ephemeral',
            channel_id: 'channel-1',
            flags: 64,
            content: 'secret text',
            timestamp: '2026-06-22T00:00:02.000Z',
            author: { id: 'user-1', username: 'Ravi' },
            attachments: [
              {
                id: 'secret-file',
                filename: 'secret.txt',
                url: 'https://cdn.discordapp.com/attachments/private/secret',
              },
            ],
          },
          {
            id: 'message-durable',
            channel_id: 'channel-1',
            content: 'durable text',
            timestamp: '2026-06-22T00:00:01.000Z',
            author: { id: 'user-2', username: 'Maya' },
            attachments: [
              {
                id: 'durable-file',
                filename: 'durable.txt',
                url: 'https://cdn.discordapp.com/attachments/private/durable',
              },
              {
                id: 'ephemeral-file',
                filename: 'ephemeral.txt',
                url: 'https://cdn.discordapp.com/attachments/private/ephemeral',
                ephemeral: true,
              },
            ],
          },
        ]);
      }
      if (url === 'https://discord.com/api/v10/channels/channel-1') {
        return jsonResponse({ id: 'channel-1', type: 0 });
      }
      return new Response('{}', { status: 404 });
    });
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const result = await channel.hydrateConversationContext({
      conversationJid: 'dc:channel-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:00:03.000Z',
        external_message_id: 'message-3',
      },
      limits: { channelMessages: 3, threadMessages: 50 },
    });

    expect(result.messages).toEqual([
      expect.objectContaining({
        external_message_id: 'message-durable',
        content: 'durable text',
        attachments: [expect.objectContaining({ externalId: 'durable-file' })],
      }),
    ]);
    expect(result.coverage).toEqual(
      expect.objectContaining({ deliveredMessageCount: 1 }),
    );
  });

  it('only marks configured Discord self bot history as bot messages', async () => {
    let socket!: FakeWebSocket;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url === 'https://discord.com/api/v10/gateway/bot') {
          return jsonResponse({ url: 'wss://gateway.discord.test' });
        }
        if (
          url ===
          'https://discord.com/api/v10/channels/channel-1/messages?limit=2&before=message-3'
        ) {
          return jsonResponse([
            {
              id: 'message-2',
              channel_id: 'channel-1',
              content: 'Gantry summary',
              timestamp: '2026-06-22T00:00:02.000Z',
              author: { id: 'bot-1', username: 'Gantry', bot: true },
            },
            {
              id: 'message-1',
              channel_id: 'channel-1',
              content: 'deploy finished',
              timestamp: '2026-06-22T00:00:01.000Z',
              author: { id: 'bot-2', username: 'BuildBot', bot: true },
            },
          ]);
        }
        if (url === 'https://discord.com/api/v10/channels/channel-1') {
          return jsonResponse({ id: 'channel-1', type: 0 });
        }
        return new Response('{}', { status: 404 });
      });
    const channel = new DiscordChannel('bot-token', 'app-id', opts(), (url) => {
      socket = new FakeWebSocket(url);
      return socket;
    });
    await channel.connect();
    socket.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    socket.receive({ op: 0, t: 'READY', s: 1, d: { user: { id: 'bot-1' } } });

    const result = await channel.hydrateConversationContext({
      conversationJid: 'dc:channel-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:00:03.000Z',
        external_message_id: 'message-3',
      },
      limits: { channelMessages: 2, threadMessages: 50 },
    });

    expect(result.messages).toEqual([
      expect.objectContaining({
        sender: 'bot-2',
        content: 'deploy finished',
        is_from_me: false,
        is_bot_message: false,
      }),
      expect.objectContaining({
        sender: 'bot-1',
        content: 'Gantry summary',
        is_from_me: true,
        is_bot_message: true,
        delivery_status: 'sent',
      }),
    ]);
    await channel.disconnect();
    fetchMock.mockRestore();
  });

  it('hydrates Discord thread messages through REST and keeps parent conversation ids', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse([
          {
            id: 'message-2',
            channel_id: 'thread-1',
            content: 'second',
            timestamp: '2026-06-22T00:00:02.000Z',
            author: { id: 'user-2', username: 'Maya' },
            referenced_message: {
              id: 'message-1',
              content: 'first',
              author: { id: 'user-1', username: 'Ravi' },
            },
          },
          {
            id: 'message-1',
            channel_id: 'thread-1',
            content: 'first',
            timestamp: '2026-06-22T00:00:01.000Z',
            author: { id: 'user-1', username: 'Ravi' },
          },
        ]),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'thread-1',
          channel_id: 'thread-1',
          content: 'thread root',
          timestamp: '2026-06-22T00:00:00.000Z',
          author: { id: 'user-root', username: 'Root' },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ id: 'thread-1', type: 11, parent_id: 'parent-1' }),
      );
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const result = await channel.hydrateConversationContext({
      conversationJid: 'dc:parent-1',
      threadId: 'thread-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:00:03.000Z',
        external_message_id: 'message-3',
        thread_id: 'thread-1',
      },
      limits: { channelMessages: 30, threadMessages: 3 },
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://discord.com/api/v10/channels/thread-1/messages?limit=3&before=message-3',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(result.messages).toEqual([
      expect.objectContaining({
        chat_jid: 'dc:parent-1',
        external_message_id: 'thread-1',
        thread_id: 'thread-1',
      }),
      expect.objectContaining({
        chat_jid: 'dc:parent-1',
        external_message_id: 'message-1',
        thread_id: 'thread-1',
      }),
      expect.objectContaining({
        chat_jid: 'dc:parent-1',
        external_message_id: 'message-2',
        thread_id: 'thread-1',
        reply_to_message_id: 'message-1',
      }),
    ]);
    fetchMock.mockRestore();
  });

  it('hydrates a Discord thread root message when the latest page does not include it', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages?limit=3&before=message-10'
        ) {
          return jsonResponse([
            {
              id: 'message-9',
              channel_id: 'thread-1',
              content: 'latest',
              timestamp: '2026-06-22T00:00:09.000Z',
              author: { id: 'user-2', username: 'Maya' },
            },
            {
              id: 'message-8',
              channel_id: 'thread-1',
              content: 'recent',
              timestamp: '2026-06-22T00:00:08.000Z',
              author: { id: 'user-3', username: 'Isha' },
            },
            {
              id: 'message-7',
              channel_id: 'thread-1',
              content: 'older but not root',
              timestamp: '2026-06-22T00:00:07.000Z',
              author: { id: 'user-4', username: 'Dev' },
            },
          ]);
        }
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages/thread-1'
        ) {
          return jsonResponse({
            id: 'thread-1',
            channel_id: 'thread-1',
            content: 'thread starter',
            timestamp: '2026-06-22T00:00:01.000Z',
            author: { id: 'user-1', username: 'Ravi' },
          });
        }
        if (url === 'https://discord.com/api/v10/channels/thread-1') {
          return jsonResponse({
            id: 'thread-1',
            type: 11,
            parent_id: 'parent-1',
          });
        }
        return new Response('{}', { status: 404 });
      });
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const result = await channel.hydrateConversationContext({
      conversationJid: 'dc:parent-1',
      threadId: 'thread-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:00:10.000Z',
        external_message_id: 'message-10',
        thread_id: 'thread-1',
      },
      limits: { channelMessages: 30, threadMessages: 3 },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/thread-1/messages/thread-1',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(
      result.messages?.map((message) => message.external_message_id),
    ).toEqual(['thread-1', 'message-8', 'message-9']);
    expect(result.messages).toEqual([
      expect.objectContaining({
        chat_jid: 'dc:parent-1',
        external_message_id: 'thread-1',
        thread_id: 'thread-1',
      }),
      expect.objectContaining({
        chat_jid: 'dc:parent-1',
        external_message_id: 'message-8',
        thread_id: 'thread-1',
      }),
      expect.objectContaining({
        chat_jid: 'dc:parent-1',
        external_message_id: 'message-9',
        thread_id: 'thread-1',
      }),
    ]);
    fetchMock.mockRestore();
  });

  it('hydrates first Discord thread replies when the latest page does not include them', async () => {
    const discordMessage = (id: string, content: string, seconds: number) => ({
      id,
      channel_id: 'thread-1',
      content,
      timestamp: `2026-06-22T00:00:${String(seconds).padStart(2, '0')}.000Z`,
      author: { id: `user-${id}`, username: `User ${id}` },
    });
    const firstReplies = Array.from({ length: 10 }, (_, index) =>
      discordMessage(`message-${index + 2}`, `first ${index + 1}`, index + 2),
    );
    const latestReplies = Array.from({ length: 39 }, (_, index) =>
      discordMessage(
        `message-${index + 61}`,
        `latest ${index + 1}`,
        index + 21,
      ),
    ).reverse();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages?limit=39&before=message-100'
        ) {
          return jsonResponse(latestReplies);
        }
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages/thread-1'
        ) {
          return jsonResponse({
            id: 'thread-1',
            channel_id: 'thread-1',
            content: 'thread starter',
            timestamp: '2026-06-22T00:00:01.000Z',
            author: { id: 'user-1', username: 'Ravi' },
          });
        }
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages?after=thread-1&limit=10'
        ) {
          return jsonResponse(firstReplies);
        }
        if (url === 'https://discord.com/api/v10/channels/thread-1') {
          return jsonResponse({
            id: 'thread-1',
            type: 11,
            parent_id: 'parent-1',
          });
        }
        return new Response('{}', { status: 404 });
      });
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const result = await channel.hydrateConversationContext({
      conversationJid: 'dc:parent-1',
      threadId: 'thread-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:01:40.000Z',
        external_message_id: 'message-100',
        thread_id: 'thread-1',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/thread-1/messages/thread-1',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/thread-1/messages?after=thread-1&limit=10',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/thread-1/messages?limit=39&before=message-100',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(result.messages).toHaveLength(50);
    expect(
      result.messages?.map((message) => message.external_message_id),
    ).toEqual([
      'thread-1',
      ...firstReplies.map((message) => message.id),
      ...latestReplies
        .map((message) => message.id)
        .sort((a, b) => Number(a.slice(8)) - Number(b.slice(8))),
    ]);
    expect(result.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          chat_jid: 'dc:parent-1',
          external_message_id: 'thread-1',
          thread_id: 'thread-1',
        }),
        expect.objectContaining({
          chat_jid: 'dc:parent-1',
          external_message_id: 'message-2',
          thread_id: 'thread-1',
        }),
        expect.objectContaining({
          chat_jid: 'dc:parent-1',
          external_message_id: 'message-99',
          thread_id: 'thread-1',
        }),
      ]),
    );
    expect(result.coverage).toEqual({
      requestedLatestMessage: {
        externalMessageId: 'message-100',
        timestamp: '2026-06-22T00:01:40.000Z',
      },
      scope: 'thread',
      requests: [
        {
          role: 'thread',
          limit: 39,
          effectiveBounds: { cursor: 'message-100' },
          rawMessageCount: 39,
          pagination: { kind: 'request_bounded' },
        },
        {
          role: 'thread_root',
          limit: 1,
          effectiveBounds: {},
          rawMessageCount: 1,
          pagination: { kind: 'request_bounded' },
        },
        {
          role: 'thread_first_replies',
          limit: 10,
          effectiveBounds: { cursor: 'thread-1' },
          rawMessageCount: 10,
          pagination: { kind: 'request_bounded' },
        },
      ],
      completeness: { kind: 'request_bounded' },
      deliveredMessageCount: 50,
      threadRoot: 'included',
    });
    fetchMock.mockRestore();
  });

  it('omits Discord coverage when the first-replies request fails', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages?limit=39&before=message-100'
        ) {
          return jsonResponse([
            {
              id: 'message-99',
              channel_id: 'thread-1',
              content: 'latest reply',
              timestamp: '2026-06-22T00:01:39.000Z',
              author: { id: 'user-2', username: 'Maya' },
            },
          ]);
        }
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages/thread-1'
        ) {
          return jsonResponse({
            id: 'thread-1',
            channel_id: 'thread-1',
            content: 'thread starter',
            timestamp: '2026-06-22T00:00:01.000Z',
            author: { id: 'user-1', username: 'Ravi' },
          });
        }
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages?after=thread-1&limit=10'
        ) {
          return new Response('{}', { status: 500 });
        }
        if (url === 'https://discord.com/api/v10/channels/thread-1') {
          return jsonResponse({
            id: 'thread-1',
            type: 11,
            parent_id: 'parent-1',
          });
        }
        return new Response('{}', { status: 404 });
      });
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const result = await channel.hydrateConversationContext({
      conversationJid: 'dc:parent-1',
      threadId: 'thread-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:01:40.000Z',
        external_message_id: 'message-100',
        thread_id: 'thread-1',
      },
      limits: { channelMessages: 30, threadMessages: 50 },
    });

    expect(
      result.messages?.map((message) => message.external_message_id),
    ).toEqual(['thread-1', 'message-99']);
    expect(result).not.toHaveProperty('coverage');
    fetchMock.mockRestore();
  });

  it('reports missing when the Discord thread root is filtered by normalization', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages?limit=2&before=message-3'
        ) {
          return jsonResponse([
            {
              id: 'message-2',
              channel_id: 'thread-1',
              content: 'kept reply',
              timestamp: '2026-06-22T00:00:02.000Z',
              author: { id: 'user-2', username: 'Maya' },
            },
            {
              id: 'message-empty',
              channel_id: 'thread-1',
              content: '   ',
              timestamp: '2026-06-22T00:00:01.000Z',
              author: { id: 'user-3', username: 'Isha' },
            },
          ]);
        }
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages/thread-1'
        ) {
          return jsonResponse({
            id: 'thread-1',
            channel_id: 'thread-1',
            content: '   ',
            timestamp: '2026-06-22T00:00:00.000Z',
            author: { id: 'user-root', username: 'Root' },
          });
        }
        if (url === 'https://discord.com/api/v10/channels/thread-1') {
          return jsonResponse({
            id: 'thread-1',
            type: 11,
            parent_id: 'parent-1',
          });
        }
        return new Response('{}', { status: 404 });
      });
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const result = await channel.hydrateConversationContext({
      conversationJid: 'dc:parent-1',
      threadId: 'thread-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:00:03.000Z',
        external_message_id: 'message-3',
        thread_id: 'thread-1',
      },
      limits: { channelMessages: 30, threadMessages: 2 },
    });

    expect(result.messages).toEqual([
      expect.objectContaining({ external_message_id: 'message-2' }),
    ]);
    expect(result.coverage).toEqual({
      requestedLatestMessage: {
        externalMessageId: 'message-3',
        timestamp: '2026-06-22T00:00:03.000Z',
      },
      scope: 'thread',
      requests: [
        {
          role: 'thread',
          limit: 2,
          effectiveBounds: { cursor: 'message-3' },
          rawMessageCount: 2,
          pagination: { kind: 'request_bounded' },
        },
        {
          role: 'thread_root',
          limit: 1,
          effectiveBounds: {},
          rawMessageCount: 1,
          pagination: { kind: 'request_bounded' },
        },
      ],
      completeness: { kind: 'request_bounded' },
      deliveredMessageCount: 1,
      threadRoot: 'missing',
    });
    fetchMock.mockRestore();
  });

  it('hydrates Discord thread replies when root fetch fails', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages?limit=2&before=message-3'
        ) {
          return jsonResponse([
            {
              id: 'message-2',
              channel_id: 'thread-1',
              content: 'second',
              timestamp: '2026-06-22T00:00:02.000Z',
              author: { id: 'user-2', username: 'Maya' },
            },
          ]);
        }
        if (
          url ===
          'https://discord.com/api/v10/channels/thread-1/messages/thread-1'
        ) {
          return new Response('{}', { status: 404 });
        }
        if (url === 'https://discord.com/api/v10/channels/thread-1') {
          return jsonResponse({
            id: 'thread-1',
            type: 11,
            parent_id: 'parent-1',
          });
        }
        return new Response('{}', { status: 404 });
      });
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const result = await channel.hydrateConversationContext({
      conversationJid: 'dc:parent-1',
      threadId: 'thread-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:00:03.000Z',
        external_message_id: 'message-3',
        thread_id: 'thread-1',
      },
      limits: { channelMessages: 30, threadMessages: 2 },
    });

    expect(result.attempted).toBe(true);
    expect(result.failed).toBeUndefined();
    expect(result.messages).toEqual([
      expect.objectContaining({
        chat_jid: 'dc:parent-1',
        external_message_id: 'message-2',
        thread_id: 'thread-1',
      }),
    ]);
    expect(result.coverage?.requests).toEqual([
      {
        role: 'thread',
        limit: 2,
        effectiveBounds: { cursor: 'message-3' },
        rawMessageCount: 1,
        pagination: { kind: 'request_bounded' },
      },
      {
        role: 'thread_root',
        limit: 1,
        effectiveBounds: {},
        rawMessageCount: 0,
        pagination: { kind: 'request_bounded' },
      },
    ]);
    expect(result.coverage?.threadRoot).toBe('missing');
    fetchMock.mockRestore();
  });

  it('omits Discord coverage when the history request fails', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 500 }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    const result = await channel.hydrateConversationContext({
      conversationJid: 'dc:channel-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:00:04.000Z',
        external_message_id: 'message-4',
      },
      limits: { channelMessages: 3, threadMessages: 50 },
    });

    expect(result).toEqual({
      providerId: 'discord',
      attempted: true,
      failed: true,
      reason: 'provider_error',
      messages: [],
    });
    expect(result).not.toHaveProperty('coverage');
    fetchMock.mockRestore();
  });

  it('hydrates Discord thread messages against the requested parent when thread lookup fails', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse([
          {
            id: 'message-2',
            channel_id: 'thread-1',
            content: 'second',
            timestamp: '2026-06-22T00:00:02.000Z',
            author: { id: 'user-2', username: 'Maya' },
          },
        ]),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'thread-1',
          channel_id: 'thread-1',
          content: 'thread root',
          timestamp: '2026-06-22T00:00:00.000Z',
          author: { id: 'user-root', username: 'Root' },
        }),
      )
      .mockRejectedValueOnce(new Error('temporary lookup failure'))
      .mockResolvedValueOnce(
        jsonResponse([
          {
            id: 'message-1',
            channel_id: 'thread-1',
            content: 'first',
            timestamp: '2026-06-22T00:00:01.000Z',
            author: { id: 'user-1', username: 'Ravi' },
          },
        ]),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'thread-1',
          channel_id: 'thread-1',
          content: 'thread root',
          timestamp: '2026-06-22T00:00:00.000Z',
          author: { id: 'user-root', username: 'Root' },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ id: 'thread-1', type: 11, parent_id: 'parent-1' }),
      );
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const request = {
      conversationJid: 'dc:parent-1',
      threadId: 'thread-1',
      latestMessage: {
        id: 'current',
        timestamp: '2026-06-22T00:00:03.000Z',
        external_message_id: 'message-3',
        thread_id: 'thread-1',
      },
      limits: { channelMessages: 30, threadMessages: 2 },
    };

    const failedLookupResult =
      await channel.hydrateConversationContext(request);
    const retryResult = await channel.hydrateConversationContext(request);

    expect(failedLookupResult.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          chat_jid: 'dc:parent-1',
          external_message_id: 'thread-1',
          thread_id: 'thread-1',
        }),
      ]),
    );
    expect(retryResult.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          chat_jid: 'dc:parent-1',
          external_message_id: 'thread-1',
          thread_id: 'thread-1',
        }),
      ]),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      'https://discord.com/api/v10/channels/thread-1',
      expect.objectContaining({ method: 'GET' }),
    );
    fetchMock.mockRestore();
  });

  it('reconnects and resumes after a Discord gateway close', async () => {
    vi.useFakeTimers();
    const sockets: FakeWebSocket[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ url: 'wss://gateway.discord.test' }),
    );
    const distrustHistoryCoverage = vi.fn();
    const setHistoryCoverageInboundActive = vi.fn();
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({
        providerAccountId: 'discord-one',
        inboundProviderAccountIds: ['discord-one', 'discord-two'],
        distrustHistoryCoverage,
        setHistoryCoverageInboundActive,
      }),
      (url) => {
        const socket = new FakeWebSocket(url);
        sockets.push(socket);
        return socket;
      },
    );

    await channel.connect();
    sockets[0]!.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    sockets[0]!.receive({
      op: 0,
      t: 'READY',
      s: 3,
      d: { session_id: 'session-1', user: { id: 'bot-1' } },
    });
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.close();
    await vi.advanceTimersByTimeAsync(1_000);
    sockets[1]!.receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    sockets[1]!.receive({ op: 0, t: 'RESUMED', s: 4, d: {} });

    expect(sockets).toHaveLength(2);
    expect(distrustHistoryCoverage).toHaveBeenCalledTimes(2);
    expect(distrustHistoryCoverage).toHaveBeenCalledWith([
      'discord-one',
      'discord-two',
    ]);
    expect(setHistoryCoverageInboundActive.mock.calls).toEqual([
      [['discord-one', 'discord-two'], true],
      [['discord-one', 'discord-two'], false],
      [['discord-one', 'discord-two'], true],
    ]);
    expect(JSON.parse(sockets[1]!.sent[1] || '{}')).toEqual({
      op: 6,
      d: { token: 'bot-token', session_id: 'session-1', seq: 3 },
    });
    channel.disconnect();
  });

  it('distrusts Discord history before failed reconnect discovery', async () => {
    vi.useFakeTimers();
    const sockets: FakeWebSocket[] = [];
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockResolvedValueOnce(new Response('{}', { status: 500 }));
    const distrustHistoryCoverage = vi.fn();
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({
        providerAccountId: 'discord-one',
        distrustHistoryCoverage,
      }),
      (url) => {
        const socket = new FakeWebSocket(url);
        sockets.push(socket);
        return socket;
      },
    );

    await channel.connect();
    sockets[0]!.close();
    expect(distrustHistoryCoverage).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);
    channel.disconnect();
  });

  it('distrusts Discord history before a rejected live dispatch is swallowed', async () => {
    let socket!: FakeWebSocket;
    const order: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ url: 'wss://gateway.discord.test' }),
    );
    const gateway = new DiscordGatewayConnection({
      botToken: 'bot-token',
      apiRoot: 'https://discord.com/api/v10',
      intents: 1,
      inboundEnabled: true,
      interactionCallbacksEnabled: true,
      createWebSocket: (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
      onDispatch: vi.fn(async () => {
        order.push('dispatch');
        throw new Error('persistence rejected');
      }),
      onDispatchFailure: () => order.push('distrust'),
    });

    await gateway.connect();
    socket.receive({ op: 0, t: 'MESSAGE_CREATE', s: 1, d: { id: 'm-1' } });

    await vi.waitFor(() => expect(order).toEqual(['dispatch', 'distrust']));
    gateway.disconnect();
  });

  it('keeps Discord inbound inactive when READY was queued before disconnect', async () => {
    let socket!: FakeWebSocket;
    const setInboundActive = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ url: 'wss://gateway.discord.test' }),
    );
    const gateway = new DiscordGatewayConnection({
      botToken: 'bot-token',
      apiRoot: 'https://discord.com/api/v10',
      intents: 1,
      inboundEnabled: true,
      interactionCallbacksEnabled: true,
      createWebSocket: (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
      onInboundStateChange: setInboundActive,
      onDispatch: vi.fn(async () => undefined),
    });

    await gateway.connect();
    const queuedMessage = socket.onmessage;
    gateway.disconnect();
    queuedMessage?.({
      data: JSON.stringify({
        op: 0,
        t: 'READY',
        s: 1,
        d: { session_id: 'session-1' },
      }),
    });

    await vi.waitFor(() => expect(setInboundActive).toHaveBeenCalledOnce());
    expect(setInboundActive).toHaveBeenCalledWith(false);
    expect(socket.onmessage).toBeNull();
    expect(socket.onclose).toBeNull();
  });

  it('does not mark an interaction-only Discord gateway inbound-active', async () => {
    let socket!: FakeWebSocket;
    const setHistoryCoverageInboundActive = vi.fn();
    const distrustHistoryCoverage = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ url: 'wss://gateway.discord.test' }),
    );
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({
        providerAccountId: 'discord-one',
        setHistoryCoverageInboundActive,
        distrustHistoryCoverage,
      }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect({ inbound: false, interactionCallbacks: true });
    socket.receive({
      op: 0,
      t: 'READY',
      s: 1,
      d: { user: { id: 'bot-1' }, session_id: 'session-1' },
    });

    await vi.waitFor(() => expect(channel.isConnected()).toBe(true));
    expect(setHistoryCoverageInboundActive).not.toHaveBeenCalled();
    expect(distrustHistoryCoverage).not.toHaveBeenCalled();
    await channel.disconnect();
  });

  it('ignores Discord deletion events on an interaction-only gateway', async () => {
    let socket!: FakeWebSocket;
    const onMessageAttachmentsDeleted = vi.fn(async () => undefined);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ url: 'wss://gateway.discord.test' }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      deletionOpts({ onMessageAttachmentsDeleted }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect({ inbound: false, interactionCallbacks: true });
    socket.receive({
      op: 0,
      t: 'MESSAGE_DELETE',
      d: { id: 'message-1', channel_id: 'channel-1' },
    });
    socket.receive({
      op: 0,
      t: 'MESSAGE_DELETE_BULK',
      d: { ids: ['message-1', 'message-2'], channel_id: 'channel-1' },
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(onMessageAttachmentsDeleted).not.toHaveBeenCalled();
    await channel.disconnect();
  });

  it('routes one scoped callback for single and deduplicated bulk Discord deletions', async () => {
    let socket!: FakeWebSocket;
    const onMessageAttachmentsDeleted = vi.fn(async () => undefined);
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockResolvedValueOnce(jsonResponse({ id: 'channel-1', type: 0 }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      deletionOpts({ onMessageAttachmentsDeleted }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({
      op: 0,
      t: 'MESSAGE_DELETE',
      d: { id: 'message-2', channel_id: 'channel-1' },
    });
    await vi.waitFor(() =>
      expect(onMessageAttachmentsDeleted).toHaveBeenCalledOnce(),
    );
    socket.receive({
      op: 0,
      t: 'MESSAGE_DELETE_BULK',
      d: {
        ids: ['message-3', 'message-1', 'message-3'],
        channel_id: 'channel-1',
      },
    });
    await vi.waitFor(() =>
      expect(onMessageAttachmentsDeleted).toHaveBeenCalledTimes(2),
    );

    expect(onMessageAttachmentsDeleted).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        providerId: 'discord',
        channelId: 'dc:channel-1',
        rawSource: { channelId: 'channel-1', messageIds: ['message-2'] },
        externalMessageIds: ['message-2'],
      }),
    );
    expect(onMessageAttachmentsDeleted).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        providerId: 'discord',
        channelId: 'dc:channel-1',
        rawSource: {
          channelId: 'channel-1',
          messageIds: ['message-1', 'message-3'],
        },
        externalMessageIds: ['message-1', 'message-3'],
      }),
    );
    await channel.disconnect();
  });

  it('fails and logs Discord deletion dispatch when the callback rejects', async () => {
    let socket!: FakeWebSocket;
    const callbackError = new Error('tombstone rejected');
    const onMessageAttachmentsDeleted = vi.fn(async () => {
      throw callbackError;
    });
    const distrustHistoryCoverage = vi.fn();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockResolvedValueOnce(jsonResponse({ id: 'channel-1', type: 0 }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      deletionOpts({ onMessageAttachmentsDeleted, distrustHistoryCoverage }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({
      op: 0,
      t: 'MESSAGE_DELETE',
      d: { id: 'message-1', channel_id: 'channel-1' },
    });

    await vi.waitFor(() => expect(distrustHistoryCoverage).toHaveBeenCalled());
    expect(onMessageAttachmentsDeleted).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      { err: callbackError },
      'Discord gateway message handling failed',
    );
    await channel.disconnect();
  });

  it('persists admitted raw deletion dispatch without a thread-parent lookup', async () => {
    let socket!: FakeWebSocket;
    const onMessageAttachmentsDeleted = vi.fn(async () => undefined);
    const distrustHistoryCoverage = vi.fn();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      );
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      deletionOpts({ onMessageAttachmentsDeleted, distrustHistoryCoverage }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({
      op: 0,
      t: 'MESSAGE_DELETE',
      d: { id: 'message-1', channel_id: 'channel-1' },
    });

    await vi.waitFor(() =>
      expect(onMessageAttachmentsDeleted).toHaveBeenCalledOnce(),
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onMessageAttachmentsDeleted).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: 'dc:channel-1' }),
    );
    expect(distrustHistoryCoverage).not.toHaveBeenCalled();
    await channel.disconnect();
  });

  it('defers unconfigured-channel admission to the durable stored-message check', async () => {
    let socket!: FakeWebSocket;
    const onMessageAttachmentsDeleted = vi.fn(async () => undefined);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      );
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      deletionOpts({ onMessageAttachmentsDeleted }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({
      op: 0,
      t: 'MESSAGE_DELETE',
      d: { id: 'message-1', channel_id: 'unconfigured-channel' },
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(onMessageAttachmentsDeleted).toHaveBeenCalledWith({
      providerId: 'discord',
      providerAccountIds: ['discord-default'],
      rawSource: {
        channelId: 'unconfigured-channel',
        messageIds: ['message-1'],
      },
      channelId: 'unconfigured-channel',
      fallbackConversationJid: 'dc:unconfigured-channel',
      requireStoredMessageMatch: true,
      externalMessageIds: ['message-1'],
      deletedAt: expect.any(String),
    });
    await channel.disconnect();
  });

  it.each([7, 9])(
    'distrusts Discord history immediately on gateway opcode %i',
    async (opcode) => {
      vi.useFakeTimers();
      let socket!: FakeWebSocket;
      const order: string[] = [];
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      );
      const distrustHistoryCoverage = vi.fn(() => order.push('distrust'));
      const channel = new DiscordChannel(
        'bot-token',
        'app-id',
        opts({
          providerAccountId: 'discord-one',
          distrustHistoryCoverage,
        }),
        (url) => {
          socket = new FakeWebSocket(url);
          socket.close = vi.fn(() => order.push('close'));
          return socket;
        },
      );

      await channel.connect();
      socket.receive({ op: opcode, d: opcode === 9 ? false : null });

      expect(distrustHistoryCoverage).toHaveBeenCalledOnce();
      expect(order).toEqual(['distrust', 'close']);
      await vi.advanceTimersByTimeAsync(1_000);
      socket.receive({ op: 0, t: 'READY', s: 1, d: { session_id: 'next' } });

      expect(distrustHistoryCoverage).toHaveBeenCalledTimes(2);
      expect(order).toEqual(['distrust', 'close', 'distrust']);
      channel.disconnect();
    },
  );

  async function interactionGateway() {
    vi.useFakeTimers();
    const sockets: FakeWebSocket[] = [];
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      calls.push({
        url: String(url),
        body: init?.body && JSON.parse(String(init.body)),
      });
      return jsonResponse({ url: 'wss://gateway.discord.test', id: 'prompt' });
    });
    const save = vi.fn<InboundEventRepository['save']>();
    const connection = createInboundUnpackWiring({
      repository: () => ({ save }) as unknown as InboundEventRepository,
      destinations: vi.fn(),
      worker: vi.fn(),
    }).bind({ appId: 'app', providerId: 'discord', connectionId: 'shared' }, [
      'account',
    ]);
    const onMessageAction = vi.fn();
    const channel = new DiscordChannel(
      'bot',
      'app',
      opts({
        appId: 'app',
        inboundConnectionId: connection.connectionId,
        saveInboundEvent: connection.save,
        onMessageAction,
      }),
      (url) => {
        const socket = new FakeWebSocket(url);
        sockets.push(socket);
        return socket;
      },
    );
    await channel.connect();
    const socket = sockets[0]!;
    socket.receive({ op: 0, t: 'READY', s: 3, d: { session_id: 'session' } });
    await vi.advanceTimersByTimeAsync(0);
    const send = (
      s: number,
      customId?: string,
      type = customId ? 3 : 2,
      command: Record<string, unknown> = { name: 'stop' },
    ) =>
      socket.receive({
        op: 0,
        t: 'INTERACTION_CREATE',
        s,
        d: {
          id: String(s),
          token: 'secret-' + s,
          type,
          channel_id: 'thread',
          user: { id: 'actor' },
          data: customId
            ? { custom_id: customId }
            : { name: 'gantry', options: [command] },
        },
      });
    const callbacks = (s: number) =>
      calls
        .filter((call) =>
          call.url.endsWith(
            '/interactions/' + s + '/secret-' + s + '/callback',
          ),
        )
        .map((call) => call.body);
    const heartbeat = () => {
      socket.receive({ op: 1 });
      return JSON.parse(socket.sent.at(-1)!);
    };
    return {
      channel,
      socket,
      sockets,
      save,
      calls,
      send,
      callbacks,
      heartbeat,
      onMessageAction,
    };
  }

  it('opens a rich form immediately while earlier dispatch work is stalled', async () => {
    const { channel, send, calls, callbacks, onMessageAction, heartbeat } =
      await interactionGateway();
    const action = Promise.withResolvers<void>();
    onMessageAction.mockReturnValue(action.promise);
    await channel.renderRichInteraction('dc:thread', {
      requestId: 'form',
      sourceAgentFolder: 'main',
      descriptor: {
        id: 'form',
        title: 'Check',
        rich: { kind: 'form', payload: {}, fallbackText: 'Check' },
      },
    });
    send(5, 'jp:decision');
    await vi.advanceTimersByTimeAsync(0);
    expect(onMessageAction).toHaveBeenCalledOnce();
    send(7, 'gantry:rich_form_open:form');
    send(8, 'gantry:rich_form_open:missing');
    send(9, 'unknown');
    send(10, 'gantry:rich_form_submit:form', 5);
    await vi.advanceTimersByTimeAsync(2999);
    expect(callbacks(5)).toEqual([{ type: 5, data: { flags: 64 } }]);
    expect(callbacks(7)).toEqual([
      expect.objectContaining({
        type: 9,
        data: expect.objectContaining({ title: 'Check' }),
      }),
    ]);
    expect(callbacks(8)).toEqual([
      {
        type: 4,
        data: expect.objectContaining({
          content: 'This form is no longer active.',
        }),
      },
    ]);
    for (const [id, content] of [
      [9, 'This action is no longer active.'],
      [10, 'Submitted by actor.'],
    ]) {
      expect(
        calls.find(({ url }) =>
          url.endsWith(`/webhooks/app/secret-${id}/messages/@original`),
        )?.body,
      ).toMatchObject({ content });
    }
    expect(callbacks(10)).toEqual([{ type: 5, data: { flags: 64 } }]);
    expect(heartbeat()).toEqual({ op: 1, d: 3 });
    action.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(heartbeat()).toEqual({ op: 1, d: 10 });
    expect(callbacks(7)).toHaveLength(1);
    expect(callbacks(8)).toHaveLength(1);
    await channel.disconnect();
  });

  // The raw thread now reaches storage before parent normalization in unpack.
  it('saves /gantry before receipt and cancels a waiting command without skipping a resume gap', async () => {
    const {
      channel,
      socket,
      sockets,
      save,
      calls,
      send,
      callbacks,
      heartbeat,
    } = await interactionGateway();
    const pending = Promise.withResolvers<InboundSaveResult>();
    save.mockImplementationOnce((_, interaction) => {
      interaction?.onCommit();
      return pending.promise;
    });
    send(5);
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'slash',
        eventKey: '5',
        rawChannelId: 'thread',
        control: expect.objectContaining({
          actorId: 'actor',
          text: '/gantry stop',
        }),
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(JSON.stringify(save.mock.calls)).not.toContain('secret-5');
    expect(callbacks(5)).toEqual([]);
    expect(calls.some((call) => call.url.includes('/channels/'))).toBe(false);
    send(8);
    send(9, 'jp:decision');
    await vi.advanceTimersByTimeAsync(2001);
    expect(save.mock.calls[0]![1]?.signal.aborted).toBe(true);
    expect(callbacks(9)).toEqual([{ type: 5, data: { flags: 64 } }]);
    expect(callbacks(8)).toEqual([
      {
        type: 4,
        data: expect.objectContaining({
          content: 'Gantry could not save this command. Please try again.',
        }),
      },
    ]);
    expect(callbacks(5)).toEqual([]);
    expect(heartbeat()).toEqual({ op: 1, d: 3 });
    socket.receive({ op: 7 });
    await vi.advanceTimersByTimeAsync(1000);
    pending.resolve({ outcome: 'saved', event: {} as InboundEvent });
    await vi.advanceTimersByTimeAsync(0);
    sockets[1]!.receive({ op: 10, d: {} });
    expect(JSON.parse(sockets[1]!.sent[1]!)).toMatchObject({
      op: 6,
      d: { seq: 3 },
    });
    expect(save).toHaveBeenCalledOnce();
    expect(callbacks(5)).toEqual([]);
    await channel.disconnect();
  });

  it('keeps a resume gap when Discord rejects a saved command receipt', async () => {
    const { channel, save, send, heartbeat } = await interactionGateway();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    save.mockResolvedValueOnce({ outcome: 'saved', event: {} as InboundEvent });
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(null, { status: 404 }),
    );
    send(5);
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledOnce();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/interactions/5/secret-5/callback'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(warn).toHaveBeenCalledWith(
      {
        err: expect.objectContaining({
          message: expect.stringContaining('replay gap'),
        }),
      },
      'Discord gateway message handling failed',
    );
    send(7, 'jp:decision');
    await vi.advanceTimersByTimeAsync(0);
    expect(heartbeat()).toEqual({ op: 1, d: 3 });
    await channel.disconnect();
  });

  it('confirms a saved slash command while an earlier direct action still holds resume', async () => {
    const {
      channel,
      socket,
      sockets,
      save,
      send,
      callbacks,
      onMessageAction,
      heartbeat,
    } = await interactionGateway();
    const action = Promise.withResolvers<void>();
    onMessageAction.mockReturnValue(action.promise);
    const pending = Promise.withResolvers<InboundSaveResult>();
    save.mockReturnValueOnce(pending.promise);
    send(5, 'jp:decision');
    await vi.advanceTimersByTimeAsync(0);
    expect(onMessageAction).toHaveBeenCalledOnce();
    send(7, undefined, 2, {
      name: 'model',
      options: [{ name: 'value', type: 3, value: 'opus' }],
    });
    await vi.advanceTimersByTimeAsync(1500);
    expect(callbacks(7)).toEqual([]);
    pending.resolve({ outcome: 'saved', event: {} as InboundEvent });
    await vi.advanceTimersByTimeAsync(0);
    expect(callbacks(7)).toEqual([
      {
        type: 4,
        data: expect.objectContaining({
          content: 'Gantry received /gantry model opus.',
        }),
      },
    ]);
    expect(heartbeat()).toEqual({ op: 1, d: 3 });
    socket.receive({ op: 7 });
    await vi.advanceTimersByTimeAsync(1000);
    action.resolve();
    await vi.advanceTimersByTimeAsync(0);
    sockets[1]!.receive({ op: 10, d: {} });
    expect(JSON.parse(sockets[1]!.sent[1]!)).toMatchObject({
      op: 6,
      d: { seq: 3 },
    });
    await channel.disconnect();
  });

  it('defers Discord memory and scheduler actions before editing their responses', async () => {
    let socket!: FakeWebSocket;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockResolvedValue(jsonResponse({}));
    const onMessageAction = vi.fn();
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ onMessageAction }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-2',
        token: 'token-2',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: 'gantry:memory_forget:memory-1:agent-1' },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-3',
        token: 'token-3',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: 'gantry:scheduler_run_now:job-1' },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });
    await vi.waitFor(() => expect(onMessageAction).toHaveBeenCalledTimes(2));
    expect(onMessageAction).toHaveBeenCalledWith({
      kind: 'memory_forget',
      conversationJid: 'dc:channel-1',
      userId: 'user-1',
      recordId: 'memory-1',
      agentRouteKey: 'agent-1',
    });
    expect(onMessageAction).toHaveBeenCalledWith({
      kind: 'scheduler_run_now',
      conversationJid: 'dc:channel-1',
      userId: 'user-1',
      jobId: 'job-1',
    });
    for (const [id, content] of [
      ['2', 'Not available yet.'],
      ['3', 'Checking retry request.'],
    ]) {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(
          `/interactions/interaction-${id}/token-${id}/callback`,
        ),
        expect.objectContaining({
          body: JSON.stringify({ type: 5, data: { flags: 64 } }),
        }),
      );
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(
          `/webhooks/app-id/token-${id}/messages/@original`,
        ),
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
        }),
      );
    }
    await channel.disconnect();
  });

  it('normalizes Discord thread component callbacks to the parent conversation', async () => {
    let socket!: FakeWebSocket;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url === 'https://discord.com/api/v10/gateway/bot') {
          return jsonResponse({ url: 'wss://gateway.discord.test' });
        }
        if (url === 'https://discord.com/api/v10/channels/thread-1') {
          return jsonResponse({
            id: 'thread-1',
            type: 11,
            parent_id: 'parent-1',
          });
        }
        return jsonResponse({});
      });
    const onMessageAction = vi.fn();
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ onMessageAction }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-1',
        token: 'token-1',
        type: 3,
        channel_id: 'thread-1',
        data: { custom_id: 'gantry:memory_forget:memory-1:agent-1' },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/thread-1',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(onMessageAction).toHaveBeenCalledWith({
      kind: 'memory_forget',
      conversationJid: 'dc:parent-1',
      threadId: 'thread-1',
      userId: 'user-1',
      recordId: 'memory-1',
      agentRouteKey: 'agent-1',
    });
    await channel.disconnect();
    vi.restoreAllMocks();
  });

  it('resolves permission approvals from authorized Discord button clicks', async () => {
    let socket!: FakeWebSocket;
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const isControlApproverAllowed = vi.fn(async () => true);
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ isControlApproverAllowed }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    const onPromptDelivered = vi.fn();
    const approval = channel
      .requestPermissionApproval(
        'dc:channel-1',
        {
          requestId: 'permission-1',
          sourceAgentFolder: 'main_agent',
          toolName: 'RunCommand',
          targetJid: 'dc:channel-1',
          approvalContextJid: 'dc:approval-context',
        },
        onPromptDelivered,
      )
      .then(requirePermissionDecision);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onPromptDelivered).toHaveBeenCalledOnce();
    expect(onPromptDelivered).toHaveBeenCalledWith('message-1');
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-1',
        token: 'token-1',
        type: 3,
        channel_id: 'channel-1',
        data: {
          custom_id: permissionCustomId(
            latestDiscordPermissionAlias(),
            'allow_once',
          ),
        },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });

    await expect(approval).resolves.toMatchObject({
      approved: true,
      mode: 'allow_once',
      decidedBy: 'user-1',
    });
    expect(isControlApproverAllowed).toHaveBeenCalledWith({
      providerId: 'discord',
      conversationJid: 'dc:approval-context',
      userId: 'user-1',
      sourceAgentFolder: 'main_agent',
      decisionPolicy: 'same_channel',
    });
    await channel.disconnect();
    vi.restoreAllMocks();
  });

  it("passes an offered remember code verbatim into the durable claim settles it with its remembered receipt settles an unoffered code once-only with today's receipt and renders and settles a memory_forget tap on Discord", async () => {
    const runRemember = async (offered: boolean) => {
      let socket!: FakeWebSocket;
      durabilityMocks.claimPermissionInteractionCallback.mockClear();
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input, init) => {
          const url = String(input);
          if (url.endsWith('/gateway/bot')) {
            return jsonResponse({ url: 'wss://gateway.discord.test' });
          }
          if (init?.method === 'POST' && url.endsWith('/messages')) {
            return jsonResponse({ id: 'remember-message' });
          }
          if (init?.method === 'DELETE') {
            return new Response(null, { status: 500 });
          }
          return jsonResponse({});
        });
      const channel = new DiscordChannel(
        'bot-token',
        'app-id',
        opts({ isControlApproverAllowed: vi.fn(async () => true) }),
        (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      );
      const request: PermissionApprovalRequest = {
        requestId: `discord-remember-${offered ? 'offered' : 'unoffered'}`,
        sourceAgentFolder: 'main_agent',
        targetJid: 'dc:channel-1',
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

      await channel.connect();
      const approval = channel
        .requestPermissionApproval('dc:channel-1', request)
        .then(requirePermissionDecision);
      await new Promise((resolve) => setTimeout(resolve, 0));
      socket.receive({
        op: 0,
        t: 'INTERACTION_CREATE',
        d: {
          id: 'remember-interaction',
          token: 'remember-token',
          type: 3,
          channel_id: 'channel-1',
          data: {
            custom_id: permissionCustomId(
              latestDiscordPermissionAlias(),
              'remember_allow_exact',
            ),
          },
          member: { user: { id: 'user-1', username: 'Ravi' } },
        },
      });

      const decision = await approval;
      const patchCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url).endsWith('/messages/remember-message') &&
          init?.method === 'PATCH',
      );
      const receipt = JSON.parse(String(patchCall?.[1]?.body)).content;
      await channel.disconnect();
      fetchMock.mockRestore();
      return {
        decision,
        receipt,
        claim:
          durabilityMocks.claimPermissionInteractionCallback.mock.calls.at(
            -1,
          )?.[0],
      };
    };

    const offered = await runRemember(true);
    expect(offered.claim).toMatchObject({
      mode: 'remember_allow_exact',
    });
    expect(offered.decision.permissionCallbackClaim).toMatchObject({
      effectiveRememberCode: 'remember_allow_exact',
    });
    expect(offered.receipt).toBe(
      'Remembered: this exact action. Change it any time with /permissions.',
    );

    const unoffered = await runRemember(false);
    expect(unoffered.claim).toMatchObject({
      mode: 'remember_allow_exact',
    });
    expect(unoffered.decision).toMatchObject({
      approved: true,
      mode: 'allow_once',
    });
    expect(unoffered.decision.permissionCallbackClaim).not.toHaveProperty(
      'effectiveRememberCode',
    );
    expect(unoffered.receipt).toBe(
      'Approved for this run only: Command (git log).',
    );

    let socket!: FakeWebSocket;
    let resolveForget!: (outcome: {
      state: 'applied';
      receipt: string;
    }) => void;
    const onMessageAction = vi.fn(
      () =>
        new Promise<{ state: 'applied'; receipt: string }>((resolve) => {
          resolveForget = resolve;
        }),
    );
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).endsWith('/gateway/bot')
          ? jsonResponse({ url: 'wss://gateway.discord.test' })
          : jsonResponse({ id: 'forget-message' }),
      );
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ providerAccountId: 'discord-default', onMessageAction }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );
    await channel.connect();
    await channel.sendMessage('dc:channel-1', 'Permissions', {
      actionAffordances: [
        {
          kind: 'memory_forget',
          label: 'Forget a1b2c3',
          recordId: '30000000-0000-4000-8000-000000000001',
          agentRouteKey: 'agent-route',
        },
      ],
    });
    const sendCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith('/messages') && init?.method === 'POST',
    );
    const sent = JSON.parse(String(sendCall?.[1]?.body));
    const forgetButton = sent.components[0].components[0];
    expect(forgetButton).toMatchObject({ label: 'Forget a1b2c3' });
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'forget-interaction',
        token: 'forget-token',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: forgetButton.custom_id },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });
    await vi.waitFor(() =>
      expect(onMessageAction).toHaveBeenCalledWith({
        kind: 'memory_forget',
        conversationJid: 'dc:channel-1',
        providerAccountId: 'discord-default',
        userId: 'user-1',
        recordId: '30000000-0000-4000-8000-000000000001',
        agentRouteKey: 'agent-route',
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/interactions/forget-interaction/forget-token/callback',
      expect.objectContaining({
        body: JSON.stringify({
          type: 5,
          data: { flags: 64 },
        }),
      }),
    );
    resolveForget({ state: 'applied', receipt: 'Forgot.' });
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        'https://discord.com/api/v10/webhooks/app-id/forget-token/messages/@original',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({
            content: 'Forgot.',
            allowed_mentions: { parse: [] },
          }),
        }),
      ),
    );
    await channel.disconnect();
  });

  it('answers the Forget interaction with one ephemeral receipt update and no source-list mutation on Discord', async () => {
    let socket!: FakeWebSocket;
    const onMessageAction = vi.fn(async () => ({
      state: 'applied' as const,
      receipt: 'Forgot.',
    }));
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).endsWith('/gateway/bot')
          ? jsonResponse({ url: 'wss://gateway.discord.test' })
          : jsonResponse({ id: 'forget-message' }),
      );
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ providerAccountId: 'discord-default', onMessageAction }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );
    await channel.connect();
    await channel.sendMessage('dc:channel-1', 'Permissions', {
      actionAffordances: [
        {
          kind: 'memory_forget',
          label: 'Forget a1b2c3',
          recordId: '30000000-0000-4000-8000-000000000001',
          agentRouteKey: 'agent-route',
        },
      ],
    });
    const sendCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith('/messages') && init?.method === 'POST',
    );
    const customId = JSON.parse(String(sendCall?.[1]?.body)).components[0]
      .components[0].custom_id;

    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'forget-interaction',
        token: 'forget-token',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: customId },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        'https://discord.com/api/v10/webhooks/app-id/forget-token/messages/@original',
        expect.objectContaining({ method: 'PATCH' }),
      ),
    );
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).includes('/channels/channel-1/messages/') &&
          init?.method === 'PATCH',
      ),
    ).toEqual([]);

    onMessageAction.mockClear();
    (onMessageAction as any)
      .mockResolvedValueOnce({ state: 'applied', receipt: 'Forgot once.' })
      .mockResolvedValueOnce({
        state: 'stale',
        receipt: 'Already forgotten.',
      });
    for (const [id, token] of [
      ['forget-interaction-1', 'forget-token-1'],
      ['forget-interaction-2', 'forget-token-2'],
    ]) {
      socket.receive({
        op: 0,
        t: 'INTERACTION_CREATE',
        d: {
          id,
          token,
          type: 3,
          channel_id: 'channel-1',
          data: { custom_id: customId },
          member: { user: { id: 'user-1', username: 'Ravi' } },
        },
      });
    }
    await vi.waitFor(() => expect(onMessageAction).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls
          .filter(([url]) => String(url).includes('/messages/@original'))
          .slice(-2)
          .map(([, init]) => JSON.parse(String(init?.body)).content),
      ).toEqual(['Forgot once.', 'Already forgotten.']),
    );
    await channel.disconnect();
  });

  it('resolves a local approval on disconnect when its durable cancel claim is retryable', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    durabilityMocks.claimPermissionInteractionCallback.mockResolvedValue({
      status: 'retryable',
    });
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );

    await channel.connect();
    const approval = channel
      .requestPermissionApproval('dc:channel-1', {
        requestId: 'permission-disconnect-retryable',
        sourceAgentFolder: 'main_agent',
        toolName: 'RunCommand',
        targetJid: 'dc:channel-1',
      })
      .then(requirePermissionDecision);
    await new Promise((resolve) => setTimeout(resolve, 0));

    await channel.disconnect();

    await expect(approval).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
      decidedBy: 'system',
      reason: 'channel disconnected',
    });
  });

  it('resolves an ownerless Discord permission waiter on disconnect', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    durabilityMocks.claimPermissionInteractionCallback.mockResolvedValue({
      status: 'already_decided',
      ownerless: true,
    });
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );

    await channel.connect();
    const approval = channel
      .requestPermissionApproval('dc:channel-1', {
        requestId: 'permission-disconnect-ownerless',
        sourceAgentFolder: 'main_agent',
        toolName: 'RunCommand',
        targetJid: 'dc:channel-1',
      })
      .then(requirePermissionDecision);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await channel.disconnect();

    await expect(approval).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
      decidedBy: 'system',
      reason: 'channel disconnected',
    });
    expect((channel as any).interactions.pendingPermissions.size).toBe(0);
  });

  it('preserves a Discord permission waiter owned by an in-flight winner on disconnect', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    durabilityMocks.claimPermissionInteractionCallback.mockResolvedValue({
      status: 'already_decided',
    });
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );
    await channel.connect();
    const approval = channel
      .requestPermissionApproval('dc:channel-1', {
        requestId: 'permission-disconnect-winner',
        sourceAgentFolder: 'main_agent',
        toolName: 'RunCommand',
        targetJid: 'dc:channel-1',
      })
      .then(requirePermissionDecision);
    await new Promise((resolve) => setTimeout(resolve, 0));
    let resolved = false;
    void approval.then(() => {
      resolved = true;
    });

    await channel.disconnect();
    await Promise.resolve();

    expect(resolved).toBe(false);
    const prompts = (channel as any).interactions.pendingPermissions as Map<
      string,
      any
    >;
    expect(prompts.size).toBe(1);
    const pending = prompts.values().next().value;
    clearTimeout(pending.timeout);
    pending.resolve({ approved: true, mode: 'allow_once', decidedBy: 'owner' });
    prompts.clear();
    await approval;
  });

  it('drops matching Discord permission and question waiters without resolving them', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );
    await channel.connect();
    const permissionRequest = {
      requestId: 'permission-drop-shadow',
      sourceAgentFolder: 'main_agent',
      toolName: 'RunCommand',
      targetJid: 'dc:channel-1',
    };
    const questionRequest = {
      requestId: 'question-drop-shadow',
      sourceAgentFolder: 'main_agent',
      targetJid: 'dc:channel-1',
      questions: [
        {
          question: 'Continue?',
          multiSelect: false,
          options: [{ label: 'Yes', description: 'Continue' }],
        },
      ],
    };
    const approval = channel
      .requestPermissionApproval('dc:channel-1', permissionRequest)
      .then(requirePermissionDecision);
    const answer = channel.requestUserAnswer('dc:channel-1', questionRequest);
    let resolved = 0;
    void approval.then(() => {
      resolved += 1;
    });
    void answer.then(() => {
      resolved += 1;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    channel.dropPendingInteraction('permission', permissionRequest);
    channel.dropPendingInteraction('question', questionRequest);
    await Promise.resolve();

    expect((channel as any).interactions.pendingPermissions.size).toBe(0);
    expect((channel as any).interactions.pendingQuestions.size).toBe(0);
    expect(resolved).toBe(0);
    await channel.disconnect();
  });

  it('preserves partial Discord question answers on disconnect', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );
    await channel.connect();
    const answer = channel.requestUserAnswer('dc:channel-1', {
      requestId: 'question-disconnect-partial',
      sourceAgentFolder: 'main_agent',
      targetJid: 'dc:channel-1',
      questions: [
        {
          question: 'First?',
          multiSelect: false,
          options: [{ label: 'Yes', description: 'Continue' }],
        },
        {
          question: 'Second?',
          multiSelect: false,
          options: [{ label: 'No', description: 'Stop' }],
        },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const pending = [
      ...(channel as any).interactions.pendingQuestions.values(),
    ][0];
    pending.answers['First?'] = 'Yes';
    pending.finalizedQuestions.add(0);

    await channel.disconnect();

    await expect(answer).resolves.toEqual({
      requestId: 'question-disconnect-partial',
      answers: { 'First?': 'Yes' },
    });
  });

  it('keeps approvals pending at the shared no-timeout boundary', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_INTERACTIVE_PERMISSION_TIMEOUT_MS', '0');
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );

    await channel.connect();
    const approval = channel
      .requestPermissionApproval('dc:channel-1', {
        requestId: 'permission-shared-timeout',
        sourceAgentFolder: 'main_agent',
        toolName: 'RunCommand',
        targetJid: 'dc:channel-1',
        permissionLane: 'interactive',
      })
      .then(requirePermissionDecision);
    let settled = false;
    void approval.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(settled).toBe(false);
    expect((channel as any).interactions.pendingPermissions.size).toBe(1);
    const pending = [
      ...(channel as any).interactions.pendingPermissions.values(),
    ][0];
    expect(pending.timeout).toBeUndefined();

    await channel.disconnect();
    await expect(approval).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
      reason: 'channel disconnected',
    });
  });

  it('keeps a job Discord permission pending without an explicit expiry', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_AUTONOMOUS_PERMISSION_TIMEOUT_MS', '10000');
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );

    await channel.connect();
    const approval = channel
      .requestPermissionApproval('dc:channel-1', {
        requestId: 'permission-autonomous-lane-timeout',
        sourceAgentFolder: 'main_agent',
        toolName: 'RunCommand',
        targetJid: 'dc:channel-1',
        jobId: 'job-1',
        permissionLane: 'autonomous',
      })
      .then(requirePermissionDecision);
    await vi.advanceTimersByTimeAsync(0);

    const pending = [
      ...(channel as any).interactions.pendingPermissions.values(),
    ][0];
    expect(pending.timeout).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect((channel as any).interactions.pendingPermissions.size).toBe(1);

    await channel.disconnect();

    await expect(approval).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
      decidedBy: 'system',
      reason: 'channel disconnected',
    });
    expect((channel as any).interactions.pendingPermissions.size).toBe(0);
  });

  it('prefers a Discord permission expiry and recomputes its remaining delay after delivery', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-17T00:00:00.000Z'));
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async (_input, init) => {
        if (init?.method === 'POST') {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 30_000);
          });
        }
        return jsonResponse({ id: 'message-expiring' });
      });
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );

    await channel.connect();
    const request = {
      requestId: 'permission-explicit-expiry',
      sourceAgentFolder: 'main_agent',
      toolName: 'RunCommand',
      targetJid: 'dc:channel-1',
      expiresAt: '2026-07-17T00:01:00.000Z',
    };
    const approval = channel
      .requestPermissionApproval('dc:channel-1', request)
      .then(requirePermissionDecision);
    await vi.advanceTimersByTimeAsync(30_000);

    expect((channel as any).interactions.pendingPermissions.size).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect((channel as any).interactions.pendingPermissions.size).toBe(1);
    await vi.advanceTimersByTimeAsync(1);

    await expect(approval).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
      decidedBy: 'system',
      reason: 'timed out',
    });
    expect((channel as any).interactions.pendingPermissions.size).toBe(0);
    await channel.disconnect();
  });

  it('does not start timeout claim retries for a no-timeout Discord waiter', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_INTERACTIVE_PERMISSION_TIMEOUT_MS', '0');
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    durabilityMocks.claimPermissionInteractionCallback.mockResolvedValue({
      status: 'retryable',
    });
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );

    await channel.connect();
    const approval = channel
      .requestPermissionApproval('dc:channel-1', {
        requestId: 'permission-timeout-retryable',
        sourceAgentFolder: 'main_agent',
        toolName: 'RunCommand',
        targetJid: 'dc:channel-1',
        permissionLane: 'interactive',
      })
      .then(requirePermissionDecision);
    await vi.advanceTimersByTimeAsync(600_000);

    expect(
      durabilityMocks.claimPermissionInteractionCallback,
    ).not.toHaveBeenCalled();
    expect((channel as any).interactions.pendingPermissions.size).toBe(1);

    await channel.disconnect();
    await expect(approval).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
      decidedBy: 'system',
      reason: 'channel disconnected',
    });
    expect(
      durabilityMocks.claimPermissionInteractionCallback,
    ).toHaveBeenCalledTimes(1);
    expect((channel as any).interactions.pendingPermissions.size).toBe(0);
  });

  it('does not schedule an interactive sentinel Discord question timer', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );

    await channel.connect();
    const answer = channel.requestUserAnswer('dc:channel-1', {
      requestId: 'question-interactive-no-timeout',
      sourceAgentFolder: 'main_agent',
      questions: [
        {
          question: 'Continue?',
          header: 'Continue',
          options: [{ label: 'Yes', description: 'Proceed' }],
          multiSelect: false,
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(0);

    const pending = [
      ...(channel as any).interactions.pendingQuestions.values(),
    ][0];
    expect(pending.timeout).toBeUndefined();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect((channel as any).interactions.pendingQuestions.size).toBe(1);

    await channel.disconnect();
    await expect(answer).resolves.toEqual({
      requestId: 'question-interactive-no-timeout',
      answers: {},
    });
  });

  it('preserves earlier Discord answers when a later question times out', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_PERMISSION_TIMEOUT_MS', '600000');
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );

    await channel.connect();
    const answer = channel.requestUserAnswer('dc:channel-1', {
      requestId: 'question-unrelated-timeout',
      sourceAgentFolder: 'main_agent',
      permissionLane: 'autonomous',
      questions: [
        {
          question: 'First?',
          header: 'First',
          options: [{ label: 'Yes', description: 'Continue' }],
          multiSelect: false,
        },
        {
          question: 'Second?',
          header: 'Second',
          options: [{ label: 'No', description: 'Stop' }],
          multiSelect: false,
        },
      ],
    } as import('@core/domain/types.js').UserQuestionRequest & {
      permissionLane: 'autonomous';
    });
    let settled = false;
    void answer.then(() => {
      settled = true;
    });
    durabilityMocks.recordDurableQuestionAnswerProgress.mockImplementation(
      async () => {
        expect(settled).toBe(false);
        return true;
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    const pending = [
      ...(channel as any).interactions.pendingQuestions.values(),
    ][0];
    pending.answers['First?'] = 'Yes';
    pending.finalizedQuestions.add(0);

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(answer).resolves.toEqual({
      requestId: 'question-unrelated-timeout',
      answers: { 'First?': 'Yes', 'Second?': '' },
    });
    expect(
      durabilityMocks.recordDurableQuestionAnswerProgress,
    ).toHaveBeenCalledWith({
      requestId: 'question-unrelated-timeout',
      appId: undefined,
      sourceAgentFolder: 'main_agent',
      answers: { 'Second?': '' },
      completedQuestionIndexes: [1],
    });
    await channel.disconnect();
  });

  it('rejects a Discord timeout when completion cannot be persisted', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GANTRY_PERMISSION_TIMEOUT_MS', '600000');
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    durabilityMocks.recordDurableQuestionAnswerProgress.mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts(),
      (url) => new FakeWebSocket(url),
    );

    await channel.connect();
    const answer = channel.requestUserAnswer('dc:channel-1', {
      requestId: 'question-timeout-persistence-failure',
      sourceAgentFolder: 'main_agent',
      permissionLane: 'autonomous',
      questions: [
        {
          question: 'Continue?',
          multiSelect: false,
          options: [{ label: 'Yes', description: 'Continue' }],
        },
      ],
    } as import('@core/domain/types.js').UserQuestionRequest & {
      permissionLane: 'autonomous';
    });
    const rejection = answer.catch((err) => err);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

    await expect(rejection).resolves.toBeInstanceOf(
      durabilityMocks.DurableInteractionPersistenceError,
    );
    expect((channel as any).interactions.pendingQuestions.size).toBe(1);
    await channel.disconnect();
  });

  it('keeps colliding Discord request ids scoped to the authorized agent', async () => {
    let socket!: FakeWebSocket;
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ isControlApproverAllowed: vi.fn(async () => true) }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );
    await channel.connect();
    const first = channel
      .requestPermissionApproval('dc:channel-1', {
        requestId: 'shared-request',
        sourceAgentFolder: 'agent-a',
        targetJid: 'dc:channel-1',
        toolName: 'RunCommand',
      })
      .then(requirePermissionDecision);
    await vi.waitFor(() =>
      expect(
        durabilityMocks.bindPendingPermissionInteractionMessage,
      ).toHaveBeenCalledTimes(2),
    );
    const firstAlias = latestDiscordPermissionAlias();
    const second = channel
      .requestPermissionApproval('dc:channel-1', {
        requestId: 'shared-request',
        sourceAgentFolder: 'agent-b',
        targetJid: 'dc:channel-1',
        toolName: 'RunCommand',
      })
      .then(requirePermissionDecision);
    await vi.waitFor(() =>
      expect(
        durabilityMocks.bindPendingPermissionInteractionMessage,
      ).toHaveBeenCalledTimes(4),
    );
    const secondAlias = latestDiscordPermissionAlias();
    let secondSettled = false;
    void second.then(() => {
      secondSettled = true;
    });
    const click = (providerAlias: string, mode: 'allow_once' | 'cancel') =>
      socket.receive({
        op: 0,
        t: 'INTERACTION_CREATE',
        d: {
          id: `interaction-${providerAlias}`,
          token: `token-${providerAlias}`,
          type: 3,
          channel_id: 'channel-1',
          data: { custom_id: permissionCustomId(providerAlias, mode) },
          member: { user: { id: 'user-1', username: 'Ravi' } },
        },
      });

    click(firstAlias, 'allow_once');
    await expect(first).resolves.toMatchObject({ approved: true });
    expect(secondSettled).toBe(false);
    click(secondAlias, 'cancel');
    await expect(second).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
    });
    await channel.disconnect();
  });

  it('deletes an approved Discord batch prompt before Review each settles', async () => {
    let socket!: FakeWebSocket;
    durabilityMocks.bindPendingPermissionInteractionMessage.mockResolvedValue(
      true,
    );
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockResolvedValueOnce(jsonResponse({ id: 'batch-message-1' }))
      .mockResolvedValue(jsonResponse({}));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ isControlApproverAllowed: vi.fn(async () => true) }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );
    const batchRequest = createPermissionBatchRequest(
      [
        {
          requestId: 'permission-1',
          sourceAgentFolder: 'main_agent',
          targetJid: 'dc:channel-1',
          toolName: 'RunCommand',
        },
        {
          requestId: 'permission-2',
          sourceAgentFolder: 'main_agent',
          targetJid: 'dc:channel-1',
          toolName: 'RunCommand',
        },
      ],
      ['1. Command (git status)', '2. Command (git diff)'],
    );

    await channel.connect();
    const approval = channel
      .requestPermissionApproval('dc:channel-1', batchRequest)
      .then(requirePermissionDecision);
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        'https://discord.com/api/v10/channels/channel-1/messages',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-review',
        token: 'token-review',
        type: 3,
        channel_id: 'channel-1',
        data: {
          custom_id: permissionCustomId(
            latestDiscordPermissionAlias(),
            'allow_persistent_rule',
          ),
        },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });

    await expect(approval).resolves.toMatchObject({
      approved: true,
      batchDecision: 'review_each',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages/batch-message-1',
      expect.objectContaining({
        method: 'DELETE',
      }),
    );
    await channel.disconnect();
  });

  it('clears a live Discord batch prompt when its post-send binding is already resolved', async () => {
    durabilityMocks.bindPendingPermissionInteractionMessage
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ id: 'batch-message-1' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const batch = createPermissionBatchRequest(
      [
        {
          requestId: 'permission-1',
          sourceAgentFolder: 'main_agent',
          targetJid: 'dc:channel-1',
          toolName: 'RunCommand',
        },
        {
          requestId: 'permission-2',
          sourceAgentFolder: 'main_agent',
          targetJid: 'dc:channel-1',
          toolName: 'RunCommand',
        },
      ],
      ['1. Command', '2. File action'],
    );
    const onPromptDelivered = vi.fn();

    await expect(
      channel.requestPermissionApproval(
        'dc:channel-1',
        batch,
        onPromptDelivered,
      ),
    ).resolves.toMatchObject({
      kind: 'delivery_failure',
      code: 'provider_failed',
      retryable: false,
      delivered: 'unknown',
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(
      durabilityMocks.bindPendingPermissionInteractionMessage,
    ).toHaveBeenCalledTimes(2);
    expect(onPromptDelivered).not.toHaveBeenCalled();
    expect((channel as any).interactions.pendingPermissions.size).toBe(0);
  });

  it('propagates a typed Discord post-send binding failure and retains the live waiter', async () => {
    const persistenceError =
      new durabilityMocks.DurableInteractionPersistenceError('binding failed');
    durabilityMocks.bindPendingPermissionInteractionMessage
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(persistenceError);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ id: 'permission-message-1' }),
    );
    const channel = new DiscordChannel('bot-token', 'app-id', opts());

    await expect(
      channel.requestPermissionApproval('dc:channel-1', {
        requestId: 'permission-post-send-persistence-failure',
        sourceAgentFolder: 'main_agent',
        targetJid: 'dc:channel-1',
        toolName: 'RunCommand',
      }),
    ).resolves.toMatchObject({
      kind: 'delivery_failure',
      code: 'provider_failed',
      retryable: false,
      delivered: 'unknown',
    });

    expect((channel as any).interactions.pendingPermissions.size).toBe(0);
    await channel.disconnect();
  });

  it('binds chunked Discord prompts to the final message for restart recovery', async () => {
    durabilityMocks.bindPendingPermissionInteractionMessage
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 'batch-message-1' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'batch-message-2' }));
    const channel = new DiscordChannel('bot-token', 'app-id', opts());
    const batch = createPermissionBatchRequest(
      [
        {
          requestId: 'permission-chunked',
          sourceAgentFolder: 'main_agent',
          targetJid: 'dc:channel-1',
          toolName: 'RunCommand',
        },
      ],
      [`1. ${'x'.repeat(2100)}`],
    );

    await expect(
      channel.requestPermissionApproval('dc:channel-1', batch),
    ).resolves.toMatchObject({
      kind: 'delivery_failure',
      code: 'provider_failed',
      retryable: false,
      delivered: 'unknown',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      durabilityMocks.bindPendingPermissionInteractionMessage,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({ externalMessageId: 'batch-message-2' }),
    );
  });

  it('replaces an approved Discord prompt before releasing after delete failure', async () => {
    let finishPatch!: () => void;
    const patchResponse = new Promise<Response>((resolve) => {
      finishPatch = () => resolve(jsonResponse({}));
    });
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockImplementationOnce(async () => patchResponse);
    const resolve = vi.fn();
    const decision = { approved: true, mode: 'allow_once' } as const;
    const timeout = setTimeout(() => undefined, 60_000);
    const request = {
      requestId: 'permission-1',
      sourceAgentFolder: 'main_agent',
      targetJid: 'dc:channel-1',
      toolName: 'RunCommand',
      toolInput: { command: 'git status' },
    };
    const pending = pendingDiscordPermissionPrompt(
      discordPermissionCallback(request.requestId),
      request,
      { externalMessageId: 'message-1' },
      'channel-1',
      resolve,
      timeout,
    );
    const pendingPermissions = new Map([
      [pending.callback.providerAlias, pending],
    ]);

    const settlement = settleDiscordPermissionPrompt(
      pendingPermissions,
      pending.callback.providerAlias,
      decision,
      { botToken: 'bot-token' },
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://discord.com/api/v10/channels/channel-1/messages/message-1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          content: 'Approved for this run only: Command (git status).',
          components: [],
        }),
      }),
    );
    expect(resolve).not.toHaveBeenCalled();

    finishPatch();
    await expect(settlement).resolves.toBe(true);
    expect(resolve).toHaveBeenCalledWith(decision);
  });

  it('does not release a Discord decision when delete and fallback update fail', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockResolvedValueOnce(new Response('{}', { status: 500 }));
    const resolve = vi.fn();
    const timeout = setTimeout(() => undefined, 60_000);
    const request = {
      requestId: 'permission-terminalization-failure',
      sourceAgentFolder: 'main_agent',
      targetJid: 'dc:channel-1',
      toolName: 'RunCommand',
    };
    const pending = pendingDiscordPermissionPrompt(
      discordPermissionCallback(request.requestId),
      request,
      { externalMessageId: 'message-1' },
      'channel-1',
      resolve,
      timeout,
    );
    const pendingPermissions = new Map([
      [pending.callback.providerAlias, pending],
    ]);

    await expect(
      settleDiscordPermissionPrompt(
        pendingPermissions,
        pending.callback.providerAlias,
        { approved: true, mode: 'allow_once' },
        { botToken: 'bot-token' },
      ),
    ).resolves.toBe(false);

    expect(resolve).not.toHaveBeenCalled();
    expect(pendingPermissions.get(pending.callback.providerAlias)).toBe(
      pending,
    );
    clearTimeout(timeout);
  });

  it('releases the durable claim after failed settlement so a retry click succeeds', async () => {
    let socket!: FakeWebSocket;
    let deleteAttempts = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/gateway/bot')) {
        return jsonResponse({ url: 'wss://gateway.discord.test' });
      }
      if (url.endsWith('/channels/channel-1/messages')) {
        return jsonResponse({ id: 'message-1' });
      }
      if (url.includes('/interactions/')) return jsonResponse({});
      if (url.endsWith('/channels/channel-1/messages/message-1')) {
        if (init?.method === 'DELETE') {
          deleteAttempts += 1;
          return new Response('{}', {
            status: deleteAttempts === 1 ? 500 : 200,
          });
        }
        if (init?.method === 'PATCH') {
          return new Response('{}', { status: 500 });
        }
      }
      return jsonResponse({});
    });
    let heldClaim: { id: string; scope: any } | null = null;
    durabilityMocks.claimPermissionInteractionCallback.mockImplementation(
      async (input: any) => {
        if (heldClaim) return { status: 'already_decided' };
        heldClaim = { id: `claim-${deleteAttempts}`, scope: input.scope };
        return { status: 'claimed', claim: heldClaim };
      },
    );
    durabilityMocks.releasePermissionInteractionCallback.mockImplementation(
      async () => {
        heldClaim = null;
        return true;
      },
    );
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ isControlApproverAllowed: vi.fn(async () => true) }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    const onPromptDelivered = vi.fn();
    const approval = channel
      .requestPermissionApproval(
        'dc:channel-1',
        {
          requestId: 'permission-retry',
          sourceAgentFolder: 'main_agent',
          toolName: 'RunCommand',
          targetJid: 'dc:channel-1',
        },
        onPromptDelivered,
      )
      .then(requirePermissionDecision);
    await vi.waitFor(() => expect(onPromptDelivered).toHaveBeenCalledOnce());

    const click = (id: string) =>
      socket.receive({
        op: 0,
        t: 'INTERACTION_CREATE',
        d: {
          id,
          token: `${id}-token`,
          type: 3,
          channel_id: 'channel-1',
          data: {
            custom_id: permissionCustomId(
              latestDiscordPermissionAlias(),
              'allow_once',
            ),
          },
          member: { user: { id: 'user-1', username: 'Ravi' } },
        },
      });

    click('interaction-first');
    await vi.waitFor(() =>
      expect(
        durabilityMocks.releasePermissionInteractionCallback,
      ).toHaveBeenCalledWith({
        claim: expect.objectContaining({
          scope: expect.objectContaining({
            interactionId: 'permission-retry',
          }),
        }),
      }),
    );
    click('interaction-retry');

    await expect(approval).resolves.toMatchObject({
      approved: true,
      mode: 'allow_once',
    });
    expect(
      durabilityMocks.claimPermissionInteractionCallback,
    ).toHaveBeenCalledTimes(2);
    expect(deleteAttempts).toBe(2);
    await channel.disconnect();
  });

  it('settles the final component-bearing message for chunked batch prompts', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({}));
    const batchRequest = createPermissionBatchRequest(
      [
        {
          requestId: 'permission-1',
          sourceAgentFolder: 'main_agent',
          targetJid: 'dc:channel-1',
          toolName: 'RunCommand',
        },
        {
          requestId: 'permission-2',
          sourceAgentFolder: 'main_agent',
          targetJid: 'dc:channel-1',
          toolName: 'RunCommand',
        },
      ],
      ['1. Command (git status)', '2. Command (git diff)'],
    );
    const timeout = setTimeout(() => undefined, 60_000);
    const pending = pendingDiscordPermissionPrompt(
      discordPermissionCallback(batchRequest.requestId),
      batchRequest,
      {
        externalMessageId: 'batch-message-1',
        externalMessageIds: ['batch-message-1', 'batch-message-2'],
      },
      'channel-1',
      vi.fn(),
      timeout,
    );

    await expect(
      consumeDiscordPermissionPrompt(
        pending,
        { botToken: 'bot-token' },
        { approved: false, mode: 'cancel' },
      ),
    ).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages/batch-message-2',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          content: 'Canceled: Review 2 permission requests. Nothing changed.',
          components: [],
        }),
      }),
    );
    clearTimeout(timeout);
  });

  it('edits a timed-out Discord prompt to a minimal receipt', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({}));
    const timeout = setTimeout(() => undefined, 60_000);
    const pending = pendingDiscordPermissionPrompt(
      discordPermissionCallback('permission-timeout'),
      {
        requestId: 'permission-timeout',
        sourceAgentFolder: 'main_agent',
        targetJid: 'dc:channel-1',
        toolName: 'RunCommand',
      },
      { externalMessageId: 'message-timeout' },
      'channel-1',
      vi.fn(),
      timeout,
    );

    await consumeDiscordPermissionPrompt(
      pending,
      { botToken: 'bot-token' },
      {
        approved: false,
        mode: 'cancel',
        reason: 'timed out',
      },
    );

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/channel-1/messages/message-timeout',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          content: 'Permission request timed out.',
          components: [],
        }),
      }),
    );
    clearTimeout(timeout);
  });

  it('shows Discord full permission payload only in an ephemeral interaction response', async () => {
    let socket!: FakeWebSocket;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const isControlApproverAllowed = vi.fn(async () => true);
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ isControlApproverAllowed }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );
    const command = 'npm test -- --runInBand';

    await channel.connect();
    const approval = channel
      .requestPermissionApproval('dc:channel-1', {
        requestId: 'permission-1',
        sourceAgentFolder: 'main_agent',
        toolName: 'RunCommand',
        toolInput: { command },
        targetJid: 'dc:channel-1',
        approvalContextJid: 'dc:approval-context',
      })
      .then(requirePermissionDecision);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const promptCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/channels/channel-1/messages'),
    );
    const promptBody = JSON.parse(
      String((promptCall?.[1] as RequestInit | undefined)?.body),
    ) as {
      content: string;
      components: Array<{
        components: Array<{ label: string; custom_id: string }>;
      }>;
    };
    const providerAlias = latestDiscordPermissionAlias();
    expect(promptBody.content).not.toContain(command);
    expect(promptBody.components.flatMap((row) => row.components)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'View full command',
          custom_id: `gantry:perm_full:${providerAlias}`,
        }),
      ]),
    );

    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-full-view',
        token: 'token-full-view',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: `gantry:perm_full:${providerAlias}` },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(
      fetchMock.mock.calls
        .filter(([url]) =>
          String(url).endsWith(
            '/interactions/interaction-full-view/token-full-view/callback',
          ),
        )
        .map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual([{ type: 5, data: { flags: 64 } }]);
    const fullViewCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes(
        '/webhooks/app-id/token-full-view/messages/@original',
      ),
    );
    expect(fullViewCall).toBeTruthy();
    expect(JSON.parse(String((fullViewCall?.[1] as RequestInit).body))).toEqual(
      {
        content: `Full command\n\`\`\`\n${command}\n\`\`\``,
        allowed_mentions: { parse: [] },
      },
    );
    expect(isControlApproverAllowed).toHaveBeenCalledWith({
      providerId: 'discord',
      conversationJid: 'dc:approval-context',
      userId: 'user-1',
      sourceAgentFolder: 'main_agent',
      decisionPolicy: 'same_channel',
    });

    await channel.disconnect();
    await expect(approval).resolves.toMatchObject({
      approved: false,
      mode: 'cancel',
    });
    vi.restoreAllMocks();
  });

  it('shows durable Discord full permission payload after channel restart', async () => {
    let socket!: FakeWebSocket;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockResolvedValue(jsonResponse({ id: 'message-1' }));
    durabilityMocks.findDurablePermissionInteractionByRequestId.mockResolvedValue(
      {
        sourceAgentFolder: 'main_agent',
        targetJid: 'dc:channel-1',
        decisionPolicy: 'same_channel',
        fullView: {
          label: 'View full command',
          title: 'Full command',
          filename: 'permission-command.txt',
          content: 'git status --short',
        },
      },
    );
    durabilityMocks.findDurablePermissionInteractionByPromptMessage.mockResolvedValue(
      {
        scope: {
          appId: 'default',
          sourceAgentFolder: 'main_agent',
          interactionId: 'permission-1',
        },
        providerAlias: 'alias-permission-1',
        matchKind: 'individual',
      },
    );
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ isControlApproverAllowed: vi.fn(async () => true) }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-full-view',
        token: 'token-full-view',
        type: 3,
        channel_id: 'channel-1',
        message: { id: 'message-1' },
        data: { custom_id: 'gantry:perm_full:alias-permission-1' },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(
      fetchMock.mock.calls
        .filter(([url]) =>
          String(url).endsWith(
            '/interactions/interaction-full-view/token-full-view/callback',
          ),
        )
        .map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual([{ type: 5, data: { flags: 64 } }]);
    const fullViewCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes(
        '/webhooks/app-id/token-full-view/messages/@original',
      ),
    );
    expect(fullViewCall).toBeTruthy();
    expect(JSON.parse(String((fullViewCall?.[1] as RequestInit).body))).toEqual(
      {
        content: 'Full command\n```\ngit status --short\n```',
        allowed_mentions: { parse: [] },
      },
    );

    await channel.disconnect();
    vi.restoreAllMocks();
  });

  it('rejects unknown Discord approval callbacks', () => {
    expect(
      parsePermissionCustomId('gantry:perm:permission-1:unknown_mode'),
    ).toBeNull();
  });

  it('resolves user questions from authorized Discord button clicks', async () => {
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValueOnce(
      'question-question-1-0',
    );
    let socket!: FakeWebSocket;
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ isControlApproverAllowed: vi.fn(async () => true) }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    const onPromptDelivered = vi.fn();
    const answer = channel.requestUserAnswer(
      'dc:channel-1',
      {
        requestId: 'question-1',
        sourceAgentFolder: 'main_agent',
        targetJid: 'dc:channel-1',
        questions: [
          {
            header: 'mode',
            question: 'Choose mode',
            multiSelect: false,
            options: [
              { label: 'Fast', description: 'Use the fast path' },
              { label: 'Careful', description: 'Use the careful path' },
            ],
          },
        ],
      },
      onPromptDelivered,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onPromptDelivered).toHaveBeenCalledWith('message-1', 0);
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-1',
        token: 'token-1',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: 'gantry:q:question-question-1-0:1' },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });

    await expect(answer).resolves.toEqual({
      requestId: 'question-1',
      answers: { 'Choose mode': 'Careful' },
      answeredBy: 'user-1',
    });
    await channel.disconnect();
    vi.restoreAllMocks();
  });

  it('waits for every Discord question before resolving answers', async () => {
    vi.spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('question-question-1-0')
      .mockReturnValueOnce('question-question-1-1');
    let socket!: FakeWebSocket;
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ url: 'wss://gateway.discord.test' }),
      )
      .mockImplementation(async () => jsonResponse({ id: 'message-1' }));
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ isControlApproverAllowed: vi.fn(async () => true) }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    const answer = channel.requestUserAnswer('dc:channel-1', {
      requestId: 'question-1',
      sourceAgentFolder: 'main_agent',
      targetJid: 'dc:channel-1',
      questions: [
        {
          header: 'mode',
          question: 'Choose mode',
          multiSelect: false,
          options: [{ label: 'Fast', description: 'Use the fast path' }],
        },
        {
          header: 'tone',
          question: 'Choose tone',
          multiSelect: false,
          options: [{ label: 'Direct', description: 'Use direct wording' }],
        },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-1',
        token: 'token-1',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: 'gantry:q:question-question-1-0:0' },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-2',
        token: 'token-2',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: 'gantry:q:question-question-1-1:0' },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });

    await expect(answer).resolves.toEqual({
      requestId: 'question-1',
      answers: { 'Choose mode': 'Fast', 'Choose tone': 'Direct' },
      answeredBy: 'user-1',
    });
    await channel.disconnect();
    vi.restoreAllMocks();
  });

  it('resolves Discord multi-select questions only after Done', async () => {
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValueOnce(
      'question-question-multi-0',
    );
    let socket!: FakeWebSocket;
    const events: string[] = [];
    const localSelectionsBeforePersistence: Array<string[] | undefined> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === 'https://discord.com/api/v10/gateway/bot') {
        return jsonResponse({ url: 'wss://gateway.discord.test' });
      }
      const interactionId = /\/interactions\/(interaction-\d+)\//.exec(
        url,
      )?.[1];
      if (interactionId) events.push(`defer:${interactionId}`);
      const token = /webhooks\/app-id\/token-(\d+)\/messages/.exec(url)?.[1];
      if (token) events.push(`ack:interaction-${token}`);
      return jsonResponse({ id: 'message-1' });
    });
    durabilityMocks.resolveDurableQuestionInteractionByRequestId.mockImplementation(
      async (input: { optionIndex?: number }) => {
        const pending = [
          ...(channel as any).interactions.pendingQuestions.values(),
        ][0];
        localSelectionsBeforePersistence.push(pending.answers['Which checks?']);
        events.push(`persist:${input.optionIndex}`);
        return true;
      },
    );
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ isControlApproverAllowed: vi.fn(async () => true) }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    const answer = channel.requestUserAnswer('dc:channel-1', {
      requestId: 'question-multi',
      sourceAgentFolder: 'main_agent',
      targetJid: 'dc:channel-1',
      questions: [
        {
          header: 'checks',
          question: 'Which checks?',
          multiSelect: true,
          options: [
            { label: 'Unit', description: 'Run unit tests' },
            { label: 'Typecheck', description: 'Run typecheck' },
          ],
        },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-1',
        token: 'token-1',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: 'gantry:q:question-question-multi-0:0' },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-2',
        token: 'token-2',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: 'gantry:q:question-question-multi-0:1' },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-3',
        token: 'token-3',
        type: 3,
        channel_id: 'channel-1',
        data: { custom_id: 'gantry:q:question-question-multi-0:-1' },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });

    await expect(answer).resolves.toEqual({
      requestId: 'question-multi',
      answers: { 'Which checks?': ['Unit', 'Typecheck'] },
      answeredBy: 'user-1',
    });
    expect(localSelectionsBeforePersistence).toEqual([undefined, ['Unit']]);
    // Only the deferred response edit confirms a persisted selection.
    expect(events.slice(0, 6)).toEqual([
      'defer:interaction-1',
      'persist:0',
      'ack:interaction-1',
      'defer:interaction-2',
      'persist:1',
      'ack:interaction-2',
    ]);
    await channel.disconnect();
    vi.restoreAllMocks();
  });

  it('routes recovered Discord clicks through application orchestrator transport hooks', async () => {
    let socket!: FakeWebSocket;
    let acked = false;
    const events: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === 'https://discord.com/api/v10/gateway/bot') {
        return jsonResponse({ url: 'wss://gateway.discord.test' });
      }
      if (url.includes('/interactions/')) {
        events.push('ack');
        acked = true;
      }
      if (url === 'https://discord.com/api/v10/channels/thread-1') {
        events.push('context');
        return jsonResponse({
          id: 'thread-1',
          type: 11,
          parent_id: 'parent-1',
        });
      }
      return jsonResponse({});
    });
    const durable = {
      requestId: 'batch:permission-1:2',
      batchCallbackId: 'batch:permission-1:2',
      sourceAgentFolder: 'main_agent',
      targetJid: 'dc:parent-1',
      approvalContextJid: 'dc:parent-1',
      threadId: 'thread-1',
      decisionPolicy: 'same_channel',
      decisionOptions: ['allow_persistent_rule', 'cancel'],
      request: {
        requestId: 'permission-1',
        sourceAgentFolder: 'main_agent',
        targetJid: 'dc:parent-1',
        decisionPolicy: 'same_channel',
        toolName: 'Bash',
      },
      claim: {
        id: 'review-each-expired',
        scope: {
          appId: 'default',
          sourceAgentFolder: 'main_agent',
          interactionId: 'batch:permission-1:2',
        },
        intent: {
          mode: 'cancel',
          approverRef: 'system',
          decidedAt: '2026-07-19T00:00:00.000Z',
        },
        match: {
          kind: 'batch',
          canonicalId: 'batch:permission-1:2',
          providerAliases: ['alias-batch'],
        },
      },
    } as any;
    durabilityMocks.recoverDurablePermissionDecision.mockImplementation(
      async (hooks: any) => {
        expect(acked).toBe(true);
        events.push('orchestrator');
        expect(hooks.locator).toEqual({
          kind: 'message',
          appId: 'default',
          provider: 'discord',
          conversationId: 'parent-1',
          externalMessageId: 'message-1',
          threadId: 'thread-1',
          providerAlias: 'alias-batch',
        });
        expect(hooks.surfaceJid).toBe('dc:parent-1');
        await expect(hooks.authorize(durable)).resolves.toBe(true);
        await expect(
          hooks.terminalize({
            status: 'resolved',
            request: durable.request,
            context: durable,
            decision: {
              approved: false,
              mode: 'cancel',
              decidedBy: 'system',
              reason: 'canceled',
              permissionCallbackClaim: {
                id: durable.claim.id,
                scope: durable.claim.scope,
              },
            },
          }),
        ).resolves.toBe(true);
        await hooks.feedback('Decision recorded.');
        return 'resolved';
      },
    );
    const isControlApproverAllowed = vi.fn(async () => true);
    const channel = new DiscordChannel(
      'bot-token',
      'app-id',
      opts({ isControlApproverAllowed }),
      (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    );

    await channel.connect();
    socket.receive({
      op: 0,
      t: 'INTERACTION_CREATE',
      d: {
        id: 'interaction-1',
        token: 'token-1',
        type: 3,
        channel_id: 'thread-1',
        message: { id: 'message-1' },
        data: {
          custom_id: permissionCustomId('alias-batch', 'allow_persistent_rule'),
        },
        member: { user: { id: 'user-1', username: 'Ravi' } },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(
      durabilityMocks.recoverDurablePermissionDecision,
    ).toHaveBeenCalledOnce();
    expect(isControlApproverAllowed).toHaveBeenCalledWith({
      providerId: 'discord',
      conversationJid: 'dc:parent-1',
      threadId: 'thread-1',
      userId: 'user-1',
      sourceAgentFolder: 'main_agent',
      decisionPolicy: 'same_channel',
    });
    expect(events.slice(0, 3)).toEqual(['ack', 'context', 'orchestrator']);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://discord.com/api/v10/channels/thread-1/messages/message-1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          content: 'Canceled: exact command access. Nothing changed.',
          components: [],
        }),
      }),
    );
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://discord.com/api/v10/webhooks/app-id/token-1/messages/@original',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          content: 'Decision recorded.',
          allowed_mentions: { parse: [] },
        }),
      }),
    );
    await channel.disconnect();
    vi.restoreAllMocks();
  });
});
