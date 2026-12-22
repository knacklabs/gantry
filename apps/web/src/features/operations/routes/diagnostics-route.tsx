import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ListFilter, Lock, RefreshCw } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import {
  PageHeader,
  PageHeaderActions,
} from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import { StatusList } from '../../../ui/compositions/status-list';
import { Badge } from '../../../ui/primitives/badge';
import { Button } from '../../../ui/primitives/button';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { diagnosticsQuery, type Diagnostics } from '../operations-queries';

const labels: Record<string, string> = {
  database: 'Database',
  migrations: 'Migrations',
  settings: 'Settings',
  api_auth: 'API authentication',
  worker_registered: 'Worker registration',
  scheduler: 'Scheduler',
};

export function RuntimeHealth({
  query,
}: {
  query: UseQueryResult<Diagnostics | null>;
}) {
  if (!query.isSuccess || query.fetchStatus === 'paused') {
    return <AgentDetailReadState label="diagnostics" query={query} />;
  }
  if (!query.data) {
    return (
      <PageState
        kind="error"
        icon={<Lock aria-hidden="true" />}
        title="Access restricted"
        description="Ask your administrator for access to diagnostics."
      />
    );
  }
  const { ready, draining, checks, liveCapacity } = query.data;
  const passing = checks.filter((check) => check.status === 'pass').length;
  return (
    <StatusList
      items={[
        {
          id: 'readiness',
          label: 'Runtime',
          tone: ready ? 'success' : 'attention',
          action: (
            <Badge
              className="text-text"
              variant={ready ? 'success' : 'attention'}
            >
              {ready ? 'Ready' : 'Not ready'}
            </Badge>
          ),
        },
        {
          id: 'draining',
          label: 'Shutdown',
          action: (
            <Badge
              className="text-text"
              variant={draining ? 'attention' : 'neutral'}
            >
              {draining ? 'Draining' : 'Not draining'}
            </Badge>
          ),
        },
        ...(liveCapacity
          ? [
              {
                id: 'capacity',
                label: 'Live capacity',
                action: <StatusBadge status={liveCapacity} />,
              },
            ]
          : []),
        {
          id: 'checks',
          label: 'Checks',
          action: (
            <span className="text-ui tabular-nums">
              {checks.length
                ? `${passing}/${checks.length} passing`
                : 'No checks reported'}
            </span>
          ),
        },
      ]}
    />
  );
}

export function DiagnosticsRoute() {
  const { status } = useSearch({ from: '/diagnostics' });
  const navigate = useNavigate({ from: '/diagnostics' });
  const query = useQuery(diagnosticsQuery);
  const data =
    query.isSuccess && query.fetchStatus !== 'paused' ? query.data : null;
  const visible = data?.checks.filter(
    (check) => status === 'all' || check.status === status,
  );

  return (
    <PageContainer>
      <PageHeader
        title="Diagnostics"
        description="Checks that Gantry is ready to work."
        action={
          <PageHeaderActions>
            {data ? (
              <SelectField
                size="compact"
                label="Status"
                value={status}
                options={
                  [
                    { value: 'all', label: 'All checks' },
                    { value: 'pass', label: 'Passing' },
                    { value: 'fail', label: 'Failing' },
                  ] as const
                }
                onValueChange={(value) =>
                  void navigate({ search: { status: value } })
                }
              />
            ) : null}
            <Button
              className="pointer-coarse:min-h-11"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Refresh
            </Button>
          </PageHeaderActions>
        }
      />
      <Panel title="System health">
        <RuntimeHealth query={query} />
      </Panel>
      {data && (
        <Panel title="Readiness checks">
          {visible?.length ? (
            <StatusList
              items={visible.map(({ name, status }) => ({
                id: name,
                label: labels[name] ?? name.replaceAll('_', ' '),
                tone: status === 'pass' ? 'success' : 'danger',
                action: <StatusBadge status={status} />,
              }))}
            />
          ) : data.checks.length ? (
            <PageState
              kind="empty"
              title="No matching checks"
              description="Select All checks to see every result."
              icon={<ListFilter aria-hidden="true" />}
            />
          ) : (
            <PageState
              kind="empty"
              title="No checks reported"
              description="Refresh to check again."
              icon={<RefreshCw aria-hidden="true" />}
            />
          )}
        </Panel>
      )}
    </PageContainer>
  );
}
