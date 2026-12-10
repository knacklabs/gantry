import type { UseQueryResult } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClock } from 'lucide-react';

import { PageState } from '../../../../ui/compositions/page-state';
import { StatusBadge } from '../../../../ui/compositions/status-badge';
import { buttonVariants } from '../../../../ui/primitives/button';
import type { AgentWorkflowMap } from '../../agents-queries';
import { AgentDetailReadState } from '../agent-detail-read-state';

export function AgentJobsTab({
  workflow,
}: {
  workflow: UseQueryResult<AgentWorkflowMap>;
}) {
  const jobs = workflow.data?.relationships.filter(
    (relationship) => relationship.kind === 'job',
  );
  return (
    <div className="p-5">
      <section className="rounded-[11px] border border-border">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <h2 className="m-0 text-entity font-medium">Scheduled work</h2>
            <p className="mt-1 mb-0 text-meta text-text-secondary">
              Read-only jobs scoped to this AI employee.
            </p>
          </div>
          <Link
            className={buttonVariants({ size: 'sm', variant: 'outline' })}
            to="/jobs"
            search={{
              q: '',
              status: 'all',
              page: 1,
              sort: 'name',
              desc: false,
            }}
          >
            Manage jobs
          </Link>
        </header>
        {jobs === undefined ? (
          <AgentDetailReadState label="jobs" query={workflow} />
        ) : jobs.length ? (
          <ul className="m-0 list-none divide-y divide-border p-0">
            {jobs.map((job) => (
              <li
                className="grid gap-2 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:items-center"
                key={job.id}
              >
                <div className="min-w-0 wrap-anywhere">
                  <p className="m-0 text-ui font-medium">{job.name}</p>
                  <p className="m-0 text-meta text-text-secondary">
                    {job.schedule}
                  </p>
                </div>
                <StatusBadge status={job.status} />
                <span className="font-mono text-meta text-text-secondary">
                  {job.nextRun ? (
                    <>
                      Next{' '}
                      <time dateTime={job.nextRun}>
                        {new Date(job.nextRun).toLocaleString()}
                      </time>
                    </>
                  ) : (
                    'No next run'
                  )}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <PageState
            description="Use Manage jobs to set up scheduled work."
            icon={<CalendarClock size={18} aria-hidden="true" />}
            kind="empty"
            title="No scheduled jobs"
          />
        )}
      </section>
    </div>
  );
}
