import { describe, expect, it, vi } from 'vitest';

import * as providerConversationControls from '@core/application/provider-conversations/provider-conversation-control-use-cases.js';
import { ApplicationError } from '@core/application/common/application-error.js';

const iso = '2026-05-02T00:00:00.000Z';
const DiscoverProviderConversationsService =
  providerConversationControls.DiscoverProviderConversationsService;
const ConversationInstallControlService =
  providerConversationControls.ConversationInstallControlService;
const ProviderAccountControlService =
  providerConversationControls.ProviderAccountControlService;

describe('ProviderAccountControlService', () => {
  it('preserves null external refs when updating provider accounts', async () => {
    const providerAccount = {
      id: 'provider-account-1',
      appId: 'default',
      agentId: 'main_agent',
      providerId: 'telegram',
      externalIdentityRef: {
        kind: 'provider_account',
        value: 'stale-ref',
      },
      label: 'Telegram',
      status: 'active',
      config: {},
      runtimeSecretRefs: { bot_token: 'env:TELEGRAM_BOT_TOKEN' },
      createdAt: iso,
      updatedAt: iso,
    };
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => providerAccount),
      updateProviderAccount: vi.fn(async () => ({
        ...providerAccount,
        externalIdentityRef: undefined,
      })),
    };
    const service = new ProviderAccountControlService({
      agents: { getAgent: vi.fn() } as never,
      providerAccounts: providerAccounts as never,
      providers: { listProviders: vi.fn(async () => []) },
      ids: { generate: vi.fn(() => 'id-1') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await service.update({
      appId: 'default' as never,
      providerAccountId: 'provider-account-1' as never,
      patch: { externalInstallationRef: null },
    });

    expect(providerAccounts.updateProviderAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({ externalIdentityRef: null }),
      }),
    );
  });

  it('accepts AWS Secrets Manager runtime refs with deployment-owned names', async () => {
    const providerAccount = {
      id: 'provider-account-1',
      appId: 'default',
      agentId: 'main_agent',
      providerId: 'slack',
      externalIdentityRef: undefined,
      label: 'Slack',
      status: 'active',
      config: {},
      runtimeSecretRefs: { bot_token: 'env:SLACK_BOT_TOKEN' },
      createdAt: iso,
      updatedAt: iso,
    };
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => providerAccount),
      updateProviderAccount: vi.fn(async () => providerAccount),
    };
    const service = new ProviderAccountControlService({
      agents: { getAgent: vi.fn() } as never,
      providerAccounts: providerAccounts as never,
      providers: {
        listProviders: vi.fn(async () => [
          {
            id: 'slack',
            displayName: 'Slack',
            allowedRuntimeSecretKeys: ['bot_token', 'app_token'],
          },
        ]),
      } as never,
      ids: { generate: vi.fn(() => 'id-1') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await service.update({
      appId: 'default' as never,
      providerAccountId: 'provider-account-1' as never,
      patch: {
        runtimeSecretRefs: { bot_token: 'aws-sm:prod/slack/bot' },
      },
    });

    expect(providerAccounts.updateProviderAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({
          runtimeSecretRefs: { bot_token: 'aws-sm:prod/slack/bot' },
        }),
      }),
    );
  });

  it('accepts custom env runtime refs for provider secret slots', async () => {
    const providerAccount = {
      id: 'provider-account-1',
      appId: 'default',
      agentId: 'main_agent',
      providerId: 'slack',
      externalIdentityRef: undefined,
      label: 'Slack',
      status: 'active',
      config: {},
      runtimeSecretRefs: { bot_token: 'env:SLACK_BOT_TOKEN' },
      createdAt: iso,
      updatedAt: iso,
    };
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => providerAccount),
      updateProviderAccount: vi.fn(async () => providerAccount),
    };
    const service = new ProviderAccountControlService({
      agents: { getAgent: vi.fn() } as never,
      providerAccounts: providerAccounts as never,
      providers: {
        listProviders: vi.fn(async () => [
          {
            id: 'slack',
            displayName: 'Slack',
            allowedRuntimeSecretKeys: ['bot_token', 'app_token'],
          },
        ]),
      } as never,
      ids: { generate: vi.fn(() => 'id-1') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await service.update({
      appId: 'default' as never,
      providerAccountId: 'provider-account-1' as never,
      patch: {
        runtimeSecretRefs: { bot_token: 'env:CUSTOM_SLACK_BOT_TOKEN' },
      },
    });

    expect(providerAccounts.updateProviderAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({
          runtimeSecretRefs: { bot_token: 'env:CUSTOM_SLACK_BOT_TOKEN' },
        }),
      }),
    );
  });

  it('rejects forbidden env runtime refs before saving provider accounts', async () => {
    const providerAccount = {
      id: 'provider-account-1',
      appId: 'default',
      agentId: 'main_agent',
      providerId: 'slack',
      externalIdentityRef: undefined,
      label: 'Slack',
      status: 'active',
      config: {},
      runtimeSecretRefs: { bot_token: 'env:SLACK_BOT_TOKEN' },
      createdAt: iso,
      updatedAt: iso,
    };
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => providerAccount),
      updateProviderAccount: vi.fn(async () => providerAccount),
    };
    const service = new ProviderAccountControlService({
      agents: { getAgent: vi.fn() } as never,
      providerAccounts: providerAccounts as never,
      providers: {
        listProviders: vi.fn(async () => [
          {
            id: 'slack',
            displayName: 'Slack',
            allowedRuntimeSecretKeys: ['bot_token', 'app_token'],
          },
        ]),
      } as never,
      ids: { generate: vi.fn(() => 'id-1') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await expect(
      service.update({
        appId: 'default' as never,
        providerAccountId: 'provider-account-1' as never,
        patch: {
          runtimeSecretRefs: { bot_token: 'env:OPENAI_API_KEY' },
        },
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: expect.stringContaining('OPENAI_API_KEY is not allowed'),
    });
    expect(providerAccounts.updateProviderAccount).not.toHaveBeenCalled();
  });

  it('rejects unrelated env runtime refs before saving provider accounts', async () => {
    const providerAccount = {
      id: 'provider-account-1',
      appId: 'default',
      agentId: 'main_agent',
      providerId: 'slack',
      externalIdentityRef: undefined,
      label: 'Slack',
      status: 'active',
      config: {},
      runtimeSecretRefs: { bot_token: 'env:SLACK_BOT_TOKEN' },
      createdAt: iso,
      updatedAt: iso,
    };
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => providerAccount),
      updateProviderAccount: vi.fn(async () => providerAccount),
    };
    const service = new ProviderAccountControlService({
      agents: { getAgent: vi.fn() } as never,
      providerAccounts: providerAccounts as never,
      providers: {
        listProviders: vi.fn(async () => [
          {
            id: 'slack',
            displayName: 'Slack',
            allowedRuntimeSecretKeys: ['bot_token', 'app_token'],
          },
        ]),
      } as never,
      ids: { generate: vi.fn(() => 'id-1') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await expect(
      service.update({
        appId: 'default' as never,
        providerAccountId: 'provider-account-1' as never,
        patch: {
          runtimeSecretRefs: { bot_token: 'env:SECRET_ENCRYPTION_KEY' },
        },
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: expect.stringContaining(
        'must point to the canonical slack credential for bot_token',
      ),
    });
    expect(providerAccounts.updateProviderAccount).not.toHaveBeenCalled();
  });

  it('rejects provider account creation for another app agent', async () => {
    const providerAccounts = {
      saveProviderAccount: vi.fn(async () => {}),
    };
    const service = new ProviderAccountControlService({
      agents: {
        getAgent: vi.fn(async () => ({
          id: 'other_agent',
          appId: 'other_app',
        })),
      } as never,
      providerAccounts: providerAccounts as never,
      providers: {
        listProviders: vi.fn(async () => [
          {
            id: 'slack',
            displayName: 'Slack',
            capabilityFlags: [],
            allowedRuntimeSecretKeys: ['bot_token'],
          },
        ]),
      } as never,
      ids: { generate: vi.fn(() => 'id-1') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await expect(
      service.create({
        appId: 'default' as never,
        agentId: 'other_agent' as never,
        providerId: 'slack' as never,
        label: 'Slack',
        runtimeSecretRefs: { bot_token: 'env:SLACK_BOT_TOKEN' },
      }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(providerAccounts.saveProviderAccount).not.toHaveBeenCalled();
  });
});

describe('DiscoverProviderConversationsService', () => {
  it('fails closed when discovered external ids use a mismatched explicit provider prefix', async () => {
    const service = new DiscoverProviderConversationsService({
      providerAccounts: {
        getProviderAccount: vi.fn(async () => ({
          id: 'slack_default',
          appId: 'default',
          agentId: 'main_agent',
          providerId: 'slack',
          label: 'Slack',
          status: 'active',
          config: {},
          runtimeSecretRefs: { bot_token: 'env:SLACK_BOT_TOKEN' },
          createdAt: iso,
          updatedAt: iso,
        })),
      } as never,
      conversations: {
        getConversationByExternalRef: vi.fn(async () => null),
        saveConversation: vi.fn(async () => {}),
      } as never,
      discovery: {
        checkMembership: vi.fn(),
        join: vi.fn(),
        discover: vi.fn(async () => ({
          items: [
            {
              externalId: 'tg:-100123',
              joined: true,
              kind: 'channel',
            },
          ],
          nextCursor: null,
        })),
      },
      ids: { generate: vi.fn(() => 'id-1') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await expect(
      service.execute({
        appId: 'default' as never,
        providerAccountId: 'slack_default' as never,
      }),
    ).rejects.toBeInstanceOf(ApplicationError);
    await expect(
      service.execute({
        appId: 'default' as never,
        providerAccountId: 'slack_default' as never,
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
  });
});

describe('ConversationInstallControlService', () => {
  it('preserves route metadata when updating an existing install', async () => {
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => ({
        id: 'slack_alpha',
        appId: 'default',
        agentId: 'main_agent',
      })),
      getConversationInstall: vi.fn(async () => ({
        id: 'install-1',
        appId: 'default',
        agentId: 'main_agent',
        providerAccountId: 'slack_alpha',
        conversationId: 'conversation-1',
        displayName: 'shared',
        status: 'active',
        senderPolicy: 'provider_native',
        controlPolicy: 'conversation_approvers',
        memoryScope: 'conversation',
        memorySubject: {
          kind: 'conversation',
          appId: 'default',
          conversationId: 'conversation-1',
          route: { trigger: '@main', requiresTrigger: true },
        },
        permissionPolicyIds: [],
        createdAt: iso,
        updatedAt: iso,
      })),
      saveConversationInstall: vi.fn(async () => {}),
    };
    const service = new ConversationInstallControlService({
      agents: {
        getAgent: vi.fn(async () => ({
          id: 'main_agent',
          appId: 'default',
        })),
      },
      providerAccounts: providerAccounts as never,
      conversations: {
        getConversation: vi.fn(async () => ({
          id: 'conversation-1',
          appId: 'default',
          providerAccountId: 'slack_alpha',
          title: 'shared',
        })),
      } as never,
      ids: { generate: vi.fn(() => 'unused') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await service.enable({
      appId: 'default' as never,
      agentId: 'main_agent' as never,
      conversationId: 'conversation-1' as never,
      requireExisting: true,
      patch: { displayName: 'renamed' },
    });

    expect(providerAccounts.saveConversationInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: 'renamed',
        memorySubject: expect.objectContaining({
          route: { trigger: '@main', requiresTrigger: true },
        }),
      }),
    );
  });

  it('writes route config onto install memory subject', async () => {
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => ({
        id: 'slack_alpha',
        appId: 'default',
        agentId: 'main_agent',
      })),
      getConversationInstall: vi.fn(async () => null),
      saveConversationInstall: vi.fn(async () => {}),
    };
    const service = new ConversationInstallControlService({
      agents: {
        getAgent: vi.fn(async () => ({
          id: 'main_agent',
          appId: 'default',
        })),
      },
      providerAccounts: providerAccounts as never,
      conversations: {
        getConversation: vi.fn(async () => ({
          id: 'conversation-1',
          appId: 'default',
          providerAccountId: 'slack_alpha',
          title: 'shared',
        })),
      } as never,
      ids: { generate: vi.fn(() => 'install-1') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await service.enable({
      appId: 'default' as never,
      agentId: 'main_agent' as never,
      conversationId: 'conversation-1' as never,
      patch: {
        routeConfig: {
          trigger: '/ask',
          requiresTrigger: true,
          agentConfig: { model: 'sonnet' },
        },
      },
    });

    expect(providerAccounts.saveConversationInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        memorySubject: expect.objectContaining({
          route: {
            trigger: '/ask',
            requiresTrigger: true,
            agentConfig: { model: 'sonnet' },
          },
        }),
      }),
    );
  });

  it('merges route config patches onto existing route metadata', async () => {
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => ({
        id: 'slack_alpha',
        appId: 'default',
        agentId: 'main_agent',
      })),
      getConversationInstall: vi.fn(async () => ({
        id: 'install-1',
        appId: 'default',
        agentId: 'main_agent',
        providerAccountId: 'slack_alpha',
        conversationId: 'conversation-1',
        displayName: 'shared',
        status: 'active',
        senderPolicy: 'provider_native',
        controlPolicy: 'conversation_approvers',
        memoryScope: 'conversation',
        memorySubject: {
          kind: 'conversation',
          appId: 'default',
          conversationId: 'conversation-1',
          route: {
            trigger: '@main',
            requiresTrigger: true,
            agentConfig: { model: 'sonnet' },
          },
        },
        permissionPolicyIds: [],
        createdAt: iso,
        updatedAt: iso,
      })),
      saveConversationInstall: vi.fn(async () => {}),
    };
    const service = new ConversationInstallControlService({
      agents: {
        getAgent: vi.fn(async () => ({
          id: 'main_agent',
          appId: 'default',
        })),
      },
      providerAccounts: providerAccounts as never,
      conversations: {
        getConversation: vi.fn(async () => ({
          id: 'conversation-1',
          appId: 'default',
          providerAccountId: 'slack_alpha',
          title: 'shared',
        })),
      } as never,
      ids: { generate: vi.fn(() => 'unused') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await service.enable({
      appId: 'default' as never,
      agentId: 'main_agent' as never,
      conversationId: 'conversation-1' as never,
      requireExisting: true,
      patch: { routeConfig: { trigger: '/ask' } },
    });

    expect(providerAccounts.saveConversationInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        memorySubject: expect.objectContaining({
          route: {
            trigger: '/ask',
            requiresTrigger: true,
            agentConfig: { model: 'sonnet' },
          },
        }),
      }),
    );
  });

  it('requires exact thread install lookup when enabling a thread install', async () => {
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => ({
        id: 'slack_alpha',
        appId: 'default',
        agentId: 'main_agent',
      })),
      getConversationInstall: vi.fn(async () => null),
      saveConversationInstall: vi.fn(async () => {}),
    };
    const service = new ConversationInstallControlService({
      agents: {
        getAgent: vi.fn(async () => ({
          id: 'main_agent',
          appId: 'default',
        })),
      },
      providerAccounts: providerAccounts as never,
      conversations: {
        getConversation: vi.fn(async () => ({
          id: 'conversation-1',
          appId: 'default',
          providerAccountId: 'slack_alpha',
          title: 'shared',
        })),
        getThread: vi.fn(async () => ({
          id: 'thread-1',
          conversationId: 'conversation-1',
        })),
      } as never,
      ids: { generate: vi.fn(() => 'install-thread') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await service.enable({
      appId: 'default' as never,
      agentId: 'main_agent' as never,
      conversationId: 'conversation-1' as never,
      patch: { threadId: 'thread-1' as never },
    });

    expect(providerAccounts.getConversationInstall).toHaveBeenCalledWith({
      appId: 'default',
      agentId: 'main_agent',
      conversationId: 'conversation-1',
      threadId: 'thread-1',
      exactThreadId: true,
    });
    expect(providerAccounts.saveConversationInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'install-thread',
        threadId: 'thread-1',
      }),
    );
  });

  it('rejects installs that move a conversation to another provider account', async () => {
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => null),
      getConversationInstall: vi.fn(async () => null),
      saveConversationInstall: vi.fn(async () => {}),
    };
    const service = new ConversationInstallControlService({
      agents: {
        getAgent: vi.fn(async () => ({
          id: 'main_agent',
          appId: 'default',
        })),
      },
      providerAccounts: providerAccounts as never,
      conversations: {
        getConversation: vi.fn(async () => ({
          id: 'conversation-1',
          appId: 'default',
          providerAccountId: 'slack_alpha',
          title: 'shared',
        })),
      } as never,
      ids: { generate: vi.fn(() => 'install-1') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await expect(
      service.enable({
        appId: 'default' as never,
        agentId: 'main_agent' as never,
        conversationId: 'conversation-1' as never,
        patch: { providerAccountId: 'slack_beta' as never },
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: expect.stringContaining('must match'),
    });
    expect(providerAccounts.getProviderAccount).not.toHaveBeenCalled();
    expect(providerAccounts.saveConversationInstall).not.toHaveBeenCalled();
  });

  it('rejects installs when the provider account belongs to another agent', async () => {
    const providerAccounts = {
      getProviderAccount: vi.fn(async () => ({
        id: 'slack_alpha',
        appId: 'default',
        agentId: 'other_agent',
      })),
      getConversationInstall: vi.fn(async () => null),
      saveConversationInstall: vi.fn(async () => {}),
    };
    const service = new ConversationInstallControlService({
      agents: {
        getAgent: vi.fn(async () => ({
          id: 'main_agent',
          appId: 'default',
        })),
      },
      providerAccounts: providerAccounts as never,
      conversations: {
        getConversation: vi.fn(async () => ({
          id: 'conversation-1',
          appId: 'default',
          providerAccountId: 'slack_alpha',
          title: 'shared',
        })),
      } as never,
      ids: { generate: vi.fn(() => 'install-1') },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });

    await expect(
      service.enable({
        appId: 'default' as never,
        agentId: 'main_agent' as never,
        conversationId: 'conversation-1' as never,
        patch: {},
      }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('different agent'),
    });
    expect(providerAccounts.saveConversationInstall).not.toHaveBeenCalled();
  });
});

describe('paged conversation discovery account boundaries', () => {
  function fixture() {
    const account = {
      id: 'account',
      appId: 'app',
      agentId: 'agent',
      providerId: 'slack',
      status: 'active',
    };
    const stored = {
      id: 'conversation',
      appId: 'app',
      providerAccountId: 'account',
      externalRef: { kind: 'conversation', value: 'C12345678' },
      kind: 'channel',
      status: 'active',
    };
    const repositories = {
      getConversationByExternalRef: vi.fn(async () => null),
      saveConversation: vi.fn(),
      getConversation: vi.fn(async () => stored),
    };
    const discovery = {
      checkMembership: vi.fn(),
      discover: vi.fn(async () => ({
        items: [
          { externalId: 'C12345678', kind: 'channel' as const, joined: false },
        ],
        nextCursor: 'more' as string | null,
      })),
      join: vi.fn(async () => ({
        externalId: 'C12345678',
        kind: 'channel' as const,
        joined: true,
      })),
    };
    const service = new DiscoverProviderConversationsService({
      providerAccounts: {
        getProviderAccount: vi.fn(async () => account),
      } as never,
      conversations: repositories as never,
      discovery,
      ids: { generate: () => 'id' },
      clock: { now: () => iso },
      providerJidPrefix: () => 'sl:',
    });
    const input = {
      appId: 'app' as never,
      providerAccountId: 'account' as never,
    };
    return { account, stored, repositories, discovery, service, input };
  }

  it('returns the requested page with ephemeral membership and saves canonical conversations', async () => {
    const { service, input, discovery, repositories } = fixture();
    const page = await service.execute({ ...input, cursor: 'page', limit: 2 });
    expect(page).toMatchObject({
      items: [{ joined: false, providerAccountId: 'account' }],
      nextCursor: 'more',
    });
    expect(discovery.discover).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: 'page', limit: 2 }),
    );
    expect(repositories.saveConversation).toHaveBeenCalledWith(
      expect.not.objectContaining({ joined: expect.anything() }),
    );
  });

  it('reports empty discovery without saving and preserves empty intermediate pages', async () => {
    const { service, input, discovery, repositories } = fixture();
    discovery.discover.mockResolvedValue({ items: [], nextCursor: null });
    await expect(service.execute(input)).rejects.toMatchObject({
      code: 'CONVERSATION_DISCOVERY_EMPTY',
    });
    expect(repositories.saveConversation).not.toHaveBeenCalled();
    discovery.discover.mockResolvedValue({ items: [], nextCursor: 'next' });
    await expect(service.execute(input)).resolves.toEqual({
      items: [],
      nextCursor: 'next',
    });
  });

  it('joins using the owned account and external id and leaves no local mutation on failure', async () => {
    const { service, input, discovery, repositories, account } = fixture();
    await expect(
      service.join({ ...input, conversationId: 'conversation' as never }),
    ).resolves.toMatchObject({ id: 'conversation', joined: true });
    expect(discovery.join).toHaveBeenCalledWith({
      providerAccount: account,
      conversationId: 'C12345678',
    });
    discovery.join.mockRejectedValueOnce(
      new ApplicationError('SLACK_MISSING_SCOPE', 'Invite the bot.'),
    );
    await expect(
      service.join({ ...input, conversationId: 'conversation' as never }),
    ).rejects.toMatchObject({ code: 'SLACK_MISSING_SCOPE' });
    expect(repositories.saveConversation).not.toHaveBeenCalled();
  });

  it('rejects cross-app accounts, cross-account conversations and disabled accounts before upstream calls', async () => {
    const { service, input, discovery, account, stored } = fixture();
    account.appId = 'other';
    await expect(service.execute(input)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      service.join({ ...input, conversationId: 'conversation' as never }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    account.appId = 'app';
    stored.providerAccountId = 'other';
    await expect(
      service.join({ ...input, conversationId: 'conversation' as never }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    stored.providerAccountId = 'account';
    stored.externalRef = undefined as never;
    await expect(
      service.join({ ...input, conversationId: 'conversation' as never }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    account.status = 'disabled';
    await expect(
      service.join({ ...input, conversationId: 'conversation' as never }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(discovery.discover).not.toHaveBeenCalled();
    expect(discovery.join).not.toHaveBeenCalled();
  });
});
