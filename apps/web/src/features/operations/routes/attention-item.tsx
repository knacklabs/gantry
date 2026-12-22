import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  KeyRound,
  SendHorizontal,
  ShieldOff,
  TriangleAlert,
} from 'lucide-react';

import { Button, buttonVariants } from '../../../ui/primitives/button';
import { CopyButton } from '../../../ui/primitives/copy-button';
import { formatLastActive } from '../../people/people-format';
import type { OwnerAttentionItem } from '../attention-queries';

const kindIcons = {
  access_refused: ShieldOff,
  approval_not_delivered: SendHorizontal,
  credential_missing: KeyRound,
  internal_error: TriangleAlert,
} satisfies Record<OwnerAttentionItem['kind'], unknown>;

/** One thing an AI employee is stuck on, with its fix link and Dismiss. */
export function AttentionItem({
  dismissing,
  item,
  onDismiss,
}: {
  dismissing: boolean;
  item: OwnerAttentionItem;
  onDismiss: (id: string) => void;
}) {
  const Icon = kindIcons[item.kind];
  const lastSeen = formatLastActive(item.lastSeenAt);
  const summaryId = `attention-${item.id}`;
  const facts = [
    item.employee?.name,
    item.count > 1 ? `Seen ${item.count} times` : null,
  ].filter(Boolean);

  return (
    <li className="grid gap-3 px-4 py-4 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-start md:px-6">
      <Icon
        className="hidden size-[17px] text-text-secondary sm:mt-0.5 sm:block"
        aria-hidden="true"
      />
      <div className="grid min-w-0 gap-1.5">
        <p id={summaryId} className="m-0 text-ui font-medium text-text">
          {item.summary}
        </p>
        {item.nextStep ? <NextStep item={item} /> : null}
        <p className="m-0 text-meta text-text-muted">
          {facts.length ? `${facts.join(' · ')} · ` : ''}
          {lastSeen ? (
            <time dateTime={item.lastSeenAt} title={lastSeen.date}>
              Last seen {lastSeen.relative.toLowerCase()}
            </time>
          ) : (
            'Last seen date unavailable'
          )}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        {item.fix ? (
          <Link
            aria-describedby={summaryId}
            className={buttonVariants({
              size: 'sm',
              variant: 'outline',
              className: 'pointer-coarse:min-h-11',
            })}
            search={item.fix.search as never}
            to={item.fix.to as never}
          >
            {item.fix.label}
            <ArrowRight aria-hidden="true" />
          </Link>
        ) : null}
        <Button
          aria-describedby={summaryId}
          className="pointer-coarse:min-h-11"
          disabled={dismissing}
          onClick={() => onDismiss(item.id)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {dismissing ? 'Dismissing…' : 'Dismiss'}
        </Button>
      </div>
    </li>
  );
}

function NextStep({ item }: { item: OwnerAttentionItem }) {
  const { command, nextStep } = item;
  if (!command || !nextStep?.endsWith(command)) {
    return <p className="m-0 text-meta text-text-secondary">{nextStep}</p>;
  }
  return (
    <div className="grid gap-2">
      <p className="m-0 text-meta text-text-secondary">
        {nextStep.slice(0, -command.length).trim()}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <code className="min-w-0 rounded-sm border border-border bg-surface-muted px-2 py-1 font-mono text-meta wrap-anywhere text-text">
          {command}
        </code>
        <CopyButton
          className="pointer-coarse:min-h-11"
          label="Copy command"
          size="sm"
          value={command}
          variant="outline"
        />
      </div>
    </div>
  );
}
