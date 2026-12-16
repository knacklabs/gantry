import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { ScrollText } from 'lucide-react';

import { PageState } from '../../../ui/compositions/page-state';
import { TableFrame } from '../../../ui/compositions/table-frame';
import { TablePager } from '../../../ui/compositions/table-pager';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../ui/primitives/table';
import type { RuntimeEventPage } from '../runtime-queries';

import type { auditPagination } from './audit-pagination';

export function RuntimeEventTable({
  data,
  pagination: { page, pageSize, offset },
  loadingLabel,
  onPageChange,
}: {
  data: RuntimeEventPage | undefined;
  pagination: ReturnType<typeof auditPagination>;
  loadingLabel: string;
  onPageChange: (page: number, pageSize: number) => void;
}) {
  const end = offset + pageSize;
  const events = data?.events.slice(offset, end);
  const hasNext = !!data && (end < data.events.length || data.hasNext);
  // Paging requires an online session check before the route can change.
  const online = useSyncExternalStore(onlineManager.subscribe, () =>
    onlineManager.isOnline(),
  );
  return (
    <TableFrame
      label="Audit events"
      page={page}
      scrollResetKey={String(pageSize)}
      busy={!data}
      pager={
        <TablePager
          label="Audit"
          page={page}
          pageSize={pageSize}
          hasNext={hasNext}
          disabled={!online}
          onPageChange={(next) => onPageChange(next, pageSize)}
          onPageSizeChange={(size) => onPageChange(1, size)}
        />
      }
    >
      {!events ? (
        <PageState kind="loading" title={loadingLabel} />
      ) : events.length ? (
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
    </TableFrame>
  );
}
