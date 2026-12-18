import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Button } from '../../../../ui/primitives/button';
import {
  agentCapabilitiesQuery,
  agentSourcesQuery,
  type AgentDirectoryItem,
} from '../../agents-queries';
import {
  agentConversationInstallsQuery,
  channelAccountsQuery,
  channelConversationsQuery,
  channelProvidersQuery,
} from '../../../channel-accounts/channel-account-queries';
import { AgentDetailReadState } from '../agent-detail-read-state';
import { Fact, InfoCard, Metric, StatusPill } from '../agent-detail-shared';

export function AgentOverviewTab({
  agent,
  onDeployRequest,
}: {
  agent: AgentDirectoryItem;
  onDeployRequest: () => void;
}) {
  const sources = useQuery(agentSourcesQuery(agent.id));
  const capabilities = useQuery(agentCapabilitiesQuery(agent.id));
  const accounts = useQuery(channelAccountsQuery());
  const providers = useQuery(channelProvidersQuery());
  const installs = useQuery(agentConversationInstallsQuery(agent.id));
  const conversations = useQuery(channelConversationsQuery());
  const pendingRead = !accounts.data
    ? accounts
    : !installs.data
      ? installs
      : null;
  if (pendingRead)
    return <AgentDetailReadState label="the overview" query={pendingRead} />;
  const sourceCount = sources.data
    ? sources.data.sources.sources.skills.length +
      sources.data.sources.sources.mcpServers.length
    : null;
  const capabilityCount =
    capabilities.data?.capabilities.capabilities.length ?? null;
  const ownedAccounts = (accounts.data?.accounts ?? []).filter(
    (account) => account.agentId === agent.id,
  );
  const providerById = new Map(
    (providers.data?.providers ?? []).map((provider) => [
      provider.id,
      provider.displayName,
    ]),
  );
  const conversationById = new Map(
    (conversations.data?.conversations ?? []).map((conversation) => [
      conversation.id,
      conversation,
    ]),
  );
  const installed = installs.data?.installs ?? [];
  return (
    <div className="grid gap-4 p-5">
      {!installed.length ? (
        <section className="flex flex-col justify-between gap-4 rounded-lg border border-border-strong bg-status-attention-soft p-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="m-0 text-sm font-medium">
              {ownedAccounts.length
                ? 'Choose a conversation'
                : 'Connect a channel account'}
            </h2>
            <p className="mt-1 mb-0 text-xs text-text-secondary">
              {ownedAccounts.length
                ? 'This AI employee has an account but is not installed in a conversation yet.'
                : 'Connect the bot identity this AI employee will use before choosing where it works.'}
            </p>
          </div>
          <Button className="shrink-0" type="button" onClick={onDeployRequest}>
            {ownedAccounts.length
              ? 'Choose conversation'
              : 'Connect channel account'}
          </Button>
        </section>
      ) : null}
      <section className="grid overflow-hidden rounded-lg border border-border bg-surface sm:grid-cols-3">
        <Metric
          label="Conversations"
          value={String(installed.length)}
          detail={`${agent.conversationCount} configured`}
        />
        <Metric
          label="Channel accounts"
          value={String(ownedAccounts.length)}
          detail={`${ownedAccounts.filter((account) => account.status === 'active').length} enabled`}
        />
        <Metric
          label="Configuration"
          value={agent.configVersion ? `v${agent.configVersion}` : '—'}
          detail={
            agent.status === 'active'
              ? 'Available for new work'
              : 'Not available'
          }
          last
        />
      </section>
      <div className="grid gap-4 lg:grid-cols-2">
        <InfoCard
          title="Seats and accounts"
          description="One account is this employee’s bot identity; each install chooses where it works."
        >
          {ownedAccounts.length ? (
            <ul className="m-0 grid list-none divide-y divide-border p-0">
              {ownedAccounts.map((account) => (
                <li
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  key={account.id}
                >
                  <div className="min-w-0">
                    <strong className="block truncate text-sm">
                      {account.label}
                    </strong>
                    <span className="block text-xs text-text-secondary">
                      {providerById.get(account.providerId) ??
                        account.providerId}{' '}
                      ·{' '}
                      {
                        installed.filter(
                          (install) => install.providerAccountId === account.id,
                        ).length
                      }{' '}
                      conversation installs
                    </span>
                  </div>
                  <Link
                    className="shrink-0 text-xs font-medium text-text underline underline-offset-2"
                    params={{ accountId: account.id }}
                    to="/channel-accounts/$accountId"
                  >
                    Manage
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-sm text-text-secondary">
              No channel accounts connected.
            </p>
          )}
        </InfoCard>
        <InfoCard
          title="Configuration and access"
          description="Sources expose inventory; capabilities and runtime policy determine what may execute."
        >
          <dl className="grid gap-3 sm:grid-cols-2">
            <Fact label="Role" value={agent.roleName ?? 'No role selected'} />
            <Fact
              label="Model"
              value={agent.modelAlias ?? 'Deployment default'}
            />
            <Fact
              label="Sources"
              value={
                sourceCount === null ? 'Loading' : `${sourceCount} attached`
              }
            />
            <Fact
              label="Capabilities"
              value={
                capabilityCount === null
                  ? 'Loading'
                  : `${capabilityCount} selected`
              }
            />
          </dl>
          <p className="mt-4 mb-0 text-xs text-text-secondary">
            Approvers are assigned per conversation. This profile does not give
            a human global approval authority.
          </p>
        </InfoCard>
      </div>
      {installed.length ? (
        <InfoCard
          title="Current conversation installs"
          description="These are configuration records, not proof that a provider delivered a reply."
        >
          <ul className="m-0 grid list-none divide-y divide-border p-0">
            {installed.map((install) => {
              const conversation = conversationById.get(install.conversationId);
              return (
                <li
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  key={install.id}
                >
                  <div className="min-w-0 wrap-anywhere">
                    <strong className="block text-sm">
                      {conversation?.title ?? install.displayName}
                    </strong>
                    <span className="block text-xs text-text-secondary">
                      {conversation?.kind ?? 'Conversation'} ·{' '}
                      {install.memoryScope} memory
                    </span>
                  </div>
                  <StatusPill
                    status={install.status === 'active' ? 'active' : 'disabled'}
                  />
                </li>
              );
            })}
          </ul>
        </InfoCard>
      ) : null}
    </div>
  );
}
