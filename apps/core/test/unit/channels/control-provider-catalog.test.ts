import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BuiltInControlChannelProviderCatalog,
  RuntimeSecretConversationDiscovery,
} from '@core/channels/control-provider-catalog.js';
import type { ProviderAccount } from '@core/domain/provider/provider.js';
import type { RuntimeSecretProvider } from '@core/domain/ports/runtime-secret-provider.js';

const mocks = vi.hoisted(() => ({
  listTelegramRecentChats: vi.fn(async () => ({
    ok: true,
    chats: [
      {
        chatJid: 'telegram-chat-1',
        chatTitle: 'Engineering',
        chatType: 'group',
      },
    ],
  })),
  listTeamsChannels: vi.fn(async () => ({
    ok: true,
    channels: [
      {
        chatJid: 'teams:19:general@thread.tacv2',
        chatTitle: 'Engineering / General',
        teamId: 'team-1',
        channelId: '19:general@thread.tacv2',
        channelType: 'standard',
      },
    ],
  })),
  discoverSlack: vi.fn(
    async (
      _input: unknown,
    ): Promise<
      import('@core/application/provider-conversations/provider-conversation-control-use-cases.js').DiscoveredConversationPage
    > => ({
      items: [
        {
          externalId: 'C123',
          title: 'Engineering',
          kind: 'channel' as const,
          joined: true,
          externalRef: { kind: 'conversation' as const, value: 'C123' },
        },
      ],
      nextCursor: null as string | null,
    }),
  ),
  listDiscordChannels: vi.fn(async () => ({
    ok: true,
    channels: [
      {
        chatJid: 'dc:1234567890',
        chatTitle: 'Engineering / #general',
        guildId: '987654321',
        channelId: '1234567890',
        channelType: 'text',
      },
    ],
  })),
}));

vi.mock('@core/cli/telegram-chat-discovery.js', () => ({
  listTelegramRecentChats: mocks.listTelegramRecentChats,
}));

vi.mock('@core/channels/slack/setup-discovery.js', () => ({
  SlackSetupDiscoveryClient: class {
    discover = mocks.discoverSlack;
  },
}));

function providerAccount(
  runtimeSecretRefs: Record<string, string>,
): ProviderAccount {
  return {
    id: 'provider-account-1',
    appId: 'app-one',
    agentId: 'agent-one',
    providerId: 'telegram',
    label: 'Telegram',
    status: 'active',
    config: {},
    runtimeSecretRefs,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  } as ProviderAccount;
}

function secrets(values: Record<string, string>): RuntimeSecretProvider {
  return {
    getSecret(ref) {
      const key = (ref.ref ?? ref.env ?? '').replace(/^[^:]+:/, '');
      const value = values[key];
      if (!value) throw new Error(`Missing ${key}`);
      return value;
    },
    getOptionalSecret(ref) {
      const key = (ref.ref ?? ref.env ?? '').replace(/^[^:]+:/, '');
      return values[key];
    },
  };
}

function teamsDiscoveryClient() {
  return {
    validateCredentials: vi.fn(),
    verifyChannel: vi.fn(),
    listChannels: mocks.listTeamsChannels,
  };
}

function discordDiscoveryClient() {
  return {
    validateCredentials: vi.fn(),
    verifyChannel: vi.fn(),
    registerGantryCommand: vi.fn(),
    listChannels: mocks.listDiscordChannels,
  };
}

