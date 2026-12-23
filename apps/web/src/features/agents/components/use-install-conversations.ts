import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';

import {
  channelAccountQueryKeys,
  installAgentConversation,
  joinChannelConversation,
  replaceConversationApprovers,
} from '../../channel-accounts/channel-account-queries';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import { agentQueryKeys } from '../agents-queries';
import type { useConversationApprovers } from './use-conversation-approvers';

/**
 * Installs the employee in each chosen conversation, one at a time: join
 * (Slack), save approvers, install. A conversation that fails is named with
 * the server's reason and the rest still run. Saving again runs only the
 * conversations that are not installed yet or changed since they were saved.
 */
export function useInstallConversations({
  agentId,
  providerAccountId,
  joinFirst,
  memoryScope,
  conversations,
  approvers,
  onInstalled,
}: {
  agentId?: string;
  providerAccountId: string;
  /** Slack conversations are joined before they are installed. */
  joinFirst: boolean;
  memoryScope: 'conversation' | 'agent' | 'app';
  conversations: { id: string; name: string }[];
  approvers: ReturnType<typeof useConversationApprovers>;
  onInstalled: () => void;
}) {
  const queryClient = useQueryClient();
  // What was saved for each installed conversation, so an edit made after a
  // partial failure is saved again instead of dropped.
  const installed = useRef(new Map<string, string>());
  return useMutation({
    mutationFn: async () => {
      if (!agentId || !providerAccountId || !conversations.length)
        throw new Error('Choose an account and conversation before finishing.');
      const failures: string[] = [];
      for (const { id, name } of conversations) {
        const userIds = approvers.idsOf(id);
        const saved = `${[...userIds].sort().join(',')}|${memoryScope}`;
        if (installed.current.get(id) === saved) continue;
        try {
          if (!userIds.length) throw new Error('Choose at least one approver.');
          if (!installed.current.has(id) && joinFirst)
            await joinChannelConversation(providerAccountId, id);
          await replaceConversationApprovers(id, userIds);
          await installAgentConversation({
            agentId,
            conversationId: id,
            providerAccountId,
            memoryScope,
          });
          installed.current.set(id, saved);
        } catch (error) {
          failures.push(
            `Could not install ${name}. ${error instanceof Error ? error.message : 'Try again.'}`,
          );
        }
      }
      // Installed ones stay installed, so the lists update even when another failed.
      if (installed.current.size)
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: agentQueryKeys.all }),
          queryClient.invalidateQueries({
            queryKey: channelAccountQueryKeys.all,
          }),
          queryClient.invalidateQueries({
            queryKey: navigationSummaryQuery.queryKey,
          }),
        ]);
      if (failures.length) throw new Error(failures.join(' '));
    },
    onSuccess: onInstalled,
  });
}
