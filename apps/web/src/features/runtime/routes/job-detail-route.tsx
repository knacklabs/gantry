import { useQuery } from '@tanstack/react-query';
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from '@tanstack/react-router';
import { ArrowLeft, CalendarClock, SearchX } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import {
  PageHeader,
  ConsoleTitle,
  PendingTitle,
} from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import { Button } from '../../../ui/primitives/button';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { jobDetailQuery, jobSchedule } from '../runtime-queries';
import { jobStatusLabel } from '../runtime-search';

export function JobDetailRoute() {
  return (
    <PageContainer className="wrap-anywhere [&_[data-slot=badge]]:text-text">
      <JobDetailContent />
    </PageContainer>
  );
}

function JobDetailContent() {
  const { jobId } = useParams({ from: '/jobs/$jobId' });
  const search = useSearch({ from: '/jobs/$jobId' });
  const navigate = useNavigate({ from: '/jobs/$jobId' });
  const detail = useQuery(jobDetailQuery(jobId));
  if (detail.data === undefined) {
    return (
      <>
        {detail.isPending && detail.fetchStatus !== 'paused' ? (
          <PendingTitle>Loading job</PendingTitle>
        ) : (
          <ConsoleTitle>Job unavailable</ConsoleTitle>
        )}
        <AgentDetailReadState label="job history" query={detail} />
      </>
    );
  }
  const back = (
    <Link
      className="inline-flex min-h-11 w-fit items-center gap-2 text-ui text-text-secondary hover:text-text"
      search={{ q: '', status: 'all', page: 1, sort: 'next_run', desc: false }}
      to="/jobs"
    >
      <ArrowLeft size={15} aria-hidden="true" /> Jobs
    </Link>
  );
  if (!detail.data) {
    return (
      <>
        <ConsoleTitle>Job not found</ConsoleTitle>
        <PageState
          kind="empty"
          icon={<SearchX aria-hidden="true" />}
          title="Check the job link"
          description="Return to Jobs to choose an available job."
          action={back}
        />
      </>
    );
  }

  const { job, runs } = detail.data;
  const run = runs.find((item) => item.run_id === search.run) ?? runs[0];

  return (
    <>
      {back}
      <PageHeader
        title={job.name}
        description={jobSchedule(job)}
        action={<StatusBadge status={jobStatusLabel(job.status)} />}
      />
      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <div className="grid content-start gap-4">
          <Panel title="Next run">
            <p className="m-0 p-4 text-ui tabular-nums">
              {job.next_run
                ? new Date(job.next_run).toLocaleString()
                : 'Not scheduled'}
            </p>
          </Panel>
          {run && (
            <Panel title="Recent runs">
              <div
                role="group"
                aria-label="Recent runs"
                className="max-h-80 divide-y divide-border overflow-y-auto"
              >
                {runs.map((item) => (
                  <Button
                    aria-pressed={run.run_id === item.run_id}
                    className="h-auto min-h-11 w-full justify-between gap-3 rounded-none px-4 py-3 text-left text-ui whitespace-normal tabular-nums aria-pressed:bg-surface-strong"
                    key={item.run_id}
                    variant="ghost"
                    type="button"
                    onClick={() =>
                      void navigate({ search: { run: item.run_id } })
                    }
                  >
                    {new Date(item.started_at).toLocaleString()}
                    <StatusBadge status={item.status} />
                  </Button>
                ))}
              </div>
            </Panel>
          )}
        </div>
        {run ? (
          <Panel
            title="Run result"
            className="self-start"
            description={
              run.ended_at
                ? `Ended ${new Date(run.ended_at).toLocaleString()}`
                : `Started ${new Date(run.started_at).toLocaleString()}`
            }
            action={<StatusBadge status={run.status} />}
          >
            <div
              className="grid gap-3 p-5 text-ui whitespace-pre-wrap"
              aria-live="polite"
            >
              {run.result_summary && (
                <p className="m-0">{run.result_summary}</p>
              )}
              {run.error_summary && (
                <p className="m-0">Error: {run.error_summary}</p>
              )}
              {!run.result_summary && !run.error_summary && (
                <p className="m-0">No result recorded.</p>
              )}
            </div>
          </Panel>
        ) : (
          <PageState
            kind="empty"
            icon={<CalendarClock aria-hidden="true" />}
            title="No runs yet"
            description="Check back after this job runs."
          />
        )}
      </div>
    </>
  );
}
