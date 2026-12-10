import type { UseQueryResult } from '@tanstack/react-query';
import { RefreshCw, WifiOff } from 'lucide-react';

import { PageState } from '../../../ui/compositions/page-state';
import { Button } from '../../../ui/primitives/button';

export function AgentDetailReadState({
  label,
  query,
}: {
  label: string;
  query: Pick<UseQueryResult, 'fetchStatus' | 'isError' | 'refetch'>;
}) {
  if (query.fetchStatus === 'paused') {
    return (
      <PageState
        description={`Connect to the internet to load ${label}.`}
        icon={<WifiOff size={18} aria-hidden="true" />}
        kind="offline"
        title="You’re offline"
      />
    );
  }
  if (query.isError) {
    return (
      <PageState
        action={
          <Button variant="outline" onClick={() => void query.refetch()}>
            Retry
          </Button>
        }
        description={`Try loading ${label} again.`}
        icon={<RefreshCw size={18} aria-hidden="true" />}
        kind="error"
        title={`Could not load ${label}`}
      />
    );
  }
  return (
    <PageState
      description={`Loading ${label}.`}
      icon={<RefreshCw size={18} aria-hidden="true" />}
      kind="loading"
      title={`Loading ${label}`}
    />
  );
}
