import {
  useInfiniteQuery,
  useQueries,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  channelAccountQueryKeys,
  conversationApproversQuery,
  ConversationMembersError,
  loadConversationApprovers,
  loadConversationMembers,
} from '../../channel-accounts/channel-account-queries';
import type {
  NamesStatus,
  Person,
} from '../../../ui/compositions/person-label';

const severity: Record<NamesStatus, number> = {
  shown: 0,
  unavailable: 1,
  needs_permission: 2,
};

const membersKey = (conversationId: string) =>
  [
    ...channelAccountQueryKeys.all,
    'conversation-members',
    conversationId,
  ] as const;

/**
 * The approvers chosen for each selected conversation. Saved approvers fill a
 * row until the person edits it; nothing is written until Save installation.
 */
export function useConversationApprovers(conversationIds: string[]) {
  const client = useQueryClient();
  const [edits, setEdits] = useState<Record<string, string[]>>({});
  const [checking, setChecking] = useState(false);
  const saved = useQueries({
    queries: conversationIds.map((id) => ({
      ...conversationApproversQuery(id),
      staleTime: Infinity,
      retry: false,
    })),
  });
  const savedById = new Map(
    conversationIds.map((id, index) => [id, saved[index]!]),
  );

  const savedIds = (id: string) =>
    savedById.get(id)?.data?.approvers.map((person) => person.externalUserId) ??
    [];
  const idsOf = (id: string) => edits[id] ?? savedIds(id);

  function change(id: string, update: (ids: string[]) => string[]) {
    setEdits((current) => ({
      ...current,
      [id]: [...new Set(update(current[id] ?? savedIds(id)))],
    }));
  }

  const worst = saved.reduce<NamesStatus>(
    (status, query) =>
      severity[query.data?.namesStatus ?? 'shown'] > severity[status]
        ? (query.data?.namesStatus ?? status)
        : status,
    'shown',
  );

  async function checkAgain() {
    if (checking || !conversationIds[0]) return;
    setChecking(true);
    try {
      // One call reloads the workspace's name directory on the server.
      await loadConversationApprovers(conversationIds[0], true);
      await Promise.all([
        client.invalidateQueries({
          queryKey: [...channelAccountQueryKeys.all, 'approvers'],
        }),
        client.invalidateQueries({
          queryKey: [...channelAccountQueryKeys.all, 'conversation-members'],
        }),
      ]);
    } catch {
      // The hint stays, so the person can try again.
    } finally {
      setChecking(false);
    }
  }

  return {
    idsOf,
    savedPeople: (id: string) => savedById.get(id)?.data?.approvers ?? [],
    savedState: (id: string) => {
      const query = savedById.get(id);
      return {
        loading: Boolean(query?.isPending) && !edits[id],
        failed: Boolean(query?.isError) && !edits[id],
        retry: () => void query?.refetch(),
      };
    },
    add: (id: string, userIds: string[]) =>
      change(id, (ids) => [...ids, ...userIds]),
    remove: (id: string, userId: string) =>
      change(id, (ids) => ids.filter((item) => item !== userId)),
    ready:
      conversationIds.length > 0 &&
      conversationIds.every((id) => idsOf(id).length > 0),
    namesStatus: worst,
    checking,
    checkAgain,
  };
}

/** One conversation's members, a page at a time, with the typed-ID fallback flag. */
export function useConversationMembers(conversationId: string) {
  const members = useInfiniteQuery({
    queryKey: membersKey(conversationId),
    queryFn: ({ pageParam, signal }) =>
      loadConversationMembers(conversationId, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: Boolean(conversationId),
    staleTime: Infinity,
    retry: false,
  });
  const pages = members.data?.pages;
  const people = useMemo<Person[]>(
    () => [
      ...new Map(
        pages
          ?.flatMap((page) => page.members)
          .map((person) => [person.externalUserId, person]),
      ).values(),
    ],
    [pages],
  );
  const { fetchNextPage } = members;
  const loadMore = useCallback(
    () => void fetchNextPage({ cancelRefetch: false }),
    [fetchNextPage],
  );
  // A page can hold only apps, which are not listed, so keep reading.
  const emptyWithNextPage =
    !people.length && members.hasNextPage && !members.isError;
  useEffect(() => {
    if (emptyWithNextPage && !members.isFetching) void members.fetchNextPage();
  }, [
    emptyWithNextPage,
    members.isFetching,
    members.fetchNextPage,
    members.data,
  ]);
  return {
    people,
    loading: members.isPending || emptyWithNextPage,
    // Providers that cannot list members, or an unreachable server, fall back to typed IDs.
    manual:
      !members.data &&
      members.isError &&
      members.error instanceof ConversationMembersError &&
      (members.error.status >= 500 || members.error.status === 0),
    error: members.isError ? members.error.message : null,
    retry: () => void members.refetch(),
    more: members.hasNextPage,
    loadingMore: members.isFetchingNextPage,
    loadMore,
    pageCount: members.data?.pages.length ?? 0,
  };
}
