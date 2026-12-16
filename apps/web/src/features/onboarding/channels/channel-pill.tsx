import { Hash, LoaderCircle, LockKeyhole, MessageCircle } from 'lucide-react';
import { useId, type ComponentProps } from 'react';

import { Button } from '../../../ui/primitives/button';
import { Skeleton } from '../../../ui/primitives/skeleton';
import type { Selection } from './use-join-channels';

const labels = {
  idle: '',
  joining: 'Joining…',
  joined: 'Joined',
  'needs-invite': 'Waiting for invite… checking',
  failed: 'Failed',
};

export function ChannelPill({
  channel,
  state,
  selected,
  failure,
  ...props
}: ComponentProps<typeof Button> & {
  channel: Selection;
  failure?: string;
  state: keyof typeof labels;
  selected: boolean;
}) {
  const description = useId();
  const [Icon, typeLabel] =
    channel.kind === 'direct'
      ? ([MessageCircle, 'Direct message'] as const)
      : channel.kind === 'group'
        ? ([LockKeyhole, 'Group conversation'] as const)
        : channel.isPrivate === undefined
          ? ([Hash, 'Channel'] as const)
          : channel.isPrivate
            ? ([LockKeyhole, 'Private channel'] as const)
            : ([Hash, 'Public channel'] as const);
  return (
    <>
      <Button
        {...props}
        type="button"
        variant="outline"
        className="channel-pill"
        data-state={state}
        aria-pressed={selected}
        aria-describedby={
          failure
            ? description
            : state === 'needs-invite'
              ? 'invite-tip'
              : undefined
        }
      >
        <Icon aria-hidden="true" />
        <span className="sr-only">{typeLabel}</span>
        <span>{channel.name}</span>
        {state === 'joining' && (
          <LoaderCircle
            aria-hidden="true"
            className="motion-safe:animate-spin"
          />
        )}
        {labels[state] && <span className="channel-tag">{labels[state]}</span>}
      </Button>
      {failure && (
        <span className="assignment-help channel-failure" id={description}>
          {failure}
        </span>
      )}
    </>
  );
}

export function ChannelPillSkeleton() {
  return <Skeleton className="channel-skeleton motion-reduce:animate-none" />;
}
