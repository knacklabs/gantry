import type { UseQueryResult } from '@tanstack/react-query';
import { Archive } from 'lucide-react';
import { PageState } from '../../ui/compositions/page-state';
import { Button } from '../../ui/primitives/button';

export function ArchiveState({ query }: { query: UseQueryResult }) {
  if (query.isPaused)
    return (
      <PageState
        kind="offline"
        icon={<Archive />}
        title="You’re offline"
        description="Reconnect to view archived data."
      />
    );
  if (query.isError)
    return (
      <PageState
        kind="error"
        icon={<Archive />}
        title="Could not load archived data"
        description={query.error.message}
        action={
          <Button
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Retry
          </Button>
        }
      />
    );
  return (
    <PageState
      kind="loading"
      icon={<Archive />}
      title="Loading archived data"
      description="Loading archived data."
    />
  );
}

export function countLabel(count: number, unit: string) {
  return count.toLocaleString() + ' ' + unit + (count === 1 ? '' : 's');
}

export function ArchiveTime({ date }: { date: string }) {
  return (
    <time className="tabular-nums" dateTime={date}>
      {new Date(date).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })}
    </time>
  );
}
