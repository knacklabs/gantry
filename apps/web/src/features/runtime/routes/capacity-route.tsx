import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';

import { MetricTile } from '../../../ui/compositions/metric-tile';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { capacityQuery } from '../runtime-queries';

export function CapacityRoute() {
  return (
    <PageContainer className="tabular-nums">
      <PageHeader
        eyebrow="Runtime"
        title="Capacity"
        description="See how much work is running and how long messages have waited across this installation."
      />
      <CapacityFigures />
    </PageContainer>
  );
}

function CapacityFigures() {
  const query = useQuery(capacityQuery);
  if (!query.isSuccess || query.fetchStatus === 'paused') {
    return <AgentDetailReadState label="capacity" query={query} />;
  }
  const data = query.data;
  if (!data) {
    return (
      <PageState
        kind="error"
        icon={<Lock aria-hidden="true" />}
        title="Access restricted"
        description="Ask your administrator for access to capacity."
      />
    );
  }
  const wait = data.oldestWaitSeconds;
  return (
    <Panel
      title="Installation capacity"
      description="Host CPU limits can reduce how much work each worker runs at once."
    >
      <div className="grid gap-4 p-4 lg:grid-cols-3">
        <MetricTile
          label={<span className="text-text-secondary">Live slots in use</span>}
          value={data.liveInUse}
          detail={
            data.liveLimit === null
              ? 'No live workers are reporting'
              : `Limit as configured: ${data.liveLimit}`
          }
        />
        <MetricTile
          label={<span className="text-text-secondary">Job slots in use</span>}
          value={data.jobsInUse}
          detail={
            data.jobLimit === null
              ? 'No job workers are reporting'
              : `Limit as configured: ${data.jobLimit}`
          }
        />
        <MetricTile
          label={<span className="text-text-secondary">Messages waiting</span>}
          value={data.waiting}
          detail={
            data.waiting === 0
              ? 'No messages are waiting'
              : `Oldest wait: ${wait < 60 ? `${wait} sec` : `${Math.floor(wait / 60)} min`}`
          }
        />
      </div>
    </Panel>
  );
}
