import type { UseQueryResult } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';

import { PageState } from '../../../../ui/compositions/page-state';
import { StatusBadge } from '../../../../ui/compositions/status-badge';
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
        <header className="border-b border-border px-4 py-3">
          <h2 className="m-0 text-entity font-medium">Scheduled work</h2>
          <p className="mt-1 mb-0 text-meta text-text-secondary">
            Read-only jobs scoped to this AI employee.
          </p>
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
            description="Scheduled work will appear here."
            icon={<CalendarClock size={18} aria-hidden="true" />}
            kind="empty"
            title="No jobs for this AI employee yet."
          />
        )}
      </section>
    </div>
  );
}
