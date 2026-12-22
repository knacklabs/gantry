import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { RefreshCw, Users } from 'lucide-react';
import { useMemo } from 'react';

import { DataTable } from '../../../ui/compositions/data-table';
import { PageContainer } from '../../../ui/compositions/page-container';
import {
  PageHeader,
  PageHeaderActions,
} from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import {
  ConsoleSearch,
  useSearchDraft,
} from '../../../ui/compositions/console-search';
import { Button } from '../../../ui/primitives/button';
import { approverEmployeeNames, listFormat } from '../people-format';
import {
  type BrowserPersonDirectoryItem,
  peopleDirectoryQuery,
} from '../people-queries';
import { peopleSearchSchema } from '../people-search';
import { EmployeeChips } from '../../../ui/compositions/employee-chips';
import { PersonChannels } from '../components/person-channels';
import { PersonLastActive } from '../components/person-last-active';
import { PersonRoleBadge } from '../components/person-role-badge';

const CONSOLE_SIGN_IN_PROVIDER = 'oidc';

function accountLine(person: BrowserPersonDirectoryItem) {
  const chatApps = [
    ...new Set(
      person.aliases
        .filter((alias) => alias.provider !== CONSOLE_SIGN_IN_PROVIDER)
        .map((alias) => alias.providerLabel),
    ),
  ];
  const parts = chatApps.length
    ? [
        `${listFormat.format(chatApps)} ${chatApps.length === 1 ? 'account' : 'accounts'}`,
      ]
    : [];
  const signIn = person.aliases.find(
    (alias) => alias.provider === CONSOLE_SIGN_IN_PROVIDER,
  );
  if (signIn) parts.push(signIn.providerLabel);
  return parts.join(' · ') || null;
}

const columns: ColumnDef<BrowserPersonDirectoryItem>[] = [
  {
    accessorKey: 'displayName',
    header: 'Person',
    cell: ({ row: { original: person } }) => (
      <div className="grid gap-1">
        <Link
          className="grid min-h-9 content-center rounded-sm wrap-anywhere text-text no-underline hover:underline max-md:min-h-11"
          to="/people/$personId"
          params={{ personId: person.id }}
        >
          <span className="font-medium">{person.displayName}</span>
          <span className="text-xs text-text-secondary">
            {accountLine(person)}
          </span>
        </Link>
        {person.status === 'active' ? null : (
          <StatusBadge status={person.status} />
        )}
      </div>
    ),
  },
  {
    accessorKey: 'role',
    header: 'Role',
    cell: ({ row: { original: person } }) => (
      <PersonRoleBadge
        role={person.role}
        employeeNames={approverEmployeeNames(person.work)}
      />
    ),
  },
  {
    id: 'employees',
    header: 'AI employees',
    enableSorting: false,
    cell: ({ row: { original: person } }) => (
      <EmployeeChips
        employees={person.work.map((w) => ({
          id: w.agentId,
          name: w.agentName,
        }))}
      />
    ),
  },
  {
    id: 'channels',
    header: 'Channels',
    enableSorting: false,
    cell: ({ row: { original: person } }) => (
      <PersonChannels work={person.work} />
    ),
  },
  {
    id: 'lastActiveAt',
    header: 'Last active',
    // People who have not written yet sort last in both directions.
    accessorFn: (person) =>
      person.lastActiveAt ? Date.parse(person.lastActiveAt) : undefined,
    sortUndefined: 'last',
    cell: ({ row: { original: person } }) => (
      <PersonLastActive value={person.lastActiveAt} />
    ),
  },
];

const noPeople: BrowserPersonDirectoryItem[] = [];

const roleOptions = [
  { value: 'all', label: 'All roles' },
  { value: 'approver', label: 'Approver' },
  { value: 'member', label: 'Member' },
] as const;

