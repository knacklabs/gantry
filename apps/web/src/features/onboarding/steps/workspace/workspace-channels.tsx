import { Check, Hash, LockKeyhole } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { SearchField } from '../../../../ui/compositions/search-field';
import { Button } from '../../../../ui/primitives/button';
import { Skeleton } from '../../../../ui/primitives/skeleton';
import {
  revealWorkspaceError,
  workspaceError,
  type useWorkspace,
} from './use-workspace';

export function WorkspaceChannels({
  state,
}: {
  state: ReturnType<typeof useWorkspace>;
}) {
  const { channels, choices, pending, join, refreshChannels } = state;
  const { query, canScroll, loadMore, paused } = state;
  const box = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const settled = channels.isSuccess && channels.fetchStatus === 'idle';
  useEffect(() => {
    if (!canScroll || !end.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) loadMore();
      },
      { root: box.current, rootMargin: '0px 0px 72px' },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [canScroll, loadMore]);
  return (
    <section
      className="workspace-channel-section"
      aria-labelledby="workspace-channels-title"
    >
      <div className="workspace-channel-heading">
        <h2 id="workspace-channels-title">Slack channels</h2>
        <Button
          type="button"
          variant="ghost"
          disabled={channels.fetchStatus !== 'idle' || Boolean(pending)}
          onClick={() => void refreshChannels()}
        >
          Refresh channels
        </Button>
      </div>
      <p>
        Check where the bot can work. Public channels can be joined here.
        Private channels need an invite in Slack; invite the bot, then refresh.
      </p>
      <SearchField
        id="workspace-search"
        label="Search Slack channels"
        placeholder="Search Slack channels"
        aria-controls="workspace-channel-list"
        value={state.search}
        maxLength={80}
        onChange={state.setSearch}
      />
      <span className="sr-only" role="status">
        {query &&
          settled &&
          `${choices.length} matching channel${choices.length === 1 ? '' : 's'}${channels.hasNextPage || canScroll ? ' so far' : ''}`}
      </span>
      <div
        key={query}
        ref={box}
        id="workspace-channel-list"
        className="workspace-channel-list"
        tabIndex={0}
        role="region"
        aria-label="Slack channel list"
        aria-busy={channels.isFetching}
      >
        {channels.isPaused && (
          <p role="status" className="sticky top-0 bg-[var(--surface)]">
            You’re offline. Reconnect to load Slack channels.
          </p>
        )}
        <ul className="workspace-channels">
          {choices.map((item) => (
            <li key={item.id}>
              {item.isPrivate ? (
                <LockKeyhole aria-hidden="true" />
              ) : (
                <Hash aria-hidden="true" />
              )}
              <span className="workspace-channel-name" title={item.name}>
                {item.name}
              </span>
              <span className="workspace-joined" data-joined={item.joined}>
                {item.joined ? (
                  <>
                    <Check aria-hidden="true" />
                    Joined
                  </>
                ) : (
                  'Not joined'
                )}
              </span>
              {!item.joined &&
                (item.kind === 'channel' && !item.isPrivate ? (
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={`Join ${item.name}`}
                    disabled={Boolean(pending)}
                    onClick={() => void join(item.id)}
                  >
                    {pending === item.id ? 'Joining…' : 'Join'}
                  </Button>
                ) : (
                  <span>Invite the bot</span>
                ))}
            </li>
          ))}
        </ul>
        {channels.isFetching && (
          <div
            role="status"
            aria-label="Loading Slack channels"
            className="sticky bottom-0 bg-[var(--surface)]"
          >
            {Array.from({ length: channels.isPending ? 10 : 3 }, (_, index) => (
              <div className="workspace-channel-placeholder" key={index}>
                <Skeleton className="h-5 w-full motion-reduce:animate-none" />
              </div>
            ))}
          </div>
        )}
        {canScroll && <div ref={end} aria-hidden="true" />}
        {paused && settled && (
          <>
            <p>No match in the channels checked so far.</p>
            <Button
              type="button"
              variant="outline"
              onClick={state.keepSearching}
            >
              Keep searching
            </Button>
          </>
        )}
        {!choices.length && !channels.hasNextPage && settled && (
          <p>
            {query
              ? 'No matching channels. Try another name.'
              : 'Invite the bot to a Slack channel, then refresh the list. A joined channel is needed to continue.'}
          </p>
        )}
      </div>
      {channels.isError && !channels.isPaused && (
        <>
          <p role="alert" ref={revealWorkspaceError}>
            {workspaceError(channels.error)}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={channels.isFetching}
            onClick={() =>
              void (channels.isFetchNextPageError
                ? channels.fetchNextPage()
                : channels.refetch())
            }
          >
            {channels.isFetchNextPageError
              ? 'Retry channel page'
              : 'Retry channels'}
          </Button>
        </>
      )}
    </section>
  );
}
