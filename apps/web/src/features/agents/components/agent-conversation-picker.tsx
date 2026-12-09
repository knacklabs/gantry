import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  channelConversationsQuery,
  discoverChannelConversations,
  joinChannelConversation,
  type ChannelConversation,
  type ChannelConversationPage,
} from '../../channel-accounts/channel-account-queries';
import { Button } from '../../../ui/primitives/button';

export function AgentConversationPicker({
  providerAccountId,
  conversations,
  selectedId,
  onSelect,
}: {
  providerAccountId: string;
  conversations: ChannelConversation[];
  selectedId: string;
  onSelect(id: string): void;
}) {
  const queryClient = useQueryClient();
  const [pages, setPages] = useState<ChannelConversationPage[]>([]);
  const join = useMutation({
    mutationFn: (id: string) => joinChannelConversation(providerAccountId, id),
  });
  const discovery = useMutation({
    mutationFn: (cursor: string | undefined) =>
      discoverChannelConversations(providerAccountId, cursor),
    onMutate: () => join.reset(),
    onSuccess: (page, cursor) => {
      setPages((previous) => (cursor ? [...previous, page] : [page]));
      if (
        page.conversations.some(
          (item) => item.id === selectedId && !item.joined,
        )
      )
        onSelect('');
      void queryClient.invalidateQueries({
        queryKey: channelConversationsQuery().queryKey,
      });
    },
  });
  const items = new Map<string, ChannelConversation & { joined?: boolean }>();
  for (const item of conversations) items.set(item.id, item);
  for (const page of pages)
    for (const item of page.conversations) items.set(item.id, item);
  const nextCursor = pages.at(-1)?.nextCursor;

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          disabled={discovery.isPending || join.isPending}
          onClick={() => discovery.mutate(undefined)}
        >
          {discovery.isPending && !discovery.variables
            ? 'Discovering conversations…'
            : 'Discover conversations'}
        </Button>
        {nextCursor ? (
          <Button
            type="button"
            variant="secondary"
            disabled={discovery.isPending || join.isPending}
            onClick={() => discovery.mutate(nextCursor)}
          >
            {discovery.isPending && discovery.variables
              ? 'Loading more…'
              : 'Load more conversations'}
          </Button>
        ) : null}
      </div>
      {discovery.isError || join.isError ? (
        <p className="m-0 text-xs text-danger" role="alert">
          {join.error?.message || discovery.error?.message}
        </p>
      ) : null}
      <div className="grid gap-2" aria-label="Conversations">
        {items.size ? (
          [...items.values()].map((conversation) => {
            const joined = conversation.joined;
            const joining =
              join.isPending && join.variables === conversation.id;
            return (
              <Button
                key={conversation.id}
                type="button"
                variant="outline"
                aria-pressed={selectedId === conversation.id}
                disabled={join.isPending}
                className={`grid h-auto w-full grid-cols-[1fr_auto] items-center gap-3 rounded-lg p-3 text-left whitespace-normal ${selectedId === conversation.id ? 'border-text bg-surface-muted' : 'border-border bg-surface'}`}
                onClick={() => {
                  if (discovery.isError) discovery.reset();
                  if (joined !== false) {
                    join.reset();
                    onSelect(conversation.id);
                    return;
                  }
                  onSelect('');
                  join.mutate(conversation.id, {
                    onSuccess: ({ conversation: receipt }) => {
                      setPages((previous) =>
                        previous.map((page) => ({
                          ...page,
                          conversations: page.conversations.map((item) =>
                            item.id === receipt.id ? receipt : item,
                          ),
                        })),
                      );
                      onSelect(receipt.id);
                    },
                  });
                }}
              >
                <span>
                  <strong className="block text-sm">
                    {conversation.title ?? conversation.id}
                  </strong>
                  <span className="block text-xs text-text-secondary">
                    {conversation.kind}
                  </span>
                </span>
                <span className="text-xs text-text-secondary">
                  {joining
                    ? 'Joining…'
                    : joined === false
                      ? 'Join channel'
                      : joined
                        ? 'Joined'
                        : 'Stored'}
                </span>
              </Button>
            );
          })
        ) : (
          <p className="m-0 rounded-md border border-border bg-surface p-3 text-sm text-text-secondary">
            {nextCursor
              ? 'No joined conversations on this page. Load more conversations to continue.'
              : 'No conversations are stored for this account. Invite the bot to a channel, then discover again.'}
          </p>
        )}
      </div>
    </>
  );
}