export function PeopleRoute() {
  const search = useSearch({ from: '/people' });
  const navigate = useNavigate({ from: '/people' });
  const directory = useQuery(peopleDirectoryQuery);
  const people = directory.data?.people ?? noPeople;
  const complete = directory.data?.complete && !directory.isError;
  const providers = new Map<string, string>([
    ['all', 'All providers'],
    ...people.flatMap((person) =>
      person.work.map((work) => [work.provider, work.providerLabel] as const),
    ),
  ]);
  // Keep an address value that no loaded person uses selectable.
  if (!providers.has(search.provider))
    providers.set(search.provider, search.provider);
  const query = search.q.trim().toLowerCase();
  const { provider, role } = search;
  const visible = useMemo(
    () =>
      people.filter(
        (person) =>
          (provider === 'all' ||
            person.work.some((work) => work.provider === provider)) &&
          (role === 'all' || person.role === role) &&
          (!query ||
            person.displayName.toLowerCase().includes(query) ||
            person.work.some(
              (work) =>
                work.agentName.toLowerCase().includes(query) ||
                work.channelName.toLowerCase().includes(query),
            )),
      ),
    [people, provider, query, role],
  );

  const draft = useSearchDraft(search.q);

  return (
    <PageContainer className="max-md:[&_[role=combobox]]:min-h-11 [&_[data-variant=success]]:text-status-attention dark:[&_[data-variant=success]]:text-status-success">
      <PageHeader
        title="People"
        description="The people your AI employees work with, and what each one can do."
        action={
          <PageHeaderActions>
            <SelectField
              size="compact"
              label="Role"
              value={search.role}
              onValueChange={(role) =>
                void navigate({ search: { ...search, role, page: 1 } })
              }
              options={roleOptions}
            />
            <SelectField
              size="compact"
              label="Channel provider"
              value={search.provider}
              onValueChange={(provider) =>
                void navigate({ search: { ...search, provider, page: 1 } })
              }
              options={Array.from(providers, ([value, label]) => ({
                value,
                label,
              }))}
            />
          </PageHeaderActions>
        }
      />
      <ConsoleSearch
        id="people-search"
        label="Search people"
        placeholder="Name, AI employee or channel"
        {...draft}
        onSubmit={(q) => void navigate({ search: { ...search, q, page: 1 } })}
      />
      <Panel
        className="min-w-0"
        title="People directory"
        description={
          complete
            ? `${visible.length} of ${people.length} people shown. Approvers answer an AI employee's approval requests in their channel.`
            : undefined
        }
        action={<Users size={17} aria-hidden="true" />}
      >
        {directory.isPaused ? (
          <PageState
            kind="offline"
            title="You’re offline"
            icon={<Users />}
            description="Reconnect to load the directory."
          />
        ) : null}
        {!directory.isPaused && !directory.isPending && !complete ? (
          <div className="p-4 [&_[data-slot=alert-description]]:text-text-secondary [&_[data-slot=alert-title]]:text-text">
            <PageState
              kind="error"
              icon={<Users size={18} aria-hidden="true" />}
              title={
                directory.data
                  ? 'The directory could not be fully loaded'
                  : 'People could not be loaded'
              }
              description={
                directory.data
                  ? 'Select Retry to load the full directory.'
                  : 'Select Retry to load the directory again.'
              }
              action={
                <Button
                  className="max-md:min-h-11"
                  disabled={directory.isFetching}
                  onClick={() => void directory.refetch()}
                >
                  <RefreshCw size={15} aria-hidden="true" /> Retry
                </Button>
              }
            />
          </div>
        ) : null}
        {visible.length > 0 || (!directory.isError && !directory.isPaused) ? (
          <DataTable
            label="People"
            loadingLabel={directory.isPending ? 'Loading people' : undefined}
            columns={columns}
            data={visible}
            emptyMessage={
              !complete
                ? 'No matching people in the records loaded so far.'
                : people.length
                  ? 'No people match these filters.'
                  : 'No people recorded yet. Identities appear as they are observed through connected accounts.'
            }
            isBusy={directory.isFetching}
            page={search.page}
            filters={[search.q, provider, role]}
            sort={search.sort}
            descending={search.desc}
            onPageChange={(page) =>
              void navigate({ search: { ...search, page } })
            }
            onSortChange={(column, desc) =>
              void navigate({
                search: {
                  ...search,
                  sort: peopleSearchSchema.shape.sort.parse(column),
                  desc,
                  page: 1,
                },
              })
            }
          />
        ) : null}
      </Panel>
    </PageContainer>
  );
}
