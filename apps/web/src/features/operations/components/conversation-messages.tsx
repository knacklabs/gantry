import { useQuery } from '@tanstack/react-query';
import { MessagesSquare } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { ConsoleSearch } from '../../../ui/compositions/console-search';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { useFillHeight } from '../../../ui/compositions/use-fill-height';
import { WorkingNotes } from '../../../ui/compositions/working-notes';
import { WorkSteps } from '../../../ui/compositions/work-steps';
import {
  messageRange,
  messageRangeOptions,
  type MessageRangeOption,
} from '../message-range';
import {
  conversationMessagesQuery,
  type ConversationMessage,
  type ConversationMessageRange,
} from '../operations-queries';
import { MessageSender } from './message-sender';

const loadLimit = 50;

function senderName(message: ConversationMessage) {
  return message.senderKind === 'agent'
    ? (message.agentName ?? 'AI employee')
    : message.sender;
}

function countLabel(count: number) {
  return count === 1 ? '1 message' : `${count} messages`;
}

function scrollToNewest(
  body: HTMLElement,
  newest: { pinned: boolean; top: number },
) {
  body.scrollTop = body.scrollHeight;
  newest.top = body.scrollTop;
}

/**
 * The conversation's messages: a date range beside `leading`, a search in the top bar and a
 * panel that scrolls inside itself.
 */
export function ConversationMessages({
  conversationId,
  leading,
}: {
  conversationId: string;
  leading: ReactNode;
}) {
  const [range, setRange] = useState<{
    option: MessageRangeOption;
    bounds: ConversationMessageRange;
  }>({ option: 'all', bounds: {} });
  const [search, setSearch] = useState('');
  const messages = useQuery(
    conversationMessagesQuery(conversationId, range.bounds),
  );
  const region = useRef<HTMLDivElement>(null);
  // Whether the reader is at the newest message, and where the last scroll to it landed.
  const newest = useRef({ pinned: true, top: 0 });
  useFillHeight(region);

  const term = search.trim().toLowerCase();
  const loaded = messages.data?.messages ?? [];
  const visible = term
    ? loaded.filter(
        (message) =>
          message.text.toLowerCase().includes(term) ||
          senderName(message).toLowerCase().includes(term),
      )
    : loaded;
  const hasMore = messages.data?.hasMore ?? false;
  const ranged = range.option !== 'all';

  const [emptyTitle, emptyHint] = loaded.length
    ? [
        `No messages match this search${ranged ? ' in this range' : ''}`,
        'Try another word or sender name.',
      ]
    : ranged
      ? ['No messages in this range', 'Choose a longer range or All time.']
      : [
          'No messages yet',
          'New messages in this conversation will appear here.',
        ];

  const state = messages.isPending ? (
    <PageState kind="loading" title="Loading messages" />
  ) : messages.isError ? (
    <PageState
      kind="error"
      icon={<MessagesSquare aria-hidden="true" />}
      title="We couldn’t load the messages"
      description="Choose another range, or refresh the page."
    />
  ) : visible.length ? null : (
    <PageState
      kind="empty"
      icon={<MessagesSquare aria-hidden="true" />}
      title={emptyTitle}
      description={emptyHint}
    />
  );

  // Messages run oldest first, so open at the newest one.
  useLayoutEffect(() => {
    newest.current.pinned = true;
    scrollToNewest(region.current!, newest.current);
  }, [messages.data, term, range.option]);

  // The panel's height changes a frame after a render (the description above it wraps or
  // unwraps) and keeps its scroll position, so scroll again if the reader was at the newest.
  useLayoutEffect(() => {
    const body = region.current!;
    const resize = new ResizeObserver(() => {
      if (newest.current.pinned) scrollToNewest(body, newest.current);
    });
    resize.observe(body);
    return () => resize.disconnect();
  }, []);

  return (
    <>
      <ConsoleSearch
        id="conversation-message-search"
        label="Search messages"
        placeholder="Message or sender"
        value={search}
        onChange={setSearch}
      />
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        {leading}
        <SelectField
          size="compact"
          label="Date range"
          value={range.option}
          options={messageRangeOptions}
          // Work the bounds out once per pick, so the query key stays the same between renders.
          onValueChange={(option) =>
            setRange({ option, bounds: messageRange(option, new Date()) })
          }
        />
      </div>
      <Panel
        className="min-w-0"
        title="Recent messages"
        description={
          messages.data
            ? `${term ? `${visible.length} of ${loaded.length} match. ` : ''}${
                hasMore
                  ? `Showing the latest ${loadLimit} messages in this range. Older ones are not loaded. Choose a shorter range to see them.`
                  : `${countLabel(loaded.length)}, oldest first.`
              }`
            : undefined
        }
      >
        <div
          ref={region}
          role="region"
          aria-label="Messages"
          aria-busy={
            messages.isPending || messages.isPlaceholderData || undefined
          }
          tabIndex={0}
          onScroll={({ currentTarget: body }) => {
            // Our own scroll reaches here a frame later, when the panel may already be shorter.
            if (body.scrollTop === newest.current.top) return;
            newest.current.pinned =
              body.scrollHeight - body.scrollTop - body.clientHeight < 4;
          }}
          className="min-h-[320px] overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring"
        >
          {state ? (
            <div className="p-4">{state}</div>
          ) : (
            <div className="divide-y divide-border">
              {visible.map((message) => (
                <article className="grid gap-2 px-5 py-4" key={message.id}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <MessageSender
                      kind={message.senderKind}
                      name={senderName(message)}
                      approver={message.isApprover}
                    />
                    <time
                      className="text-meta text-text-secondary tabular-nums"
                      dateTime={message.createdAt}
                    >
                      {new Date(message.createdAt).toLocaleString()}
                    </time>
                  </div>
                  <p className="m-0 max-w-prose text-sm leading-6 whitespace-pre-wrap text-text-secondary">
                    {message.text || 'No displayable text'}
                  </p>
                  {message.workingNotes || message.workingSteps.length ? (
                    <div className="grid justify-items-start gap-0.5">
                      {message.workingNotes ? (
                        <WorkingNotes notes={message.workingNotes} />
                      ) : null}
                      {message.workingSteps.length ? (
                        <WorkSteps steps={message.workingSteps} />
                      ) : null}
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </div>
      </Panel>
    </>
  );
}
