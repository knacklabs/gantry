import { useQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';

import { PageState } from '../../../../ui/compositions/page-state';
import { Button } from '../../../../ui/primitives/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../../ui/primitives/table';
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
  const events = audit.data?.events;
  return (
    <div className="p-5">
      <section className="min-w-0 rounded-[11px] border border-border">
        <header className="border-b border-border px-4 py-3">
          <h2 className="m-0 text-entity font-medium">Audit record</h2>
          <p className="mt-1 mb-0 text-meta text-text-secondary">
            Recorded events for this AI employee, newest first.
          </p>
        </header>
        {events === undefined ? (
          <AgentDetailReadState label="the audit record" query={audit} />
        ) : events.length ? (
          <div
            aria-label="Audit events"
            className="max-h-[480px] overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring"
            role="region"
            tabIndex={0}
          >
            <Table>
              <TableHeader className="bg-surface-muted font-mono text-meta">
                <TableRow className="border-border">
                  <TableHead scope="col">Time</TableHead>
                  <TableHead scope="col">Action</TableHead>
                  <TableHead scope="col">Actor</TableHead>
                  <TableHead scope="col">Conversation</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((event) => (
                  <TableRow className="border-border" key={event.eventId}>
                    <TableCell className="text-text-secondary tabular-nums">
                      <time dateTime={event.createdAt}>
                        {new Date(event.createdAt).toLocaleString()}
                      </time>
                    </TableCell>
                    <TableCell>{event.eventType}</TableCell>
                    <TableCell className="whitespace-normal wrap-anywhere">
                      {event.actor.kind === 'system'
                        ? `System · ${event.actor.source}`
                        : `${event.actor.kind === 'human' ? 'Person' : 'Service'} · ${event.actor.personId}`}
                    </TableCell>
                    <TableCell className="whitespace-normal wrap-anywhere">
                      {event.conversationId ?? '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <PageState
            description={
              page === 1
                ? 'New activity will appear here.'
                : 'Go to the previous page to see newer events.'
            }
            icon={<ScrollText size={18} aria-hidden="true" />}
            kind="empty"
            title="No audit events on this page"
          />
        )}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
          <span aria-live="polite" className="text-meta text-text-secondary">
            Page {page}
            {audit.data ? ` · ${audit.data.pageSize} records per page` : null}
          </span>
          <div className="flex gap-2" role="group" aria-label="Audit pages">
            <Button
              aria-label="Previous audit page"
              disabled={page === 1}
              size="sm"
              variant="outline"
              onClick={() => onPageChange(page - 1)}
            >
              Previous
            </Button>
            <Button
              aria-label="Next audit page"
              disabled={!audit.data?.hasNext}
              size="sm"
              variant="outline"
              onClick={() => onPageChange(page + 1)}
            >
              Next
            </Button>
          </div>
        </footer>
      </section>
    </div>
  );
}
