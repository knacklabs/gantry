import { Check, Hash, LockKeyhole } from 'lucide-react';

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
          disabled={channels.isFetching || Boolean(pending)}
          onClick={() => void refreshChannels()}
        >
          Refresh channels
        </Button>
      </div>
      <p>
        Check where the bot can work. Public channels can be joined here.
        Private channels need an invite in Slack; invite the bot, then refresh.
      </p>
      {channels.isPending ? (
        <div role="status" aria-label="Loading Slack channels">
          <Skeleton className="h-16 w-full" />
        </div>
      ) : (
        <>
          <ul className="workspace-channels">
            {choices.map((item) => (
              <li key={item.id}>
                {item.isPrivate ? (
                  <LockKeyhole aria-hidden="true" />
                ) : (
                  <Hash aria-hidden="true" />
                )}
                <span className="workspace-channel-name">{item.name}</span>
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
          {!choices.length && !channels.isError && (
            <p>
              Invite the bot to a Slack channel, then refresh the list. A joined
              channel is needed to continue.
            </p>
          )}
          {channels.isError && (
            <p role="alert" ref={revealWorkspaceError}>
              {workspaceError(channels.error)}
            </p>
          )}
          {channels.isError ? (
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
          ) : (
            channels.hasNextPage && (
              <Button
                type="button"
                variant="outline"
                disabled={channels.isFetchingNextPage || Boolean(pending)}
                onClick={() => void channels.fetchNextPage()}
              >
                {channels.isFetchingNextPage
                  ? 'Loading channels…'
                  : 'Load more channels'}
              </Button>
            )
          )}
        </>
      )}
    </section>
  );
}
