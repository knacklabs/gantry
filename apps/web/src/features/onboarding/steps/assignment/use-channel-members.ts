import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  onboardingApi,
  OnboardingApiError,
  type OnboardingMembersResponse,
} from '../../api';
import type { Selection } from '../../channels/use-join-channels';

export function useChannelMembers(accountId: string, conversation?: Selection) {
  const client = useQueryClient();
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
  const people = [
    ...new Map(
      members.data?.pages
        .flatMap((page) => page.members)
        .map((member) => [member.externalUserId, member]),
    ).values(),
  ];
  const manual =
    !members.data &&
    members.isError &&
    members.error instanceof OnboardingApiError &&
    (members.error.status >= 500 || members.error.status === 0);
  const names = new Map<string, string>();
  for (const [, data] of client.getQueriesData<
    InfiniteData<OnboardingMembersResponse>
  >({
    queryKey: ['onboarding', 'members', accountId],
  })) {
    for (const page of data?.pages ?? [])
      for (const member of page.members)
        names.set(member.externalUserId, member.displayName);
  }
  return {
    names,
    error: members.error,
    fields: {
      direct,
      members: people,
      loading: !direct && members.isPending,
      manual,
      retry: () => void members.refetch(),
      more: members.hasNextPage,
      loadingMore: members.isFetchingNextPage,
      loadMore: () => void members.fetchNextPage(),
    },
  };
}
