import { expect, it, vi } from 'vitest';

import { DiscoverProviderConversationsService } from '@core/application/provider-conversations/provider-conversation-control-use-cases.js';

it('saves a newly discovered Slack channel under the id the runtime uses for its messages', async () => {
  const account = {
    id: 'account',
    appId: 'app',
    agentId: 'agent',
    providerId: 'slack',
    status: 'active',
  };
  const conversations = {
    getConversationByExternalRef: vi.fn(async () => null),
    saveConversation: vi.fn(),
  };
  const service = new DiscoverProviderConversationsService({
    providerAccounts: {
      getProviderAccount: vi.fn(async () => account),
    } as never,
    conversations: conversations as never,
    discovery: {
      checkMembership: vi.fn(),
      join: vi.fn(),
      discover: vi.fn(async () => ({
        items: [
          { externalId: 'C12345678', kind: 'channel' as const, joined: true },
        ],
        nextCursor: null,
      })),
    },
    ids: { generate: () => 'id' },
    clock: { now: () => '2026-01-01T00:00:00.000Z' },
    providerJidPrefix: () => 'sl:',
  });
  await service.execute({
    appId: 'app' as never,
    providerAccountId: 'account' as never,
  });
  expect(conversations.saveConversation).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'conversation:account:sl:C12345678' }),
  );
});
