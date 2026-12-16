// forge-ui-ignore bold-text: Keep the existing table headings and account names at their approved weight.
// forge-ui-ignore all-caps: DESIGN.md uses uppercase DM Mono for eyebrows and table labels.
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Link2, RefreshCw } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import { TableFrame } from '../../../ui/compositions/table-frame';
import { TablePager } from '../../../ui/compositions/table-pager';
import { useLocalTablePage } from '../../../ui/compositions/use-local-table-page';
import { Button, buttonVariants } from '../../../ui/primitives/button';
import { agentDetailQuery } from '../../agents/agents-queries';
import {
  channelAccountsQuery,
  channelProvidersQuery,
} from '../channel-account-queries';

export function ChannelAccountsRoute() {
  const accounts = useQuery(channelAccountsQuery());
  const providers = useQuery(channelProvidersQuery());
  const agents = useQueries({
    queries: [
      ...new Set(
        (accounts.data?.accounts ?? []).map((account) => account.agentId),
      ),
    ].map(agentDetailQuery),
  });
  const failed =
    accounts.isError ||
    providers.isError ||
    agents.some((agent) => agent.isError);
  const loading =
    !accounts.data ||
    !providers.data ||
    agents.some((agent) => agent.isPending);
  const { rows, frame, pager } = useLocalTablePage(
    'Configured accounts',
    loading ? undefined : accounts.data?.accounts,
  );
  const providerById = new Map(
    (providers.data?.providers ?? []).map((provider) => [
      provider.id,
      provider,
    ]),
  );
  const agentById = new Map(
    agents.flatMap((query) =>
      query.data ? [[query.data.agent.id, query.data.agent] as const] : [],
    ),
  );

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Configure"
        title="Channel accounts"
        description="Bot identities owned by AI employees. An account can connect its owner to several conversations."
      />
      {failed ? (
        <PageState
          action={
            <Button
              onClick={() => {
                void accounts.refetch();
                void providers.refetch();
                for (const agent of agents) void agent.refetch();
              }}
            >
              <RefreshCw size={15} aria-hidden="true" /> Retry
            </Button>
          }
          description="No configuration was changed. Try loading this page again."
          icon={<Link2 size={18} aria-hidden="true" />}
          kind="error"
          title="Channel accounts could not be loaded"
        />
      ) : null}
      {(!failed || rows) && (
        <Panel
          title="Configured accounts"
          description="Credentials are write-only. This table shows configuration state, not live transport health."
        >
          <TableFrame {...frame} pager={<TablePager {...pager} />}>
            {!rows ? (
              <PageState kind="loading" title="Loading channel accounts" />
            ) : rows.length ? (
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="h-[var(--table-header-height)] border-y border-border bg-surface-muted font-mono text-micro font-normal tracking-[0.08em] text-text-secondary uppercase">
                  <tr>
                    <th className="px-4 py-1">Account</th>
                    <th className="px-4 py-1">Provider</th>
                    <th className="px-4 py-1">AI employee</th>
                    <th className="px-4 py-1">Configuration</th>
                    <th className="px-4 py-1" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((account) => {
                    const provider = providerById.get(account.providerId);
                    const agent = agentById.get(account.agentId);
                    return (
                      <tr
                        className="h-[var(--table-row-height)] border-b border-border last:border-b-0 hover:bg-surface-muted"
                        key={account.id}
                      >
                        <td className="px-4 py-1">
                          <span className="block font-semibold text-text">
                            {account.label}
                          </span>
                          <span className="mt-0.5 block text-xs text-text-secondary">
                            {account.credentialKeys.length
                              ? `${account.credentialKeys.length} credential field${account.credentialKeys.length === 1 ? '' : 's'} saved`
                              : 'No credential fields saved'}
                          </span>
                        </td>
                        <td className="px-4 py-1">
                          {provider?.displayName ?? account.providerId}
                        </td>
                        <td className="px-4 py-1">
                          {agent ? (
                            <Link
                              className="font-semibold text-text hover:underline"
                              params={{ agentId: agent.id }}
                              search={{ tab: 'overview' }}
                              to="/agents/$agentId"
                            >
                              {agent.name}
                            </Link>
                          ) : (
                            <span className="text-text-muted">
                              AI employee unavailable
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-1">
                          <StatusBadge status={account.status} />
                          {provider?.status === 'setup_only' ? (
                            <span className="mt-1 block text-xs text-status-attention">
                              Setup only
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-1 text-right">
                          <Link
                            className={buttonVariants({
                              size: 'sm',
                              variant: 'secondary',
                            })}
                            params={{ accountId: account.id }}
                            to="/channel-accounts/$accountId"
                          >
                            Manage
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <PageState
                kind="empty"
                title="No channel accounts connected"
                icon={<Link2 aria-hidden="true" />}
                description="Onboard an AI employee, then connect its channel account in the guided setup."
              />
            )}
          </TableFrame>
        </Panel>
      )}
      {rows && providers.data && (
        <Panel
          title="Provider availability"
          description="Only available runtime providers can activate a conversation. Setup-only providers remain visible so their limit is clear before configuration."
        >
          <div className="grid gap-2 p-1 sm:grid-cols-2 lg:grid-cols-3">
            {providers.data.providers.map((provider) => (
              <div
                className="rounded-lg border border-border p-3"
                key={provider.id}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <strong className="block text-sm">
                      {provider.displayName}
                    </strong>
                    <span className="mt-1 block text-xs text-text-secondary">
                      {provider.credentialKeys.length
                        ? provider.credentialKeys.join(', ')
                        : 'No external secret required'}
                    </span>
                  </div>
                  <StatusBadge status={provider.status} />
                </div>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </PageContainer>
  );
}
