// forge-ui-ignore all-caps: the approved roster uses uppercase DM Mono column headings.
// forge-ui-ignore bold-text: the approved roster uses semibold employee names.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Bot, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';

import { ConsoleSearch } from '../../../ui/compositions/console-search';
import { GantryMark } from '../../../ui/compositions/gantry-logo';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { TableFrame } from '../../../ui/compositions/table-frame';
import { TablePager } from '../../../ui/compositions/table-pager';
import { useLocalTablePage } from '../../../ui/compositions/use-local-table-page';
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
  const [search, setSearch] = useState('');
  const workplaces = workplaceNames(
    accounts.data?.accounts ?? [],
    providers.data?.providers ?? [],
  );
  const term = search.trim().toLowerCase();
  const matches =
    accounts.data && providers.data
      ? roster.data?.filter((employee) =>
          [
            employee.name,
            employee.roleName,
            workplaces.get(employee.id),
            employee.modelAlias,
          ].some((field) => field?.toLowerCase().includes(term)),
        )
      : undefined;
  const {
    rows: employees,
    frame,
    pager,
  } = useLocalTablePage('Roster', matches);

  return (
    <PageContainer>
      <PageHeader
        action={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus size={15} aria-hidden="true" />
            Onboard an AI employee
          </Button>
        }
        title="Roster"
        description="Your AI employees and their status."
      />
      <ConsoleSearch
        id="roster-search"
        label="Search AI employees"
        placeholder="Name, role, channel or model"
        value={search}
        onChange={(value) => {
          setSearch(value);
          pager.onPageChange(1);
        }}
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
      {employees || !hasError ? (
        <Panel className="min-w-0 bg-surface-muted">
          <TableFrame {...frame} pager={<TablePager {...pager} />}>
            {!employees ? (
              <PageState kind="loading" title="Loading roster" />
            ) : employees.length ? (
              <RosterTable employees={employees} workplaces={workplaces} />
            ) : term ? (
              <PageState
                description="Try a different name, role, channel or model."
                icon={<Bot size={18} aria-hidden="true" />}
                kind="empty"
                title="No AI employees match this search."
              />
            ) : (
              <PageState
                description="Onboard one to start your roster."
                icon={<Bot size={18} aria-hidden="true" />}
                kind="empty"
                title="No AI employees yet."
              />
            )}
          </TableFrame>
        </Panel>
      ) : null}
      {createOpen ? (
        <AgentCreateDialog onClose={() => setCreateOpen(false)} />
      ) : null}
    </PageContainer>
  );
}

const columnHeading =
  'px-2 font-medium text-text-secondary h-[var(--table-header-height)] sm:px-4 lg:px-7';
const rosterCell =
  'h-[var(--table-row-height)] px-2 py-1 whitespace-normal wrap-anywhere sm:px-4 lg:px-7';
const statusLabels: Record<AgentDirectoryItem['status'], string> = {
  active: 'On shift',
  disabled: 'Paused',
  offboarded: 'Offboarded',
};

function workplaceNames(
  accounts: ChannelAccount[],
  providers: ChannelProvider[],
) {
  const providerNames = new Map(
    providers.map(({ id, displayName }) => [id, displayName]),
  );
  const workplaces = new Map<string, string>();
  for (const { agentId, providerId } of accounts) {
    if (!workplaces.has(agentId)) {
      workplaces.set(agentId, providerNames.get(providerId) ?? providerId);
    }
  }
  return workplaces;
}

function RosterTable({
  employees,
  workplaces,
}: {
  employees: AgentDirectoryItem[];
  workplaces: Map<string, string>;
}) {
  return (
    <Table aria-label="Roster" className="min-w-[600px] table-fixed">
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
                    className="grid size-7 shrink-0 place-items-center rounded-panel border border-border bg-surface-strong text-text sm:size-9"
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
  );
}
