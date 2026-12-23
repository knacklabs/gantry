import { Button } from '../../../../ui/primitives/button';
import {
  ConversationPillList,
  type ConversationPillLabels,
} from '../../../../ui/compositions/conversation-pill-list';
import type {
  Selection,
  useJoinChannels,
} from '../../channels/use-join-channels';
import type { useSlackChannels } from '../../channels/use-slack-channels';

const labels: ConversationPillLabels = {
  search: 'Search Slack channels',
  placeholder: 'Find a Slack channel',
  region: 'Slack channel list',
  loading: 'Loading Slack channels',
  retry: 'Retry channels',
  retryPage: 'Retry channel page',
  refresh: 'Refresh channels',
  all: 'All channels',
  offline: 'You’re offline. Reconnect to load Slack channels.',
  empty: 'Invite the bot to a Slack conversation, then refresh this list.',
  noMatch: 'No matching channels. Try another name.',
  paused: 'Search paused. There are more channels to check.',
  pausedNoMatch: 'No match in the channels checked so far.',
};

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
  return (
    <section
      className="assignment-section assignment-picker"
      aria-labelledby="assignment-conversation-title"
    >
      <ConversationPillList
        list={list}
        search={search}
        setSearch={setSearch}
        selected={selected}
        selectionLimit={10}
        stateOf={joins.state}
        failureOf={(choice) => {
          const result = joins.results[choice.id];
          return joins.state(choice) === 'failed' && result?.state === 'failed'
            ? result.message
            : undefined;
        }}
        onChoose={choose}
        onRefresh={() => {
          joins.refresh();
          void list.channels.refetch();
        }}
        refreshDisabled={joins.running}
        error={error}
        labels={labels}
        regionClassName="assignment-conversations"
        heading={
          <h2 id="assignment-conversation-title">Choose where it works</h2>
        }
        tip={
          <>
            Private channels appear here after you invite the bot. In the Slack
            channel, type <code>/invite @{employee}</code>, then press Refresh
            channels.
          </>
        }
      >
        <div className="assignment-join">
          <Button
            type="button"
            disabled={!joins.count || joins.running}
            onClick={() => {
              list.box.current?.scrollTo({ top: 0 });
              joins.join();
            }}
          >
            Join selected channels ({joins.count})
          </Button>
          <p className="assignment-help" role="status">
            {joins.summary && joins.summary + '.'} {notice}
          </p>
        </div>
      </ConversationPillList>
    </section>
  );
}
