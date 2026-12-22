import { Hash, LockKeyhole, MessageCircle } from 'lucide-react';

import { channelKey } from '../people-format';
import type { PersonWork } from '../people-queries';

type Channel = Pick<
  PersonWork,
  'providerLabel' | 'workspaceName' | 'channelName' | 'channelKind'
>;

function ChannelIcon({ kind }: { kind: string }) {
  // "Direct message" already names the kind, so only the others get a label.
  if (kind === 'direct')
    return <MessageCircle className="size-3.5 shrink-0" aria-hidden="true" />;
  const [Icon, label] =
    kind === 'group'
      ? ([LockKeyhole, 'Group conversation'] as const)
      : ([Hash, 'Channel'] as const);
  return (
    <>
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </>
  );
}

/** One line per distinct chat app, workspace and channel, or "No channels yet". */
export function PersonChannels({ work }: { work: Channel[] }) {
  const channels = new Map(work.map((item) => [channelKey(item), item]));
  if (channels.size === 0)
    return <span className="text-text-secondary">No channels yet</span>;
  return (
    <ul className="m-0 grid list-none gap-1 p-0 text-xs">
      {Array.from(channels, ([key, channel]) => (
        <li
          className="flex flex-wrap items-center gap-x-1.5 wrap-anywhere text-text-secondary"
          key={key}
        >
          <span className="font-mono">{channel.providerLabel}</span>
          {channel.workspaceName ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{channel.workspaceName}</span>
            </>
          ) : null}
          <span aria-hidden="true">·</span>
          <span className="inline-flex min-w-0 items-center gap-1 text-text">
            <ChannelIcon kind={channel.channelKind} />
            <span>{channel.channelName}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
