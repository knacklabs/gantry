import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  onboardingApi,
  OnboardingApiError,
  type OnboardingMembersResponse,
  type OnboardingPerson,
  type OnboardingPeopleResponse,
} from '../../api';
import type { Selection } from '../../channels/use-join-channels';

const severity = { shown: 0, unavailable: 1, needs_permission: 2 };

export function useChannelMembers(
  accountId: string,
  conversation: Selection | undefined,
  selectedIds: string[],
) {
  const client = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>();
  const direct = conversation?.kind === 'direct';
  const members = useInfiniteQuery({
    queryKey: ['onboarding', 'members', accountId, conversation?.id],
    queryFn: ({ pageParam, signal }) =>
      onboardingApi.members(
        {
          providerAccountId: accountId,
          externalConversationId: conversation!.id,
          cursor: pageParam,
          limit: 50,
        },
        { signal },
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: Boolean(accountId && conversation && !direct),
    staleTime: Infinity,
    retry: false,
  });

  const people = new Map<string, OnboardingPerson>();
  for (const [, data] of client.getQueriesData<
    InfiniteData<OnboardingMembersResponse>
  >({ queryKey: ['onboarding', 'members', accountId] })) {
    for (const page of data?.pages ?? [])
      for (const person of page.members)
        people.set(person.externalUserId, person);
  }

  const requestedIds = [...new Set(selectedIds)]
    .filter((id) => !people.has(id))
    .sort();
  const peopleLookup = useQuery({
    queryKey: ['onboarding', 'people', accountId, requestedIds],
    queryFn: async ({ signal }) => {
      const result: OnboardingPeopleResponse = {
        people: [],
        namesStatus: 'shown',
      };
      for (let i = 0; i < requestedIds.length; i += 100) {
        const response = await onboardingApi.people(
          {
            providerAccountId: accountId,
            externalUserIds: requestedIds.slice(i, i + 100),
          },
          { signal },
        );
        result.people.push(...response.people);
        if (severity[response.namesStatus] > severity[result.namesStatus])
          result.namesStatus = response.namesStatus;
      }
      const found = new Set(
        result.people.map((person) => person.externalUserId),
      );
      return {
        ...result,
        filteredIds: requestedIds.filter((id) => !found.has(id)),
      };
    },
    enabled: Boolean(accountId && requestedIds.length && members.isFetched),
    staleTime: Infinity,
    retry: false,
  });

  if (peopleLookup.data) {
    for (const person of peopleLookup.data.people)
      people.set(person.externalUserId, person);
  } else {
    // Only a completed lookup can confirm that an absent person was filtered.
    for (const id of requestedIds)
      people.set(id, { externalUserId: id, displayName: id });
  }

  const pagePeople = [
    ...new Map(
      members.data?.pages
        .flatMap((page) => page.members)
        .map((person) => [person.externalUserId, person]),
    ).values(),
  ];
  const emptyWithNextPage =
    !pagePeople.length && members.hasNextPage && !members.isError;
  useEffect(() => {
    if (emptyWithNextPage && !members.isFetching) void members.fetchNextPage();
  }, [
    emptyWithNextPage,
    members.isFetching,
    members.fetchNextPage,
    members.data,
  ]);

  const manual =
    !members.data &&
    members.isError &&
    members.error instanceof OnboardingApiError &&
    (members.error.status >= 500 || members.error.status === 0);

  async function checkAgain() {
    if (!accountId || !conversation || direct || checking) return;
    setChecking(true);
    setRefreshError(undefined);
    try {
      await onboardingApi.members({
        providerAccountId: accountId,
        externalConversationId: conversation.id,
        limit: 50,
        refresh: 1,
      });
      await client.resetQueries({
        queryKey: ['onboarding', 'members', accountId],
      });
      await client.resetQueries({
        queryKey: ['onboarding', 'people', accountId],
      });
    } catch (failure) {
      setRefreshError(failure);
    } finally {
      setChecking(false);
    }
  }

  return {
    people,
    filteredIds: peopleLookup.data?.filteredIds,
    resolving:
      checking ||
      (requestedIds.length > 0 && !direct && peopleLookup.isPending),
    error: refreshError ?? members.error,
    fields: {
      direct,
      members: pagePeople,
      loading: !direct && (members.isPending || emptyWithNextPage),
      manual,
      retryPeople: peopleLookup.isError
        ? () => void peopleLookup.refetch()
        : undefined,
      retry: () => {
        setRefreshError(undefined);
        void members.refetch();
      },
      more: members.hasNextPage,
      loadingMore: members.isFetchingNextPage,
      loadMore: () => void members.fetchNextPage({ cancelRefetch: false }),
      namesStatus: members.data?.pages[0]?.namesStatus,
      checkAgain,
      checking,
      pageCount: members.data?.pages.length ?? 0,
    },
  };
}
