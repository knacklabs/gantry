import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  onboardingApi,
  type OnboardingWorkspaceDiscoverResponse,
} from '../api';

export type ConversationChoice =
  OnboardingWorkspaceDiscoverResponse['items'][number];

export function useSlackChannels(
  accountId: string,
  version: number | undefined,
  search: string,
) {
  const [query, setQuery] = useState(search);
  const [limit, setLimit] = useState(20);
  const [resumeAt, setResumeAt] = useState(0);
  useEffect(() => {
    if (query === search) return;
    const timer = window.setTimeout(
      () => {
        setQuery(search);
        setLimit(20);
        setResumeAt(0);
      },
      search ? 350 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [query, search]);
  const channels = useInfiniteQuery({
    queryKey: ['onboarding', 'workspace-channels', accountId, version, query],
    queryFn: ({ pageParam, signal }) =>
      onboardingApi.channels(
        {
          providerAccountId: accountId,
          query: query || undefined,
          ...pageParam,
        },
        { signal },
      ),
    initialPageParam: { cursor: undefined as string | undefined, limit: 20 },
    getNextPageParam: (page) =>
      page.nextCursor ? { cursor: page.nextCursor, limit: 10 } : undefined,
    enabled: Boolean(accountId),
    // A fresh Slack row supersedes a local join even if its fields are unchanged.
    structuralSharing: false,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const pages = channels.data?.pages ?? [];
  const byId = new Map<string, ConversationChoice>();
  let emptyPages = 0;
  for (const [index, page] of pages.entries()) {
    const before = byId.size;
    for (const item of page.items) {
      byId.set(item.id, item);
    }
    emptyPages = index >= resumeAt && byId.size === before ? emptyPages + 1 : 0;
  }
  // Slack can return more than the requested minimum. Keep the rest for scrolling.
  const choices = [...byId.values()].slice(0, limit);
  const paused = Boolean(query) && channels.hasNextPage && emptyPages >= 3;
  const canLoad =
    channels.fetchStatus === 'idle' &&
    !channels.isError &&
    !paused &&
    query === search;
  const { fetchNextPage, hasNextPage } = channels;
  useEffect(() => {
    if (canLoad && hasNextPage && choices.length < limit) void fetchNextPage();
  }, [
    canLoad,
    hasNextPage,
    choices.length,
    limit,
    fetchNextPage,
    pages.length,
  ]);
  return {
    channels,
    choices,
    byId,
    query,
    paused,
    keepSearching: () => setResumeAt(pages.length),
    canScroll:
      canLoad && choices.length === limit && (hasNextPage || byId.size > limit),
    loadMore: () => setLimit(limit + 10),
  };
}
