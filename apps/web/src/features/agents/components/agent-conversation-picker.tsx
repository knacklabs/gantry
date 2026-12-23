import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import {
  channelConversationsQuery,
  discoverChannelConversations,
  joinChannelConversation,
  type ConversationSummary,
} from '../../channel-accounts/channel-account-queries';
import type { ConversationChoice } from '../../../ui/compositions/conversation-pill';
import {
  ConversationPillList,
  type ConversationPillLabels,
} from '../../../ui/compositions/conversation-pill-list';
import { usePagedConversations } from '../../../ui/compositions/use-paged-conversations';

const labels: ConversationPillLabels = {
  search: 'Search conversations',
  placeholder: 'Find a conversation',
  region: 'Conversation list',
  loading: 'Loading conversations',
  retry: 'Retry conversations',
  retryPage: 'Retry conversation page',
  refresh: 'Refresh',
  all: 'All conversations',
  offline: 'You’re offline. Reconnect to load conversations.',
  empty: 'Invite the bot to a conversation, then refresh this list.',
  noMatch: 'No matching conversations. Try another name.',
  paused: 'Search paused. There are more conversations to check.',
  pausedNoMatch: 'No match in the conversations checked so far.',
};

type Join =
  | { state: 'joining' | 'joined' }
  | { state: 'failed'; message: string };

function choiceKind(kind: string): ConversationChoice['kind'] {
  return kind === 'direct' || kind === 'group' ? kind : 'channel';
}

export function AgentConversationPicker({
  providerAccountId,
  providerId,
  employee,
  conversations,
  selectedId,
  onSelect,
}: {
  providerAccountId: string;
  providerId: string;
  employee: string;
  /** Conversations already stored for this account, to name a choice made earlier. */
  conversations: ConversationSummary[];
  selectedId: string;
  onSelect(id: string): void;
}) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<ConversationChoice>();
  const [joins, setJoins] = useState<Record<string, Join>>({});
  const attempt = useRef(0);
  // Pages are not cached under the channel account keys, so saving the
  // installation never reloads and re-saves the whole list.
  const list = usePagedConversations({
    queryKey: ['channel-account-discovery', providerAccountId],
    fetchPage: async (request, signal) => {
      const page = await discoverChannelConversations(
        providerAccountId,
        request,
        signal,
      );
      return {
        nextCursor: page.nextCursor,
        items: page.conversations.map((item) => ({
          id: item.id,
          name: item.title ?? item.id,
          kind: choiceKind(item.kind),
          joined: item.joined,
          isPrivate: item.isPrivate,
        })),
      };
    },
    search,
    enabled: true,
  });
  const stored = conversations.find((item) => item.id === selectedId);
  const chosen = selectedId
    ? (list.byId.get(selectedId) ??
      (picked?.id === selectedId ? picked : undefined) ??
      (stored && {
        id: stored.id,
        name: stored.title ?? stored.id,
        kind: choiceKind(stored.kind),
        joined: true,
      }))
    : undefined;

  function select(choice: ConversationChoice | undefined) {
    setPicked(choice);
    onSelect(choice?.id ?? '');
    if (choice)
      void queryClient.invalidateQueries({
        queryKey: channelConversationsQuery().queryKey,
      });
  }
  async function choose(choice: ConversationChoice) {
    const mine = ++attempt.current;
    if (selectedId === choice.id) return select(undefined);
    const state = joins[choice.id]?.state;
    if (choice.joined || state === 'joined') return select(choice);
    if (state === 'joining') return;
    select(undefined);
    setJoins((current) => ({ ...current, [choice.id]: { state: 'joining' } }));
    try {
      await joinChannelConversation(providerAccountId, choice.id);
      setJoins((current) => ({ ...current, [choice.id]: { state: 'joined' } }));
      if (attempt.current === mine) select(choice);
    } catch (error) {
      setJoins((current) => ({
        ...current,
        [choice.id]: {
          state: 'failed',
          message:
            error instanceof Error
              ? error.message
              : 'Could not join. Try again.',
        },
      }));
    }
  }

  return (
    <ConversationPillList
      list={list}
      search={search}
      setSearch={setSearch}
      selected={chosen ? [chosen] : []}
      selectionLimit={1}
      stateOf={(choice) =>
        choice.joined ? 'joined' : (joins[choice.id]?.state ?? 'idle')
      }
      failureOf={(choice) => {
        const join = joins[choice.id];
        return join?.state === 'failed' ? join.message : undefined;
      }}
      onChoose={(choice) => void choose(choice)}
      onRefresh={() => {
        setJoins({});
        void list.channels.refetch();
      }}
      error={list.channels.isError ? list.channels.error.message : null}
      labels={labels}
      tip={
        providerId === 'slack' ? (
          <>
            Private channels appear here after you invite the bot. In the Slack
            channel, type <code>/invite @{employee}</code>, then press Refresh.
          </>
        ) : undefined
      }
    />
  );
}
