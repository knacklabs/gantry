import { Hash, LoaderCircle, LockKeyhole, MessageCircle } from 'lucide-react';
import type { ComponentProps } from 'react';

import { Button } from '../../../ui/primitives/button';
import { Skeleton } from '../../../ui/primitives/skeleton';
import type { ConversationChoice } from './use-slack-channels';

const labels = {
  idle: '',
  joining: 'Joining…',
  joined: 'Joined',
  'needs-invite': 'Needs invite',
  failed: 'Failed',
};

export function ChannelPill({
  channel,
  state,
  selected,
  ...props
}: ComponentProps<typeof Button> & {
  channel: ConversationChoice;
  state: keyof typeof labels;
  selected: boolean;
}) {
  const [Icon, typeLabel] =
    channel.kind === 'direct'
      ? ([MessageCircle, 'Direct message'] as const)
      : channel.isPrivate
        ? ([LockKeyhole, 'Private channel'] as const)
        : ([Hash, 'Public channel'] as const);
  return (
    <Button
      {...props}
      type="button"
      variant="outline"
      className="channel-pill"
      data-state={state}
      aria-pressed={selected}
    >
      <Icon aria-hidden="true" />
      <span className="sr-only">{typeLabel}</span>
      <span>{channel.name}</span>
      {state === 'joining' && (
        <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
      )}
      {labels[state] && <span className="channel-tag">{labels[state]}</span>}
    </Button>
  );
}

export function ChannelPillSkeleton() {
  return <Skeleton className="channel-skeleton motion-reduce:animate-none" />;
}
