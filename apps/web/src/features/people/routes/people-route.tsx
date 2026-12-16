import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { RefreshCw, Users } from 'lucide-react';
import { useMemo, type FormEvent } from 'react';

import { DataTable } from '../../../ui/compositions/data-table';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import { TextField } from '../../../ui/compositions/text-field';
import { Badge } from '../../../ui/primitives/badge';
import { Button } from '../../../ui/primitives/button';
import {
  type BrowserPersonDirectoryItem,
  peopleDirectoryQuery,
} from '../people-queries';
import { peopleSearchSchema } from '../people-search';

const columns: ColumnDef<BrowserPersonDirectoryItem>[] = [
  {
    accessorKey: 'displayName',
    header: 'Person',
    cell: ({ row: { original: person } }) => (
      <Link
        className="grid min-h-9 content-center rounded-sm wrap-anywhere text-text no-underline hover:underline max-md:min-h-11"
        to="/people/$personId"
        params={{ personId: person.id }}
      >
        <span className="font-medium">{person.displayName}</span>
        <span className="text-xs text-text-secondary">
          {person.kind === 'service' ? 'Service identity' : 'Human'}
        </span>
      </Link>
    ),
  },
  {
    id: 'aliases',
    header: 'Provider identities',
    enableSorting: false,
    cell: ({ row: { original: person } }) =>
      person.aliases.length ? (
        <div className="flex flex-wrap gap-1">
          {person.aliases.map((alias) => (
            <Badge key={alias.id}>{alias.provider}</Badge>
          ))}
        </div>
      ) : (
        'None'
      ),
  },
  {
    id: 'verification',
    header: 'Verification',
    enableSorting: false,
    cell: ({ row: { original: person } }) => (
      <span className="text-xs">
        {person.aliasCounts.verified ?? 0} verified ·{' '}
        {person.aliasCounts.unverified ?? 0} unverified
      </span>
    ),
  },
  {
    accessorKey: 'status',
    header: 'Status',
    cell: ({ row: { original: person } }) => (
      <StatusBadge status={person.status} />
    ),
  },
  {
    accessorKey: 'updatedAt',
    header: 'Updated',
    cell: ({ row: { original: person } }) =>
      new Date(person.updatedAt).toLocaleDateString(),
  },
];

const noPeople: BrowserPersonDirectoryItem[] = [];

const statusOptions = [
  { value: 'all', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'disabled', label: 'Disabled' },
  { value: 'archived', label: 'Archived' },
] as const;

export function PeopleRoute() {
  const search = useSearch({ from: '/people' });
  const navigate = useNavigate({ from: '/people' });
  const directory = useQuery(peopleDirectoryQuery);
  const people = directory.data?.people ?? noPeople;
  const complete = directory.data?.complete && !directory.isError;
  const providers = new Set([
    'all',
    search.provider,
    ...people.flatMap((person) =>
      person.aliases.map((alias) => alias.provider),
    ),
  ]);
  const query = search.q.trim().toLowerCase();
  const { provider, status } = search;
  const visible = useMemo(
    () =>
      people.filter(
        (person) =>
          (provider === 'all' ||
            person.aliases.some((alias) => alias.provider === provider)) &&
          (status === 'all' || person.status === status) &&
          (!query ||
            person.displayName.toLowerCase().includes(query) ||
            person.aliases.some((alias) =>
              `${alias.provider} ${alias.displayName ?? ''}`
                .toLowerCase()
                .includes(query),
            )),
      ),
    [people, provider, query, status],
  );

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void navigate({
      search: { ...search, q: String(form.get('q') ?? ''), page: 1 },
    });
  }

  return (
    <PageContainer className="[&_[data-variant=success]]:text-status-attention dark:[&_[data-variant=success]]:text-status-success">
      <PageHeader
        eyebrow="Relationships"
        title="People"
        description="People and service identities recorded from your connected accounts."
      />
      <form
        className="grid items-end gap-3 max-md:[&_[role=combobox]]:min-h-11 md:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_160px_180px_auto]"
        onSubmit={submitSearch}
      >
        <TextField
          className="placeholder:text-text-secondary max-md:min-h-11"
          defaultValue={search.q}
          id="people-search"
          key={search.q}
          label="Search people"
          name="q"
          placeholder="Name or provider identity"
        />
        <SelectField
          label="Provider"
          value={search.provider}
          onValueChange={(provider) =>
            void navigate({ search: { ...search, provider, page: 1 } })
          }
          options={Array.from(providers, (provider) => ({
            value: provider,
            label: provider === 'all' ? 'All providers' : provider,
          }))}
        />
        <SelectField
          label="Status"
          value={search.status}
          onValueChange={(status) =>
            void navigate({ search: { ...search, status, page: 1 } })
          }
          options={statusOptions}
        />
        <Button className="max-md:min-h-11" variant="secondary" type="submit">
          Search
        </Button>
      </form>
      <Panel
        className="min-w-0"
        title="People directory"
        description={
          complete
            ? `${visible.length} of ${people.length} recorded identities shown`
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
            filters={[search.q, provider, status]}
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
