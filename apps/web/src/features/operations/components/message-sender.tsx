import { Bot, UserRound } from 'lucide-react';

import { PersonRoleBadge } from '../../people/components/person-role-badge';
import { Avatar, AvatarFallback } from '../../../ui/primitives/avatar';
import { Badge } from '../../../ui/primitives/badge';

const avatarClass =
  'inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-micro font-medium';

function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  return [words[0], words.length > 1 ? words.at(-1) : '']
    .map((word) => Array.from(word ?? '')[0] ?? '')
    .join('')
    .toUpperCase();
}

/** Who sent a message: the AI employee, or a person who may be an approver. */
export function MessageSender({
  kind,
  name,
  approver = false,
}: {
  kind: 'agent' | 'person';
  name: string;
  approver?: boolean;
}) {
  const agent = kind === 'agent';
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <Avatar
        {...(agent
          ? { role: 'img', 'aria-label': 'AI employee' }
          : { 'aria-hidden': true })}
        className={`${avatarClass} ${agent ? 'bg-ink text-ink-on' : 'bg-surface-strong text-text-secondary'}`}
      >
        <AvatarFallback>
          {agent ? (
            <Bot size={15} aria-hidden="true" />
          ) : (
            initialsOf(name) || <UserRound size={14} aria-hidden="true" />
          )}
        </AvatarFallback>
      </Avatar>
      <span className="text-ui font-medium text-text">{name}</span>
      {agent ? (
        <Badge>
          <Bot aria-hidden="true" />
          Agent
        </Badge>
      ) : (
        <>
          <Badge variant="neutral">
            <UserRound aria-hidden="true" />
            Human
          </Badge>
          {approver ? <PersonRoleBadge role="approver" /> : null}
        </>
      )}
    </span>
  );
}
