import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';

import { MetricTile } from '../../../ui/compositions/metric-tile';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { StatusList } from '../../../ui/compositions/status-list';
import { Badge } from '../../../ui/primitives/badge';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { guardrailsQuery } from '../runtime-queries';

export function GuardrailsRoute() {
  return (
    <PageContainer className="tabular-nums">
      <PageHeader
        eyebrow="Runtime"
        title="Guardrails"
        description="View the configured permissions and sandbox limits for this installation."
      />
      <GuardrailSettings />
    </PageContainer>
  );
}

function GuardrailSettings() {
  const query = useQuery(guardrailsQuery);
  if (!query.isSuccess || query.fetchStatus === 'paused') {
    return <AgentDetailReadState label="guardrails" query={query} />;
  }
  const settings = query.data;
  if (!settings) {
    return (
      <PageState
        kind="error"
        icon={<Lock aria-hidden="true" />}
        title="Access restricted"
        description="Ask your administrator for access to guardrails."
      />
    );
  }
  return (
    <>
      <div className="grid gap-4 md:grid-cols-3">
        <MetricTile
          label={
            <span className="text-text-secondary">Blocked outbound hosts</span>
          }
          value={settings.blockedHostCount}
          detail="Network settings"
        />
        <MetricTile
          label={<span className="text-text-secondary">Blocked patterns</span>}
          value={settings.blockedPatternCount}
          detail="Commands and paths for auto-approve"
        />
        <MetricTile
          label={<span className="text-text-secondary">Trusted folders</span>}
          value={settings.trustedFolderCount}
          detail="Folder permissions"
        />
      </div>
      <Panel title="Runtime settings">
        <StatusList
          items={[
            {
              id: 'auto-approve',
              label: 'Auto-approve',
              action: (
                <Badge variant="neutral">
                  {settings.autoApprove ? 'On' : 'Off'}
                </Badge>
              ),
            },
            {
              id: 'sandbox',
              label: 'Sandbox type',
              action:
                settings.sandboxProvider === 'direct'
                  ? 'Direct'
                  : 'Sandbox runtime',
            },
            {
              id: 'cpu',
              label: 'CPU time (seconds)',
              action: settings.cpuSeconds,
            },
            { id: 'memory', label: 'Memory (MB)', action: settings.memoryMb },
            {
              id: 'processes',
              label: 'Maximum processes',
              action: settings.maxProcesses,
            },
          ]}
        />
      </Panel>
    </>
  );
}
