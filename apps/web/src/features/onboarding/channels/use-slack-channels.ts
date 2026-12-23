import type { ConversationChoice } from '../../../ui/compositions/conversation-pill';
import { usePagedConversations } from '../../../ui/compositions/use-paged-conversations';
import { onboardingApi } from '../api';

export type { ConversationChoice };

export function useSlackChannels(
  accountId: string,
  version: number | undefined,
  search: string,
) {
  return usePagedConversations({
    queryKey: ['onboarding', 'workspace-channels', accountId, version],
    fetchPage: (request, signal) =>
      onboardingApi.channels(
        { providerAccountId: accountId, ...request },
        { signal },
      ),
    search,
    enabled: Boolean(accountId),
  });
}
