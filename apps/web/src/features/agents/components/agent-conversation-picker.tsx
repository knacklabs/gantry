import { useState } from 'react';
import {
  discoverChannelConversations,
  joinChannelConversation,
} from '../../channel-accounts/channel-account-queries';
import type { ConversationChoice } from '../../../ui/compositions/conversation-pill';
import {
  ConversationPillList,
  type ConversationPillLabels,
} from '../../../ui/compositions/conversation-pill-list';
import { usePagedConversations } from '../../../ui/compositions/use-paged-conversations';

/** The most conversations one setup can install, as in workspace onboarding. */
export const CONVERSATION_LIMIT = 10;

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
  selected,
  onChange,
}: {
  providerAccountId: string;
  providerId: string;
  employee: string;
  selected: ConversationChoice[];
  /** Takes an updater, because a join finishes after other picks were made. */
  onChange(
    update: (current: ConversationChoice[]) => ConversationChoice[],
  ): void;
}) {
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState('');
  const [joins, setJoins] = useState<Record<string, Join>>({});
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

  function add(choice: ConversationChoice) {
    onChange((current) =>
      current.some((item) => item.id === choice.id) ||
      current.length >= CONVERSATION_LIMIT
        ? current
        : [...current, choice],
    );
  }
  async function choose(choice: ConversationChoice) {
    setNotice('');
    const state = joins[choice.id]?.state;
    if (state === 'joining') return;
    if (selected.some((item) => item.id === choice.id))
      return onChange((current) =>
        current.filter((item) => item.id !== choice.id),
      );
    if (selected.length >= CONVERSATION_LIMIT)
      return setNotice(`Choose up to ${CONVERSATION_LIMIT} conversations.`);
    if (choice.joined || state === 'joined') return add(choice);
    setJoins((current) => ({ ...current, [choice.id]: { state: 'joining' } }));
    try {
      await joinChannelConversation(providerAccountId, choice.id);
      setJoins((current) => ({ ...current, [choice.id]: { state: 'joined' } }));
      add({ ...choice, joined: true });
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
      selected={selected}
      selectionLimit={CONVERSATION_LIMIT}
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
    >
      {notice && (
        <p className="conversation-pill-help" role="status">
          {notice}
        </p>
      )}
    </ConversationPillList>
  );
}
