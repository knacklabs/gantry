import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useLayoutEffect, useRef, useState } from 'react';

import {
  browserCsrfHeader,
  browserFetch,
} from '../../../lib/auth/browser-auth';
import { isReportedRequestError } from '../../../lib/auth/request-errors';
import { notify } from '../../../ui/compositions/notify';
import {
  ConsoleTitle,
  PendingTitle,
} from '../../../ui/compositions/page-header';
import { PageContainer } from '../../../ui/compositions/page-container';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import {
  agentDetailQuery,
  agentQueryKeys,
  agentWorkflowMapQuery,
} from '../agents-queries';
import type { AgentDetailTab } from '../agents-search';
import { AgentDetailHeader } from '../detail/agent-detail-header';
import { AgentDetailReadState } from '../detail/agent-detail-read-state';
import { AgentDetailTabs } from '../detail/agent-detail-tabs';
import { AgentStatusDialog } from '../detail/agent-status-dialog';
import { AgentAccessTab } from '../detail/tabs/agent-access-tab';
import { AgentApprovalsTab } from '../detail/tabs/agent-approvals-tab';
import { AgentAuditTab } from '../detail/tabs/agent-audit-tab';
import { AgentConversationsTab } from '../detail/tabs/agent-conversations-tab';
import { AgentJobsTab } from '../detail/tabs/agent-jobs-tab';
import { AgentOverviewTab } from '../detail/tabs/agent-overview-tab';
import { AgentSettingsTab } from '../detail/tabs/agent-settings-tab';
import { AgentUsageTab } from '../detail/tabs/agent-usage-tab';
import { AgentWorkflowMapView } from '../detail/workflow-map/agent-workflow-map';
import { AgentCreateDialog } from './agent-create-route';

export function AgentDetailRoute() {
  const { agentId } = useParams({ from: '/agents/$agentId' });
  const { tab, auditPage, pageSize } = useSearch({ from: '/agents/$agentId' });
  const navigate = useNavigate({ from: '/agents/$agentId' });
  const queryClient = useQueryClient();
  const detail = useQuery(agentDetailQuery(agentId));
  const workflow = useQuery(agentWorkflowMapQuery(agentId));
  const detailRef = useRef<HTMLDivElement>(null);
  const [pendingMapTab, setPendingMapTab] = useState<AgentDetailTab | null>(
    null,
  );
  const [statusOpen, setStatusOpen] = useState(false);
  const [deploymentOpen, setDeploymentOpen] = useState(false);
  const status = useMutation({
    mutationFn: async (action: 'enable' | 'disable') => {
      const response = await browserFetch(
        `/ui/api/agents/${encodeURIComponent(agentId)}/${action}`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: browserCsrfHeader(),
        },
      );
      if (!response.ok) throw new Error('Availability could not be updated.');
    },
    onSuccess: (_, action) => {
      notify.success(`AI employee ${action}d`);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: agentQueryKeys.all }),
        queryClient.invalidateQueries({
          queryKey: navigationSummaryQuery.queryKey,
        }),
      ]);
    },
  });
  useLayoutEffect(() => {
    if (pendingMapTab === null || tab !== pendingMapTab) return;

    detailRef.current
      ?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
      ?.focus();
    setPendingMapTab(null);
  }, [pendingMapTab, tab]);
  if (!detail.data)
    return (
      <PageContainer>
        {detail.isPending && detail.fetchStatus !== 'paused' ? (
          <PendingTitle>Loading employee</PendingTitle>
        ) : (
          <ConsoleTitle>Employee unavailable</ConsoleTitle>
        )}
        <AgentDetailReadState label="the AI employee" query={detail} />
      </PageContainer>
    );

  const agent = detail.data.agent;
  const action =
    agent.status === 'offboarded'
      ? null
      : agent.status === 'active'
        ? 'disable'
        : 'enable';
  const selectTab = (next: AgentDetailTab) =>
    void navigate({ resetScroll: false, search: { tab: next } });
  const openDeployment = () => setDeploymentOpen(true);
  const openStatus = () => {
    status.reset();
    setStatusOpen(true);
  };
  const panels = {
    overview: (
      <AgentOverviewTab agent={agent} onDeployRequest={openDeployment} />
    ),
    conversations: (
      <AgentConversationsTab agent={agent} onDeployRequest={openDeployment} />
    ),
    jobs: <AgentJobsTab workflow={workflow} />,
    access: <AgentAccessTab agent={agent} />,
    audit: (
      <AgentAuditTab
        agentId={agent.id}
        page={auditPage ?? 1}
        pageSize={pageSize}
        onPageChange={(page, pageSize) =>
          void navigate({
            resetScroll: false,
            search: {
              tab: 'audit',
              auditPage: page === 1 ? undefined : page,
              pageSize,
            },
          })
        }
      />
    ),
    approvals: <AgentApprovalsTab agentId={agent.id} workflow={workflow} />,
    usage: <AgentUsageTab agent={agent} />,
    settings: <AgentSettingsTab agent={agent} onStatusRequest={openStatus} />,
  };

  return (
    <PageContainer ref={detailRef}>
      <AgentDetailHeader agent={agent} />
      <AgentWorkflowMapView
        key={`workflow:${agent.id}`}
        agent={agent}
        workflow={workflow}
        onActivate={(next) => {
          setPendingMapTab(next);
          selectTab(next);
        }}
      />
      <AgentDetailTabs key={agent.id} value={tab} onValueChange={selectTab}>
        {panels[tab]}
      </AgentDetailTabs>
      {action ? (
        <AgentStatusDialog
          action={action}
          agent={agent}
          failed={status.isError && !isReportedRequestError(status.error)}
          open={statusOpen}
          pending={status.isPending}
          onOpenChange={setStatusOpen}
          onConfirm={() =>
            status.mutate(action, { onSuccess: () => setStatusOpen(false) })
          }
        />
      ) : null}
      {deploymentOpen ? (
        <AgentCreateDialog
          existingAgent={agent}
          startAt="account"
          onClose={() => {
            setDeploymentOpen(false);
            void queryClient.invalidateQueries({
              queryKey: agentWorkflowMapQuery(agent.id).queryKey,
            });
          }}
        />
      ) : null}
    </PageContainer>
  );
}
