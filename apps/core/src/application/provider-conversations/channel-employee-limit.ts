import type { AgentId } from '../../domain/agent/agent.js';
import type { AppId } from '../../domain/app/app.js';
import type { Conversation } from '../../domain/conversation/conversation.js';
import type {
  AgentRepository,
  ConversationRepository,
  ProviderAccountRepository,
} from '../../domain/ports/repositories.js';
import type { ProviderAccount } from '../../domain/provider/provider.js';
import { channelOccupiedMessage } from '../../domain/ports/group-join-onboarding.js';
import { ApplicationError } from '../common/application-error.js';

/**
 * One channel has one AI employee for now. The same provider channel is a
 * separate conversation per provider account, so look across them.
 */
export async function assertOneEmployee(
  deps: {
    agents: AgentRepository;
    providerAccounts: ProviderAccountRepository;
    conversations: ConversationRepository;
  },
  input: {
    appId: AppId;
    agentId: AgentId;
    patch: { status?: string };
  },
  conversation: Conversation,
  providerAccount: Pick<ProviderAccount, 'providerId'>,
): Promise<void> {
  if ((input.patch.status ?? 'active') !== 'active') return;
  if (conversation.kind === 'direct') return;
  const channelId = conversation.externalRef?.value;
  if (!channelId) return;
  const conversations = await deps.conversations.listConversations({
    appId: input.appId,
  });
  for (const other of conversations) {
    if (other.externalRef?.value !== channelId) continue;
    const account = await deps.providerAccounts.getProviderAccount(
      other.providerAccountId,
    );
    if (account?.providerId !== providerAccount.providerId) continue;
    const installs =
      await deps.providerAccounts.listConversationInstallsByConversation({
        appId: input.appId,
        conversationId: other.id,
      });
    const taken = installs.find(
      (install) =>
        install.status === 'active' && install.agentId !== input.agentId,
    );
    if (!taken) continue;
    const owner = await deps.agents.getAgent(taken.agentId);
    throw new ApplicationError('CONFLICT', channelOccupiedMessage(owner?.name));
  }
}