describe('RuntimeSecretConversationDiscovery', () => {
  beforeEach(() => {
    mocks.listTelegramRecentChats.mockClear();
    mocks.listTeamsChannels.mockClear();
    mocks.discoverSlack.mockClear();
    mocks.listDiscordChannels.mockClear();
  });

  it('does not fall back to preferred host env names when refs are empty', async () => {
    const discovery = new RuntimeSecretConversationDiscovery(
      secrets({ TELEGRAM_BOT_TOKEN: 'host-token' }),
    );

    await expect(
      discovery.discover({
        providerAccount: providerAccount({}),
        limit: 10,
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(mocks.listTelegramRecentChats).not.toHaveBeenCalled();
  });

  it('uses referenced runtime secrets for provider discovery', async () => {
    const discovery = new RuntimeSecretConversationDiscovery(
      secrets({ TELEGRAM_BOT_TOKEN: 'ref-token' }),
    );

    await expect(
      discovery.discover({
        providerAccount: providerAccount({
          bot_token: 'env:TELEGRAM_BOT_TOKEN',
        }),
        limit: 10,
      }),
    ).resolves.toEqual({
      items: [
        expect.objectContaining({
          externalId: 'telegram-chat-1',
          kind: 'group',
        }),
      ],
      nextCursor: null,
    });
    expect(mocks.listTelegramRecentChats).toHaveBeenCalledWith({
      token: 'ref-token',
      limit: 10,
    });
  });

  it('discovers Teams channels from referenced runtime secrets', async () => {
    const discovery = new RuntimeSecretConversationDiscovery(
      secrets({
        TEAMS_CLIENT_ID: 'client-id',
        TEAMS_CLIENT_SECRET: 'client-secret',
        TEAMS_TENANT_ID: 'tenant-id',
      }),
      teamsDiscoveryClient(),
    );
    const teamsInstallation = {
      ...providerAccount({
        client_id: 'env:TEAMS_CLIENT_ID',
        client_secret: 'env:TEAMS_CLIENT_SECRET',
        tenant_id: 'env:TEAMS_TENANT_ID',
      }),
      providerId: 'teams' as never,
      label: 'Teams',
    } as ProviderAccount;

    await expect(
      discovery.discover({
        providerAccount: teamsInstallation,
        limit: 10,
      }),
    ).resolves.toEqual({
      items: [
        expect.objectContaining({
          externalId: '19:general@thread.tacv2',
          title: 'Engineering / General',
          kind: 'channel',
          joined: true,
          externalRef: {
            kind: 'conversation',
            value: '19:general@thread.tacv2',
          },
        }),
      ],
      nextCursor: null,
    });
    expect(mocks.listTeamsChannels).toHaveBeenCalledWith({
      credentials: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        tenantId: 'tenant-id',
      },
      limit: 10,
      includeArchived: undefined,
    });
  });

  it('uses the referenced Slack account secret for discovery', async () => {
    const discovery = new RuntimeSecretConversationDiscovery(
      secrets({ SLACK_BOT_TOKEN: 'xoxb-token' }),
    );
    const slackConnection = {
      ...providerAccount({ bot_token: 'env:SLACK_BOT_TOKEN' }),
      providerId: 'slack' as never,
      label: 'Slack',
    } as ProviderAccount;

    await expect(
      discovery.discover({
        providerAccount: slackConnection,
        limit: 10,
      }),
    ).resolves.toEqual({
      items: [
        {
          externalId: 'C123',
          title: 'Engineering',
          kind: 'channel',
          joined: true,
          externalRef: { kind: 'conversation', value: 'C123' },
        },
      ],
      nextCursor: null,
    });
    expect(mocks.discoverSlack).toHaveBeenCalledWith({
      botToken: 'xoxb-token',
      limit: 10,
      includeArchived: undefined,
      cursor: undefined,
    });
  });

  it('discovers Discord channels from referenced runtime secrets', async () => {
    const discovery = new RuntimeSecretConversationDiscovery(
      secrets({
        DISCORD_BOT_TOKEN: 'discord-token',
        DISCORD_APPLICATION_ID: '123456789',
      }),
      teamsDiscoveryClient(),
      discordDiscoveryClient(),
    );
    const discordConnection = {
      ...providerAccount({
        bot_token: 'env:DISCORD_BOT_TOKEN',
        application_id: 'env:DISCORD_APPLICATION_ID',
      }),
      providerId: 'discord' as never,
      label: 'Discord',
    } as ProviderAccount;

    await expect(
      discovery.discover({
        providerAccount: discordConnection,
        limit: 10,
      }),
    ).resolves.toEqual({
      items: [
        {
          externalId: '1234567890',
          title: 'Engineering / #general',
          kind: 'channel',
          joined: true,
          externalRef: { kind: 'conversation', value: '1234567890' },
        },
      ],
      nextCursor: null,
    });
    expect(mocks.listDiscordChannels).toHaveBeenCalledWith({
      credentials: {
        botToken: 'discord-token',
        applicationId: '123456789',
      },
      limit: 10,
    });
  });

  it('fails Teams discovery when required runtime secret refs are missing', async () => {
    const discovery = new RuntimeSecretConversationDiscovery(
      secrets({
        TEAMS_CLIENT_ID: 'client-id',
        TEAMS_CLIENT_SECRET: 'client-secret',
        TEAMS_TENANT_ID: 'tenant-id',
      }),
      teamsDiscoveryClient(),
    );
    const teamsInstallation = {
      ...providerAccount({
        client_id: 'env:TEAMS_CLIENT_ID',
        tenant_id: 'env:TEAMS_TENANT_ID',
      }),
      providerId: 'teams' as never,
      label: 'Teams',
    } as ProviderAccount;

    await expect(
      discovery.discover({
        providerAccount: teamsInstallation,
        limit: 10,
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: 'provider connection does not reference client_secret',
    });
    expect(mocks.listTeamsChannels).not.toHaveBeenCalled();
  });

  it('filters discovered conversations by query after canonicalizing ids', async () => {
    mocks.discoverSlack.mockResolvedValueOnce({
      items: [
        {
          externalId: 'C123',
          title: 'Engineering',
          kind: 'channel',
          joined: true,
          externalRef: { kind: 'conversation', value: 'C123' },
        },
        {
          externalId: 'C999',
          title: 'Marketing',
          kind: 'channel',
          joined: false,
          externalRef: { kind: 'conversation', value: 'C999' },
        },
      ],
      nextCursor: 'next',
    });
    const discovery = new RuntimeSecretConversationDiscovery(
      secrets({ SLACK_BOT_TOKEN: 'xoxb-token' }),
    );
    const slackConnection = {
      ...providerAccount({ bot_token: 'env:SLACK_BOT_TOKEN' }),
      providerId: 'slack' as never,
      label: 'Slack',
    } as ProviderAccount;

    await expect(
      discovery.discover({
        providerAccount: slackConnection,
        query: 'eng',
        limit: 10,
      }),
    ).resolves.toEqual({
      items: [
        expect.objectContaining({
          externalId: 'C123',
          title: 'Engineering',
        }),
      ],
      nextCursor: 'next',
    });
  });

  it('threads archive controls through Slack discovery and filters archived rows', async () => {
    mocks.discoverSlack.mockResolvedValueOnce({
      items: [
        {
          externalId: 'C123',
          title: 'Engineering',
          kind: 'channel',
          joined: true,
          status: 'archived',
          externalRef: { kind: 'conversation', value: 'C123' },
        },
        {
          externalId: 'C999',
          title: 'Operations',
          kind: 'channel',
          joined: false,
          externalRef: { kind: 'conversation', value: 'C999' },
        },
      ],
      nextCursor: null,
    });
    const discovery = new RuntimeSecretConversationDiscovery(
      secrets({ SLACK_BOT_TOKEN: 'xoxb-token' }),
    );
    const slackConnection = {
      ...providerAccount({ bot_token: 'env:SLACK_BOT_TOKEN' }),
      providerId: 'slack' as never,
      label: 'Slack',
    } as ProviderAccount;

    await expect(
      discovery.discover({
        providerAccount: slackConnection,
        includeArchived: false,
        limit: 10,
      }),
    ).resolves.toEqual({
      items: [
        expect.objectContaining({
          externalId: 'C999',
          title: 'Operations',
        }),
      ],
      nextCursor: null,
    });
    expect(mocks.discoverSlack).toHaveBeenCalledWith({
      botToken: 'xoxb-token',
      limit: 10,
      includeArchived: false,
      cursor: undefined,
    });
  });

  it('preserves archived Teams status when archive inclusion is requested', async () => {
    mocks.listTeamsChannels.mockResolvedValueOnce({
      ok: true,
      channels: [
        {
          chatJid: 'teams:19:archived@thread.tacv2',
          chatTitle: 'Engineering / Old',
          teamId: 'team-1',
          channelId: '19:archived@thread.tacv2',
          channelType: 'standard',
          isArchived: true,
        },
      ],
    });
    const discovery = new RuntimeSecretConversationDiscovery(
      secrets({
        TEAMS_CLIENT_ID: 'client-id',
        TEAMS_CLIENT_SECRET: 'client-secret',
        TEAMS_TENANT_ID: 'tenant-id',
      }),
      teamsDiscoveryClient(),
    );
    const teamsInstallation = {
      ...providerAccount({
        client_id: 'env:TEAMS_CLIENT_ID',
        client_secret: 'env:TEAMS_CLIENT_SECRET',
        tenant_id: 'env:TEAMS_TENANT_ID',
      }),
      providerId: 'teams' as never,
      label: 'Teams',
    } as ProviderAccount;

    await expect(
      discovery.discover({
        providerAccount: teamsInstallation,
        includeArchived: true,
        limit: 10,
      }),
    ).resolves.toEqual({
      items: [
        expect.objectContaining({
          externalId: '19:archived@thread.tacv2',
          status: 'archived',
        }),
      ],
      nextCursor: null,
    });
    expect(mocks.listTeamsChannels).toHaveBeenCalledWith({
      credentials: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        tenantId: 'tenant-id',
      },
      limit: 10,
      includeArchived: true,
    });
  });
});

describe('BuiltInControlChannelProviderCatalog', () => {
  it('advertises Discord setup/discovery runtime support', () => {
    const catalog = new BuiltInControlChannelProviderCatalog();

    const discord = catalog
      .listProviders()
      .find((provider) => provider.id === 'discord');

    expect(discord).toEqual(
      expect.objectContaining({
        id: 'discord',
        displayName: 'Discord',
        capabilityFlags: expect.arrayContaining(['setup', 'discover']),
        allowedRuntimeSecretKeys: ['bot_token', 'application_id'],
      }),
    );
    expect(discord?.capabilityFlags).not.toContain('install');
    expect(discord?.capabilityFlags).not.toContain('runtime-placeholder');
  });

  it('advertises Teams setup and discovery without an automatic install action', () => {
    const catalog = new BuiltInControlChannelProviderCatalog();

    const teams = catalog
      .listProviders()
      .find((provider) => provider.id === 'teams');

    expect(teams).toEqual(
      expect.objectContaining({
        id: 'teams',
        displayName: 'Teams',
        capabilityFlags: expect.arrayContaining(['setup', 'discover']),
      }),
    );
    expect(teams?.capabilityFlags).not.toContain('install');
    expect(teams?.capabilityFlags).not.toContain('placeholder');
  });
});
