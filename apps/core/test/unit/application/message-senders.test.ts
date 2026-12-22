import { describe, expect, it } from 'vitest';

import {
  describeMessageSenders,
  loadMessageSenderContext,
} from '@core/application/conversations/message-senders.js';
import type { Conversation } from '@core/domain/conversation/conversation.js';

describe('message senders', () => {
  it('describes system and tool messages as the AI employee and leaves the name empty when several employees share a conversation', async () => {
    const employees = new Map([
      ['agent:one', { name: 'Ada', status: 'active' }],
      ['agent:two', { name: 'Bo', status: 'active' }],
      ['agent:gone', { name: 'Cy', status: 'offboarded' }],
    ]);
    const installs = (...agentIds: string[]) =>
      agentIds.map((agentId) => ({ agentId, status: 'active' }));
    const contextFor = (
      agentIds: string[],
      extra: { agentId: string; status: string }[] = [],
    ) =>
      loadMessageSenderContext(
        {
          conversations: {
            listConversationApprovers: async () => [
              { externalUserId: 'U_APPROVER' },
            ],
            listParticipantExternalUserIds: async () => [],
          },
          providerAccounts: {
            listConversationInstallsByConversation: async () => [
              ...installs(...agentIds),
              ...extra,
            ],
          },
          agents: { getAgent: async (id: string) => employees.get(id) ?? null },
        } as never,
        {
          id: 'conversation:one',
          appId: 'default',
          kind: 'channel',
        } as Conversation,
      );

    const several = await contextFor(['agent:one', 'agent:two']);
    expect(several.soleAgentName).toBeNull();
    // One employee twice, a left employee and a disabled install do not count.
    const sole = await contextFor(
      ['agent:one', 'agent:one', 'agent:gone'],
      [{ agentId: 'agent:two', status: 'disabled' }],
    );
    expect(sole.soleAgentName).toBe('Ada');
    expect((await contextFor([])).soleAgentName).toBeNull();

    const messages = [
      { direction: 'system' as const },
      { direction: 'tool' as const },
      { direction: 'outbound' as const, senderUserId: 'U_APPROVER' },
    ];
    for (const context of [several, sole])
      expect(describeMessageSenders(messages, context)).toEqual(
        messages.map(() => ({
          senderKind: 'agent',
          isApprover: false,
          agentName: context.soleAgentName,
        })),
      );
    expect(
      describeMessageSenders(
        [
          { direction: 'inbound', senderUserId: ' U_APPROVER ' as never },
          { direction: 'inbound' },
        ],
        sole,
      ),
    ).toEqual([
      { senderKind: 'person', isApprover: true, agentName: null },
      { senderKind: 'person', isApprover: false, agentName: null },
    ]);
  });
});
