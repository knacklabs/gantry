import { useQuery } from '@tanstack/react-query';
import { BrainCircuit, History, Lock } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { StatusList } from '../../../ui/compositions/status-list';
import { Badge } from '../../../ui/primitives/badge';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { memoryEngineQuery } from '../runtime-queries';

const runStatus = {
  running: { label: 'Running', tone: 'attention' },
  completed: { label: 'Completed', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
} as const;

export function MemoryEngineRoute() {
  return (
    <PageContainer>
      <PageHeader
        eyebrow="Runtime"
        title="Memory engine"
        description="Check when memory maintenance last ran for each employee."
      />
      <MaintenanceRuns />
    </PageContainer>
  );
}

function MaintenanceRuns() {
  const query = useQuery(memoryEngineQuery);
  if (!query.isSuccess || query.fetchStatus === 'paused') {
    return <AgentDetailReadState label="memory maintenance" query={query} />;
  }
  if (!query.data) {
    return (
      <PageState
        kind="error"
        icon={<Lock aria-hidden="true" />}
        title="Access restricted"
        description="Ask your administrator for access to memory maintenance."
      />
    );
  }
  if (!query.data.enabled) {
    return (
      <PageState
        kind="empty"
        icon={<BrainCircuit aria-hidden="true" />}
        title="Memory is off"
        description="Turn on memory in the runtime settings to use memory maintenance."
      />
    );
  }
  return (
    <Panel
      title="Recent maintenance runs"
      action={<Badge variant="neutral">Memory is on</Badge>}
    >
      {query.data.runs.length === 0 ? (
        <PageState
          kind="empty"
          icon={<History aria-hidden="true" />}
          title="No maintenance runs yet"
          description="Check back after the first maintenance run."
        />
      ) : (
        <StatusList
          items={query.data.runs.map((run, index) => {
            const { label, tone } = runStatus[run.status];
            return {
              id: String(index),
              label: <span className="wrap-anywhere">{run.agentName}</span>,
              tone,
              detail: (
                <div className="flex flex-wrap gap-x-4 tabular-nums">
                  <time dateTime={run.startedAt}>
                    Started {new Date(run.startedAt).toLocaleString()}
                  </time>
                  {run.completedAt && (
                    <time dateTime={run.completedAt}>
                      Ended {new Date(run.completedAt).toLocaleString()}
                    </time>
                  )}
                </div>
              ),
              action: (
                <Badge variant={tone} className="text-text">
                  {label}
                </Badge>
              ),
            };
          })}
        />
      )}
    </Panel>
  );
}
