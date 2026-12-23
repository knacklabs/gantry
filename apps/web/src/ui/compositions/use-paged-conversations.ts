import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import type { ConversationChoice } from './conversation-pill';
import { useLoadOnScroll } from './use-load-on-scroll';

export type ConversationPage = {
  items: ConversationChoice[];
  nextCursor: string | null;
};

export type ConversationPageRequest = {
  query?: string;
  cursor?: string;
  limit: number;
};

/**
 * Loads a searchable list of conversations a page at a time. The first page
 * asks for 20, the list grows by 10 as the pill area scrolls, and a search
 * that matches nothing in three pages in a row pauses until asked to go on.
 */
export function usePagedConversations({
  queryKey,
  fetchPage,
  search,
  enabled,
}: {
  /** Identifies the account and anything else that makes a different list. */
  queryKey: readonly unknown[];
  fetchPage: (
    request: ConversationPageRequest,
    signal: AbortSignal,
  ) => Promise<ConversationPage>;
  search: string;
  enabled: boolean;
}) {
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
    queryKey: [...queryKey, query],
    queryFn: ({ pageParam, signal }) =>
      fetchPage({ query: query || undefined, ...pageParam }, signal),
    initialPageParam: { cursor: undefined as string | undefined, limit: 20 },
    getNextPageParam: (page) =>
      page.nextCursor ? { cursor: page.nextCursor, limit: 10 } : undefined,
    enabled,
    // A fresh provider row supersedes a local join even if its fields are unchanged.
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
  // The server can return more than the requested minimum. Keep the rest for scrolling.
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
  const canScroll =
    canLoad && choices.length === limit && (hasNextPage || byId.size > limit);
  const loadMore = () => setLimit(limit + 10);
  const scroll = useLoadOnScroll(canScroll, loadMore);
  return {
    channels,
    choices,
    byId,
    query,
    paused,
    keepSearching: () => setResumeAt(pages.length),
    canScroll,
    box: scroll.box,
    end: scroll.end,
  };
}

export type PagedConversations = ReturnType<typeof usePagedConversations>;
