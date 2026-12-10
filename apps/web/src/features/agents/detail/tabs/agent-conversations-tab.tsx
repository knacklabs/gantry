import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Button } from '../../../../ui/primitives/button';
import type { AgentDirectoryItem } from '../../agents-queries';
import {
  agentConversationInstallsQuery,
  channelAccountsQuery,
  channelConversationsQuery,
} from '../../../channel-accounts/channel-account-queries';
import { AgentDetailReadState } from '../agent-detail-read-state';
import { InfoCard, StatusPill } from '../agent-detail-shared';

export function AgentConversationsTab({
  agent,
  onDeployRequest,
}: {
  agent: AgentDirectoryItem;
  onDeployRequest: () => void;
}) {
  const accounts = useQuery(channelAccountsQuery());
  const conversations = useQuery(channelConversationsQuery());
  const installs = useQuery(agentConversationInstallsQuery(agent.id));
  const accountById = new Map(
    (accounts.data?.accounts ?? []).map((account) => [account.id, account]),
  );
  const conversationById = new Map(
    (conversations.data?.conversations ?? []).map((conversation) => [
      conversation.id,
      conversation,
    ]),
  );
  return (
    <div className="grid gap-4 p-5">
      <InfoCard
        title="Conversations"
        description="Each installation assigns this AI employee to one provider conversation with its own memory scope and approvers."
      >
        {!installs.data ? (
          <AgentDetailReadState label="conversations" query={installs} />
        ) : installs.data.installs.length ? (
          <ul className="m-0 grid list-none divide-y divide-border p-0">
            {installs.data.installs.map((install) => {
              const account = accountById.get(install.providerAccountId);
              const conversation = conversationById.get(install.conversationId);
              return (
                <li
                  className="flex flex-wrap items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
                  key={install.id}
                >
                  <div className="min-w-0 wrap-anywhere">
                    <strong className="block text-sm">
                      {conversation?.title ?? install.displayName}
                    </strong>
                    <span className="block text-xs text-text-secondary">
                      {account?.label ?? 'Channel account unavailable'} ·{' '}
                      {install.memoryScope} memory
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <StatusPill
                      status={
                        install.status === 'active' ? 'active' : 'disabled'
                      }
                    />
                    {account ? (
                      <Link
                        className="text-xs font-medium text-text underline underline-offset-2"
                        params={{ accountId: account.id }}
                        to="/channel-accounts/$accountId"
                      >
                        Manage account
                      </Link>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="grid gap-3">
            <p className="m-0 text-sm text-text-secondary">
              This AI employee is not installed in a conversation yet.
            </p>
            <Button type="button" onClick={onDeployRequest}>
              Connect a channel account
            </Button>
          </div>
        )}
      </InfoCard>
      <p className="m-0 text-xs text-text-secondary">
        A channel account is the bot identity. A conversation installation is
        the place where that identity may respond; it does not make a reply
        delivery claim.
      </p>
    </div>
  );
}
