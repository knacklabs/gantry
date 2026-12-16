import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Lock } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { auditPagination } from '../components/audit-pagination';
import { RuntimeEventTable } from '../components/runtime-event-table';
import { activityQuery } from '../runtime-queries';

export function ActivityRoute() {
  const { page, pageSize } = useSearch({ from: '/activity' });
  const navigate = useNavigate({ from: '/activity' });
  const pagination = auditPagination(page, pageSize);
  const query = useQuery(activityQuery(pagination.block));

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Runtime"
        title="Activity"
        description="View recorded events in this workspace, newest first."
      />
      <Panel className="min-w-0 overflow-hidden">
        {query.isError || query.fetchStatus === 'paused' ? (
          <AgentDetailReadState label="activity" query={query} />
        ) : query.data === null ? (
          <PageState
            kind="error"
            icon={<Lock aria-hidden="true" />}
            title="Access restricted"
            description="Ask your administrator for access to activity."
          />
        ) : (
          <RuntimeEventTable
            pagination={pagination}
            loadingLabel="Loading activity"
            data={query.data}
            onPageChange={(page, pageSize) =>
              void navigate({ resetScroll: false, search: { page, pageSize } })
            }
          />
        )}
      </Panel>
    </PageContainer>
  );
}
