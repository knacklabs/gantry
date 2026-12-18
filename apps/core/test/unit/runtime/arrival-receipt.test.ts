import { describe, expect, it, vi } from 'vitest';

import type { InboundArrival } from '@core/channels/channel-provider.js';
import type { AppId } from '@core/domain/app/app.js';
import type { ConversationRoute } from '@core/domain/types.js';
import { createArrivalReceipt } from '@core/runtime/arrival-receipt.js';
import { buildTriggerPattern } from '@core/shared/trigger-pattern.js';

vi.mock('@core/platform/sender-allowlist.js', () => ({
  loadSenderAllowlist: () => ({}),
  isTriggerAllowed: (_chatJid: string, sender: string) => sender !== 'blocked',
}));

function route(requiresTrigger: boolean): ConversationRoute {
  return {
    name: 'Main',
    folder: 'main',
    trigger: '@Main',
    added_at: '2026-01-01T00:00:00.000Z',
    requiresTrigger,
  };
}

function arrival(overrides: Partial<InboundArrival> = {}): InboundArrival {
  return {
    provider: 'slack',
    chatJid: 'sl:C2',
    messageRef: '100.1',
    sender: 'U1',
    content: '@Main hello',
    hasAttachments: false,
    providerAccountIds: ['first'],
    ...overrides,
  };
}

function receiptFor(
  options: {
    routes?: Record<string, ConversationRoute[]>;
    botSpokeInThread?: boolean;
    service?: boolean;
    lookupFails?: boolean;
  } = {},
) {
  const addReaction = vi.fn(async () => undefined);
  const routesForChat = vi.fn(
    (_chatJid: string, _threadId?: string | null, account?: string) =>
      options.routes?.[account ?? ''] ?? [],
  );
  const acknowledge = createArrivalReceipt({
    appId: 'default' as AppId,
    routesForChat,
    getTriggerPattern: buildTriggerPattern,
    repository: () => ({
      hasSentBotMessage: async () => options.botSpokeInThread === true,
    }),
    resolvePersonIdentity: async () => {
      if (options.lookupFails) throw new Error('lookup failed');
      return {
        status: 'resolved' as const,
        personId: 'p1',
        memoryHydrationEligible: true,
        isServicePerson: options.service === true,
      };
    },
    addReaction,
    logger: { debug: vi.fn() },
  });
  return { acknowledge, addReaction };
}

describe('arrival receipt', () => {
  it.each([
    {
      name: 'a direct-message route without mentions reacts',
      routes: { first: [route(false)] },
      arrival: arrival({ chatJid: 'sl:D1', content: 'hi' }),
      reacts: true,
    },
    {
      name: 'a mention-required channel with plain chat does not react',
      routes: { first: [route(true)] },
      arrival: arrival({ content: 'just chatting' }),
      reacts: false,
    },
    {
      name: 'a mention-required channel with a mention reacts',
      routes: { first: [route(true)] },
      arrival: arrival(),
      reacts: true,
    },
    {
      name: 'a sender not on the reply list does not react',
      routes: { first: [route(true)] },
      arrival: arrival({ sender: 'blocked' }),
      reacts: false,
    },
    {
      name: 'a thread reply where the employee already spoke reacts',
      routes: { first: [route(true)] },
      arrival: arrival({ content: 'thanks', threadId: '90.1' }),
      botSpokeInThread: true,
      reacts: true,
    },
    {
      name: 'a service identity does not react',
      routes: { first: [route(false)] },
      arrival: arrival(),
      service: true,
      reacts: false,
    },
    {
      name: 'no route does not react',
      routes: {},
      arrival: arrival(),
      reacts: false,
    },
    {
      name: 'a failed identity lookup does not react',
      routes: { first: [route(false)] },
      arrival: arrival(),
      lookupFails: true,
      reacts: false,
    },
  ])('$name', async ({ arrival: input, reacts, ...options }) => {
    const { acknowledge, addReaction } = receiptFor(options);

    await acknowledge(input);

    expect(addReaction.mock.calls).toEqual(
      reacts
        ? [
            [
              input.chatJid,
              input.messageRef,
              'seen',
              {
                providerAccountId: 'first',
                ...(input.threadId ? { threadId: input.threadId } : {}),
              },
            ],
          ]
        : [],
    );
  });

  it('reacts once, with the first matching account, when two routes match', async () => {
    const { acknowledge, addReaction } = receiptFor({
      routes: { first: [route(false), route(false)], second: [route(false)] },
    });

    await acknowledge(arrival({ providerAccountIds: ['first', 'second'] }));

    expect(addReaction).toHaveBeenCalledTimes(1);
    expect(addReaction).toHaveBeenCalledWith('sl:C2', '100.1', 'seen', {
      providerAccountId: 'first',
    });
  });
});
