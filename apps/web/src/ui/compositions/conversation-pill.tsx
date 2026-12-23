import { Hash, LoaderCircle, LockKeyhole, MessageCircle } from 'lucide-react';
import { useId, type ComponentProps } from 'react';

import { Button } from '../primitives/button';
import { Skeleton } from '../primitives/skeleton';

/** A conversation a person can pick, from any chat provider. */
export type ConversationChoice = {
  id: string;
  name: string;
  joined: boolean;
  kind: 'direct' | 'group' | 'channel';
  isPrivate?: boolean;
};

const labels = {
  idle: '',
  joining: 'Joining…',
  joined: 'Joined',
  'needs-invite': 'Waiting for invite… checking',
  failed: 'Failed',
};

export type ConversationPillState = keyof typeof labels;

/** The id of the invite tip a waiting pill points to. */
export const INVITE_TIP_ID = 'invite-tip';

export function ConversationPill({
  choice,
  state,
  selected,
  failure,
  ...props
}: ComponentProps<typeof Button> & {
  choice: ConversationChoice;
  failure?: string;
  state: ConversationPillState;
  selected: boolean;
}) {
  const description = useId();
  const [Icon, typeLabel] =
    choice.kind === 'direct'
      ? ([MessageCircle, 'Direct message'] as const)
      : choice.kind === 'group'
        ? ([LockKeyhole, 'Group conversation'] as const)
        : choice.isPrivate === undefined
          ? ([Hash, 'Channel'] as const)
          : choice.isPrivate
            ? ([LockKeyhole, 'Private channel'] as const)
            : ([Hash, 'Public channel'] as const);
  return (
    <>
      <Button
        {...props}
        type="button"
        variant="outline"
        className="conversation-pill"
        data-slot="conversation-pill"
        data-state={state}
        aria-pressed={selected}
        aria-describedby={
          failure
            ? description
            : state === 'needs-invite'
              ? INVITE_TIP_ID
              : undefined
        }
      >
        <Icon aria-hidden="true" />
        <span className="sr-only">{typeLabel}</span>
        <span>{choice.name}</span>
        {state === 'joining' && (
          <LoaderCircle
            aria-hidden="true"
            className="motion-safe:animate-spin"
          />
        )}
        {labels[state] && (
          <span className="conversation-pill-tag">{labels[state]}</span>
        )}
      </Button>
      {failure && (
        <span className="conversation-pill-failure" id={description}>
          {failure}
        </span>
      )}
    </>
  );
}

export function ConversationPillSkeleton() {
  return (
    <Skeleton className="conversation-pill-skeleton motion-reduce:animate-none" />
  );
}
