import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { CalendarClock } from 'lucide-react';
import { type FormEvent } from 'react';

import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { DataTable } from '../../../ui/compositions/data-table';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import { TextField } from '../../../ui/compositions/text-field';
import { Button } from '../../../ui/primitives/button';
import { type Job, jobsQuery, jobSchedule } from '../runtime-queries';
import { jobStatuses, jobStatusLabel } from '../runtime-search';

const statuses = ['all', ...jobStatuses] as const;

const columns: ColumnDef<Job>[] = [
  {
    accessorKey: 'name',
    header: 'Job',
    cell: ({ row }) => (
      <Link
        className="flex min-h-11 items-center text-text wrap-anywhere hover:underline"
        params={{ jobId: row.original.id }}
        to="/jobs/$jobId"
      >
        {row.original.name}
      </Link>
    ),
  },
  {
    accessorKey: 'status',
    header: 'Status',
    cell: ({ row }) => (
      <StatusBadge status={jobStatusLabel(row.original.status)} />
    ),
  },
  { accessorFn: jobSchedule, header: 'Schedule', enableSorting: false },
  {
    id: 'next_run',
    accessorFn: (job) => (job.next_run ? Date.parse(job.next_run) : undefined),
    header: 'Next run',
    sortUndefined: 'last',
    sortDescFirst: false,
    sortingFn: 'basic',
    cell: ({ row }) =>
      row.original.next_run
        ? new Date(row.original.next_run).toLocaleString()
        : 'Not scheduled',
  },
];

export function JobsRoute() {
  return (
    <PageContainer className="[&_[data-slot=badge]]:text-text">
      <JobsContent />
    </PageContainer>
  );
}

function JobsContent() {
  const search = useSearch({ from: '/jobs' });
  const navigate = useNavigate({ from: '/jobs' });
  const jobs = useQuery(jobsQuery);
  const data = jobs.data?.jobs ?? [];
  const query = search.q.trim().toLowerCase();
  const visible = data.filter(
    (job) =>
      (search.status === 'all' || job.status === search.status) &&
      job.name.toLowerCase().includes(query),
  );

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void navigate({
      search: { ...search, q: String(form.get('q') ?? ''), page: 1 },
    });
  }

  return (
    <>
      <PageHeader
        title="Jobs"
        description="Open a job to see its schedule and recent runs."
      />
      <form
        className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_180px_auto]"
        onSubmit={submitSearch}
      >
        <TextField
          key={search.q}
          defaultValue={search.q}
          id="job-search"
          label="Search jobs"
          name="q"
          placeholder="Job name"
        />
        <SelectField
          label="Status"
          value={search.status}
          options={statuses.map((value) => ({
            label:
              value === 'all'
                ? 'All statuses'
                : jobStatusLabel(value).replace(/^./, (letter) =>
                    letter.toUpperCase(),
                  ),
            value,
          }))}
          onValueChange={(status) =>
            void navigate({ search: { ...search, status, page: 1 } })
          }
        />
        <Button variant="secondary" type="submit">
          Search
        </Button>
      </form>
      {jobs.isError || jobs.isPaused ? (
        <AgentDetailReadState label="jobs" query={jobs} />
      ) : null}
      {visible.length > 0 || (!jobs.isError && !jobs.isPaused) ? (
        <Panel
          title="Job schedules"
          className="min-w-0"
          description={
            jobs.data && `${visible.length} of ${data.length} jobs shown`
          }
          action={<CalendarClock size={17} aria-hidden="true" />}
        >
          <DataTable
            label="Jobs"
            loadingLabel={jobs.isPending ? 'Loading jobs' : undefined}
            isBusy={jobs.isFetching}
            columns={columns}
            data={visible}
            emptyMessage={
              data.length
                ? 'No jobs match. Try a different name or status.'
                : 'No jobs yet. Scheduled and manual jobs will appear here.'
            }
            page={search.page}
            filters={[search.q, search.status]}
            sort={search.sort}
            descending={search.desc}
            onPageChange={(page) =>
              void navigate({ search: { ...search, page } })
            }
            onSortChange={(sort, desc) =>
              void navigate({
                search: {
                  ...search,
                  sort: sort as typeof search.sort,
                  desc,
                  page: 1,
                },
              })
            }
          />
        </Panel>
      ) : null}
    </>
  );
}
