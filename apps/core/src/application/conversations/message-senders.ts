import type {
  Conversation,
  UserId,
} from '../../domain/conversation/conversation.js';
import type { Message } from '../../domain/messages/messages.js';
import type {
  AgentRepository,
  ConversationRepository,
  ProviderAccountRepository,
} from '../../domain/ports/repositories.js';
import { listControlApproverUserIds } from '../provider-conversations/conversation-administration-service.js';

export type MessageSenderContext = {
  /** Chat-app user ids the approval check accepts in this conversation. */
  approverIds: Set<string>;
  /** The conversation's one active AI employee, or null for none or several. */
  soleAgentName: string | null;
};

export type MessageSenderDescription = {
  senderKind: 'agent' | 'person';
  isApprover: boolean;
  agentName: string | null;
};

/**
 * Says who sent each message. Gantry's own messages (outbound, system and
 * tool) come from the AI employee; inbound ones come from a person, who is an
 * approver when the approval check would accept their chat-app id. Replies do
 * not record which employee sent them, so the name is known only when a single
 * employee works in the conversation.
 */
export function describeMessageSenders(
  messages: ReadonlyArray<{
    direction: Message['direction'];
    senderUserId?: UserId;
  }>,
  context: MessageSenderContext,
): MessageSenderDescription[] {
  return messages.map((message) =>
    message.direction === 'inbound'
      ? {
          senderKind: 'person',
          isApprover: context.approverIds.has(
            message.senderUserId?.trim() ?? '',
          ),
          agentName: null,
        }
      : {
          senderKind: 'agent',
          isApprover: false,
          agentName: context.soleAgentName,
        },
  );
}

export async function loadMessageSenderContext(
  repositories: {
    conversations: ConversationRepository;
    providerAccounts: ProviderAccountRepository;
    agents: AgentRepository;
  },
  conversation: Conversation,
): Promise<MessageSenderContext> {
  const [approverUserIds, installs] = await Promise.all([
    listControlApproverUserIds(repositories.conversations, conversation),
    repositories.providerAccounts.listConversationInstallsByConversation({
      appId: conversation.appId,
      conversationId: conversation.id,
    }),
  ]);
  const agentIds = new Set(
    installs
      .filter((install) => install.status === 'active')
      .map((install) => install.agentId),
  );
  const agents = await Promise.all(
    [...agentIds].map((agentId) => repositories.agents.getAgent(agentId)),
  );
  const employees = agents.filter(
    (agent) => agent !== null && agent.status !== 'offboarded',
  );
  return {
    approverIds: new Set(approverUserIds),
    soleAgentName: employees.length === 1 ? employees[0]!.name : null,
  };
}
