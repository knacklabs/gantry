import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { UsersRound } from 'lucide-react';

import { PageState } from '../../../../ui/compositions/page-state';
import { agentConversationInstallsQuery } from '../../../channel-accounts/channel-account-queries';
import type { AgentWorkflowMap } from '../../agents-queries';
import { AgentDetailReadState } from '../agent-detail-read-state';
import { InfoCard } from '../agent-detail-shared';

export function AgentApprovalsTab({
  agentId,
  workflow,
}: {
  agentId: string;
  workflow: UseQueryResult<AgentWorkflowMap>;
}) {
  const installs = useQuery(agentConversationInstallsQuery(agentId));
  return (
    <div className="p-5">
      <InfoCard
        title="Conversation approvers"
        description="Approvers are assigned to each conversation."
      >
        {!installs.data ? (
          <AgentDetailReadState label="conversations" query={installs} />
        ) : installs.data.installs.length === 0 ? (
          <PageState
            description="Install this AI employee in a conversation before assigning approvers."
            icon={<UsersRound size={18} aria-hidden="true" />}
            kind="empty"
            title="No conversations"
          />
        ) : !workflow.data ? (
          <AgentDetailReadState label="approvers" query={workflow} />
        ) : (
          <ApproverList installs={installs.data.installs} map={workflow.data} />
        )}
      </InfoCard>
    </div>
  );
}

function ApproverList({
  installs,
  map,
}: {
  installs: Array<{ id: string; conversationId: string; displayName: string }>;
  map: AgentWorkflowMap;
}) {
  const titles = new Map(
    map.relationships
      .filter((relationship) => relationship.kind === 'conversation')
      .map((conversation) => [conversation.id, conversation.title]),
  );
  const approvers = new Map<string, string[]>();
  for (const relationship of map.relationships) {
    if (relationship.kind !== 'approver') continue;
    const { conversationId, displayName } = relationship;
    const names = approvers.get(conversationId);
    if (names) names.push(displayName);
    else approvers.set(conversationId, [displayName]);
  }
  return (
    <ul className="m-0 list-none divide-y divide-border p-0">
      {installs.map((install) => (
        <li
          className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0"
          key={install.id}
        >
          <span className="min-w-0 wrap-anywhere text-ui font-medium">
            {titles.get(install.id) ?? install.displayName}
          </span>
          <span className="min-w-0 wrap-anywhere text-meta text-text-secondary">
            {approvers.get(install.conversationId)?.join(', ') ??
              'No approver assigned'}
          </span>
        </li>
      ))}
    </ul>
  );
}
