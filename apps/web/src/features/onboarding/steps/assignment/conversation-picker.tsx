import { RefreshCw } from 'lucide-react';

import { Button } from '../../../../ui/primitives/button';
import { SearchField } from '../../../../ui/compositions/search-field';
import { ChannelPill, ChannelPillSkeleton } from '../../channels/channel-pill';
import { useLoadOnScroll } from '../../channels/use-load-on-scroll';
import type {
  ConversationChoice,
  useSlackChannels,
} from '../../channels/use-slack-channels';

export function ConversationPicker({
  list,
  search,
  setSearch,
  selected,
  choose,
  error,
}: {
  list: ReturnType<typeof useSlackChannels>;
  search: string;
  setSearch: (value: string) => void;
  selected: ConversationChoice | null;
  choose: (choice: ConversationChoice) => void;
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
  const visible =
    selected && !choices.some((item) => item.id === selected.id)
      ? [selected, ...choices]
      : choices;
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
          disabled={channels.fetchStatus !== 'idle' || query !== search}
          onClick={() => void channels.refetch()}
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
        {visible.map((choice) => (
          <ChannelPill
            key={choice.id}
            channel={choice}
            selected={choice.id === selected?.id}
            state={choice.joined ? 'joined' : 'idle'}
            disabled={!choice.joined}
            onClick={() => choose(choice)}
          />
        ))}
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
    </section>
  );
}
