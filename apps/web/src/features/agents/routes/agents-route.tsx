// forge-ui-ignore all-caps: the approved roster uses uppercase DM Mono column headings.
// forge-ui-ignore bold-text: the approved roster uses semibold employee names.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Bot, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';

import { GantryMark } from '../../../ui/compositions/gantry-logo';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { Button } from '../../../ui/primitives/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../ui/primitives/table';
import {
  channelAccountsQuery,
  channelProvidersQuery,
  type ChannelAccount,
  type ChannelProvider,
} from '../../channel-accounts/channel-account-queries';
import type { AgentDirectoryItem } from '../agents-queries';
import { rosterQuery } from '../roster-queries';
import { AgentCreateDialog } from './agent-create-route';

export function AgentsRoute() {
  const [createOpen, setCreateOpen] = useState(false);
  const roster = useQuery(rosterQuery);
  const accounts = useQuery(channelAccountsQuery());
  const providers = useQuery(channelProvidersQuery());
  const failedQueries = [roster, accounts, providers].filter(
    (query) => query.isError,
  );
  const hasError = failedQueries.length > 0;
  const employees = roster.data;

  return (
    <PageContainer>
      <PageHeader
        action={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus size={15} aria-hidden="true" />
            Onboard an AI employee
          </Button>
        }
        eyebrow="Employees"
        title="Roster"
        description="Review your AI employees, the channels they work in, and their current status."
      />
      {hasError ? (
        <PageState
          action={
            <Button
              disabled={failedQueries.some((query) => query.isFetching)}
              onClick={() => {
                for (const query of failedQueries) void query.refetch();
              }}
            >
              <RefreshCw size={15} aria-hidden="true" />
              Retry
            </Button>
          }
          description="Select Retry to load the roster again."
          icon={<Bot size={18} aria-hidden="true" />}
          kind="error"
          title="Roster could not be loaded"
        />
      ) : null}
      {employees && accounts.data && providers.data ? (
        employees.length ? (
          <RosterTable
            accounts={accounts.data.accounts}
            employees={employees}
            providers={providers.data.providers}
          />
        ) : (
          <PageState
            description="Onboard one to start your roster."
            icon={<Bot size={18} aria-hidden="true" />}
            kind="empty"
            title="No AI employees yet."
          />
        )
      ) : !hasError ? (
        <PageState
          description="Loading AI employees."
          icon={<Bot size={18} aria-hidden="true" />}
          kind="loading"
          title="Loading roster"
        />
      ) : null}
      {createOpen ? (
        <AgentCreateDialog onClose={() => setCreateOpen(false)} />
      ) : null}
    </PageContainer>
  );
}

const columnHeading =
  'px-2 font-medium text-text-secondary sm:px-4 lg:h-11 lg:px-7';
const rosterCell =
  'px-2 py-4 whitespace-normal wrap-anywhere sm:px-4 lg:px-7 lg:py-4.5';
const statusLabels: Record<AgentDirectoryItem['status'], string> = {
  active: 'On shift',
  disabled: 'Paused',
  offboarded: 'Offboarded',
};

function RosterTable({
  accounts,
  employees,
  providers,
}: {
  accounts: ChannelAccount[];
  employees: AgentDirectoryItem[];
  providers: ChannelProvider[];
}) {
  const providerNames = new Map(
    providers.map(({ id, displayName }) => [id, displayName]),
  );
  const workplaces = new Map<string, string>();
  for (const { agentId, providerId } of accounts) {
    if (!workplaces.has(agentId)) {
      workplaces.set(agentId, providerNames.get(providerId) ?? providerId);
    }
  }

  return (
    <Panel className="min-w-0 bg-surface-muted">
      <Table aria-labelledby="page-title" className="table-fixed">
        <TableHeader className="bg-surface font-mono text-micro tracking-[0.1em] uppercase">
          <TableRow className="border-border transition-none hover:bg-transparent">
            <TableHead className={`${columnHeading} w-[35%]`} scope="col">
              Employee
            </TableHead>
            <TableHead
              className={`${columnHeading} w-1/4 sm:w-[29%] lg:w-[31.5%]`}
              scope="col"
            >
              Works in
            </TableHead>
            <TableHead
              className={`${columnHeading} w-[27%] sm:w-[23%] lg:w-[18.5%]`}
              scope="col"
            >
              Status
            </TableHead>
            <TableHead className={`${columnHeading} text-right`} scope="col">
              Today
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {employees.map((employee) => {
            const onShift = employee.status === 'active';
            return (
              <TableRow
                className="border-border transition-none hover:bg-surface-strong"
                key={employee.id}
              >
                <TableCell className={rosterCell}>
                  <Link
                    className="flex items-center gap-2 rounded-md no-underline hover:underline lg:gap-3"
                    params={{ agentId: employee.id }}
                    search={{ tab: 'overview' }}
                    to="/agents/$agentId"
                  >
                    <span
                      aria-hidden="true"
                      className="grid size-7 shrink-0 place-items-center rounded-panel border border-border bg-surface-strong text-text sm:size-11"
                    >
                      <GantryMark className="size-4 sm:size-5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-entity font-semibold text-text">
                        {employee.name}
                      </span>
                      <span className="mt-0.5 block text-meta text-text-secondary">
                        {employee.roleName ?? 'AI employee'}
                      </span>
                    </span>
                  </Link>
                </TableCell>
                <TableCell
                  className={`${rosterCell} font-mono text-meta text-text-secondary max-sm:pr-0`}
                >
                  <span className="block">
                    {workplaces.get(employee.id) ?? 'Not assigned'}
                  </span>
                  <span className="mt-1 block">
                    {employee.modelAlias ?? 'Model not configured'}
                  </span>
                </TableCell>
                <TableCell
                  className={`${rosterCell} text-ui text-text-secondary`}
                >
                  <span className="inline-flex items-center gap-1 sm:gap-2">
                    <span
                      aria-hidden="true"
                      className={`size-2 shrink-0 rounded-full ${onShift ? 'bg-status-success' : 'bg-text-muted'}`}
                    />
                    {statusLabels[employee.status]}
                  </span>
                </TableCell>
                <TableCell
                  className={`${rosterCell} text-right font-mono text-ui text-text-secondary`}
                >
                  —
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Panel>
  );
}
