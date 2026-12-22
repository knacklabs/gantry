import { queryOptions } from '@tanstack/react-query';

import { browserCsrfHeader, browserFetch } from '../../lib/auth/browser-auth';
import { operationsQueryKeys } from './operations-queries';

export type OwnerAttentionItem = {
  id: string;
  kind:
    | 'access_refused'
    | 'approval_not_delivered'
    | 'credential_missing'
    | 'internal_error';
  summary: string;
  nextStep: string | null;
  /** A command the owner runs, when the Console has no screen for the fix. */
  command: string | null;
  employee: { id: string; name: string } | null;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  fix: { label: string; to: string; search?: Record<string, string> } | null;
};

export const attentionQueryKey = [
  ...operationsQueryKeys.all,
  'attention',
] as const;

/** Administrators only: other roles get `null`, and the Console hides the list. */
export const attentionQuery = queryOptions({
  queryKey: attentionQueryKey,
  staleTime: 0,
  // Reload on the same rules as the sidebar count, so the list keeps up with it.
  refetchInterval: 60_000,
  refetchOnWindowFocus: true,
  queryFn: async ({ signal }): Promise<OwnerAttentionItem[] | null> => {
    const response = await browserFetch('/ui/api/attention', {
      credentials: 'same-origin',
      signal,
    });
    if (response.status === 403) return null;
    if (!response.ok) throw new Error('Stuck items could not be loaded.');
    return ((await response.json()) as { items: OwnerAttentionItem[] }).items;
  },
});

export function attentionCountLabel(count: number): string {
  return count === 1
    ? '1 stuck item needs you'
    : `${count} stuck items need you`;
}

export async function dismissAttention(id: string) {
  const response = await browserFetch(
    `/ui/api/attention/${encodeURIComponent(id)}/dismiss`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: browserCsrfHeader(),
    },
  );
  if (!response.ok) throw new Error('The item could not be dismissed.');
}
