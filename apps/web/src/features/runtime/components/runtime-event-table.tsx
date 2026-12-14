import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { ScrollText } from 'lucide-react';

import { PageState } from '../../../ui/compositions/page-state';
import { Button } from '../../../ui/primitives/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../ui/primitives/table';
import type { RuntimeEventPage } from '../runtime-queries';

export function RuntimeEventTable({
  data: { events, page, pageSize, hasNext },
  onPageChange,
}: {
  data: RuntimeEventPage;
  onPageChange: (page: number) => void;
}) {
  // Paging requires an online session check before the route can change.
  const online = useSyncExternalStore(onlineManager.subscribe, () =>
    onlineManager.isOnline(),
  );
  return (
    <>
      {events.length ? (
        <div
          aria-label="Audit events"
          className="max-h-[480px] overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring"
          role="region"
          tabIndex={0}
        >
          <Table className="min-w-xl">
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
                  <TableCell className="whitespace-normal wrap-anywhere">
                    {event.eventType}
                  </TableCell>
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
          Page {page} · {pageSize} records per page
        </span>
        <div className="flex gap-2" role="group" aria-label="Audit pages">
          <Button
            aria-label="Previous audit page"
            disabled={!online || page === 1}
            size="sm"
            variant="outline"
            onClick={() => onPageChange(page - 1)}
          >
            Previous
          </Button>
          <Button
            aria-label="Next audit page"
            disabled={!online || !hasNext}
            size="sm"
            variant="outline"
            onClick={() => onPageChange(page + 1)}
          >
            Next
          </Button>
        </div>
      </footer>
    </>
  );
}
