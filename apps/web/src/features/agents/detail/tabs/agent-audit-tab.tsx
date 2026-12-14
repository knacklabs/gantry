import { useQuery } from '@tanstack/react-query';

import { RuntimeEventTable } from '../../../runtime/components/runtime-event-table';
import { agentAuditQuery } from '../../agents-queries';
import { AgentDetailReadState } from '../agent-detail-read-state';

export function AgentAuditTab({
  agentId,
  page,
  onPageChange,
}: {
  agentId: string;
  page: number;
  onPageChange: (page: number) => void;
}) {
  const audit = useQuery(agentAuditQuery(agentId, page));
  return (
    <div className="p-5">
      <section className="min-w-0 rounded-[11px] border border-border">
        <header className="border-b border-border px-4 py-3">
          <h2 className="m-0 text-entity font-medium">Audit record</h2>
          <p className="mt-1 mb-0 text-meta text-text-secondary">
            Recorded events for this AI employee, newest first.
          </p>
        </header>
        {!audit.isSuccess || audit.fetchStatus === 'paused' ? (
          <AgentDetailReadState label="the audit record" query={audit} />
        ) : (
          <RuntimeEventTable data={audit.data} onPageChange={onPageChange} />
        )}
      </section>
    </div>
  );
}
