import { useQuery } from '@tanstack/react-query';

import { auditPagination } from '../../../runtime/components/audit-pagination';
import { RuntimeEventTable } from '../../../runtime/components/runtime-event-table';
import { agentAuditQuery } from '../../agents-queries';
import { AgentDetailReadState } from '../agent-detail-read-state';

export function AgentAuditTab({
  agentId,
  page,
  pageSize,
  onPageChange,
}: {
  agentId: string;
  page: number;
  pageSize?: number;
  onPageChange: (page: number, pageSize: number) => void;
}) {
  const pagination = auditPagination(page, pageSize);
  const audit = useQuery(agentAuditQuery(agentId, pagination.block));
  return (
    <div className="p-5">
      <section className="min-w-0 rounded-[11px] border border-border">
        <header className="border-b border-border px-4 py-3">
          <h2 className="m-0 text-entity font-medium">Audit record</h2>
          <p className="mt-1 mb-0 text-meta text-text-secondary">
            Recorded events for this AI employee, newest first.
          </p>
        </header>
        {audit.isError || audit.fetchStatus === 'paused' ? (
          <AgentDetailReadState label="the audit record" query={audit} />
        ) : (
          <RuntimeEventTable
            pagination={pagination}
            loadingLabel="Loading the audit record"
            data={audit.data}
            onPageChange={onPageChange}
          />
        )}
      </section>
    </div>
  );
}
