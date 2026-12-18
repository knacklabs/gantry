import { LockKeyhole, RefreshCw } from 'lucide-react';

import { Button } from '../../../../ui/primitives/button';
import { SearchField } from '../../../../ui/compositions/search-field';
import { ChannelPill, ChannelPillSkeleton } from '../../channels/channel-pill';
import { useLoadOnScroll } from '../../channels/use-load-on-scroll';
import type {
  Selection,
  useJoinChannels,
} from '../../channels/use-join-channels';
import type { useSlackChannels } from '../../channels/use-slack-channels';

export function ConversationPicker({
  list,
  search,
  setSearch,
  selected,
  choose,
  joins,
  employee,
  notice,
  error,
}: {
  list: ReturnType<typeof useSlackChannels>;
  search: string;
  setSearch: (value: string) => void;
  selected: Selection[];
  joins: ReturnType<typeof useJoinChannels>;
  employee: string;
  notice: string;
  choose: (choice: Selection) => void;
  error: string | null;
}) {
  const {
    channels,
    query,
    choices,
    paused,
    keepSearching,
    canScroll,
    loadMore,
  } = list;
  const { box, end } = useLoadOnScroll(canScroll, loadMore);
  const settled = channels.isSuccess && channels.fetchStatus === 'idle';
  const available = choices.filter(
    (choice) => !selected.some((item) => item.id === choice.id),
  );
  function pill(choice: Selection, pressed: boolean) {
    const state = joins.state(choice);
    const result = state === 'failed' ? joins.results[choice.id] : undefined;
    return (
      <ChannelPill
        key={choice.id}
        channel={choice}
        selected={pressed}
        state={state}
        failure={result?.state === 'failed' ? result.message : undefined}
        onClick={() => choose(choice)}
      />
    );
  }
  return (
    <section
      className="assignment-section assignment-picker"
      aria-labelledby="assignment-conversation-title"
    >
      <div className="assignment-channel-heading">
        <h2 id="assignment-conversation-title">Choose where it works</h2>
        <Button
          type="button"
          variant="outline"
          disabled={
            joins.running || channels.fetchStatus !== 'idle' || query !== search
          }
          onClick={() => {
            joins.refresh();
            void channels.refetch();
          }}
        >
          <RefreshCw aria-hidden="true" /> Refresh channels
        </Button>
      </div>
      <SearchField
        id="assignment-search"
        label="Search Slack channels"
        value={search}
        onChange={setSearch}
        maxLength={80}
        placeholder="Find a Slack channel"
        aria-controls="assignment-channels"
      />
      <div
        key={query}
        id="assignment-channels"
        ref={box}
        className="assignment-conversations"
        tabIndex={0}
        role="region"
        aria-label="Slack channel list"
        aria-busy={channels.isFetching}
      >
        {selected.length > 0 && (
          <p className="channel-label">Selected · {selected.length} of 10</p>
        )}
        {[
          ...selected.map((item) => pill(item, true)),
          selected.length > 0 && available.length > 0 && (
            <p key="all" className="channel-label">
              All channels
            </p>
          ),
          ...available.map((item) => pill(item, false)),
        ]}
        {channels.isFetching && (
          <div
            role="status"
            aria-label="Loading Slack channels"
            className="channel-loading"
          >
            {Array.from({ length: channels.isPending ? 8 : 3 }, (_, index) => (
              <ChannelPillSkeleton key={index} />
            ))}
          </div>
        )}
        {canScroll && (
          <div ref={end} className="channel-end" aria-hidden="true" />
        )}
        {paused && settled && (
          <>
            <p className="assignment-help" role="status">
              {choices.length
                ? 'Search paused. There are more channels to check.'
                : 'No match in the channels checked so far.'}
            </p>
            <Button type="button" variant="outline" onClick={keepSearching}>
              Keep searching
            </Button>
          </>
        )}
        {!choices.length && !channels.hasNextPage && settled && (
          <p className="assignment-help" role="status">
            {query
              ? 'No matching channels. Try another name.'
              : 'Invite the bot to a Slack conversation, then refresh this list.'}
          </p>
        )}
      </div>
      {channels.isPaused ? (
        <p className="assignment-help" role="status">
          You’re offline. Reconnect to load Slack channels.
        </p>
      ) : error ? (
        <>
          <p className="assignment-help" role="alert">
            {error}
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
      ) : null}
      <div id="invite-tip" className="assignment-help assignment-tip">
        <LockKeyhole aria-hidden="true" />
        <p>
          Private channels appear here after you invite the bot. In the Slack
          channel, type <code>/invite @{employee}</code>, then press Refresh
          channels.
        </p>
      </div>
      <div className="assignment-join">
        <Button
          type="button"
          disabled={!joins.count || joins.running}
          onClick={() => {
            box.current?.scrollTo({ top: 0 });
            joins.join();
          }}
        >
          Join selected channels ({joins.count})
        </Button>
        <p className="assignment-help" role="status">
          {joins.summary && joins.summary + '.'} {notice}
        </p>
      </div>
    </section>
  );
}
