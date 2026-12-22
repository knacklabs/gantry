import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  ChevronRight,
  KeyRound,
  SendHorizontal,
  ShieldOff,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { Badge } from '../../../ui/primitives/badge';
import { Button, buttonVariants } from '../../../ui/primitives/button';
import { CopyButton } from '../../../ui/primitives/copy-button';
import { formatLastActive } from '../../people/people-format';
import type { OwnerAttentionItem } from '../attention-queries';
import { formatDateTime } from './question-answer-form';

const kindIcons = {
  access_refused: ShieldOff,
  approval_not_delivered: SendHorizontal,
  credential_missing: KeyRound,
  internal_error: TriangleAlert,
} satisfies Record<OwnerAttentionItem['kind'], LucideIcon>;

const pills = {
  question: { label: 'Question', variant: 'attention' },
  stuck: { label: 'Stuck', variant: 'neutral' },
} as const;

/** One row of the Waiting on you list. Questions and stuck items share it. */
export function WaitingRow({
  actions,
  icon: Icon,
  kind,
  meta,
  title,
  titleId,
}: {
  actions: ReactNode;
  icon: LucideIcon;
  kind: keyof typeof pills;
  meta: ReactNode;
  title: string;
  titleId: string;
}) {
  const pill = pills[kind];
  return (
    <li className="grid gap-3 px-4 py-4 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-start md:px-6">
      <Icon
        className="hidden size-[17px] text-text-secondary sm:mt-0.5 sm:block"
        aria-hidden="true"
      />
      <div className="grid min-w-0 gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge variant={pill.variant}>{pill.label}</Badge>
          <p id={titleId} className="m-0 min-w-0 text-ui font-medium text-text">
            {title}
          </p>
        </div>
        <p className="m-0 text-meta text-text-secondary">{meta}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        {actions}
      </div>
    </li>
  );
}

/** The arrow that opens a row's details in the drawer. */
export function DetailsButton({
  describedBy,
  onOpen,
}: {
  describedBy: string;
  onOpen: () => void;
}) {
  return (
    <Button
      aria-describedby={describedBy}
      aria-label="Open details"
      className="pointer-coarse:size-11"
      onClick={onOpen}
      size="icon-sm"
      title="Open details"
      type="button"
      variant="outline"
    >
      <ChevronRight aria-hidden="true" />
    </Button>
  );
}

/** One thing an AI employee is stuck on, with its fix link and Dismiss. */
export function AttentionItem({
  dismissing,
  item,
  onDismiss,
  onOpen,
}: {
  dismissing: boolean;
  item: OwnerAttentionItem;
  onDismiss: (id: string) => void;
  onOpen: () => void;
}) {
  const lastSeen = formatLastActive(item.lastSeenAt);
  const summaryId = `attention-${item.id}`;
  const facts = [
    item.employee?.name,
    item.count > 1 ? `Seen ${item.count} times` : null,
  ].filter(Boolean);

  return (
    <WaitingRow
      actions={
        <>
          <StuckActions
            dismissing={dismissing}
            item={item}
            onDismiss={onDismiss}
            summaryId={summaryId}
          />
          <DetailsButton describedBy={summaryId} onOpen={onOpen} />
        </>
      }
      icon={kindIcons[item.kind]}
      kind="stuck"
      meta={
        <>
          {facts.length ? `${facts.join(' · ')} · ` : ''}
          {lastSeen ? (
            <time dateTime={item.lastSeenAt} title={lastSeen.date}>
              Last seen {lastSeen.relative.toLowerCase()}
            </time>
          ) : (
            'Last seen date unavailable'
          )}
        </>
      }
      title={item.summary}
      titleId={summaryId}
    />
  );
}

/** The fix link and Dismiss on a stuck row. */
function StuckActions({
  dismissing,
  item,
  onDismiss,
  summaryId,
}: {
  dismissing: boolean;
  item: OwnerAttentionItem;
  onDismiss: (id: string) => void;
  summaryId: string;
}) {
  return (
    <>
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
    </>
  );
}

/** Everything known about a stuck item, for the drawer. Its title holds the summary. */
export function StuckDetails({ item }: { item: OwnerAttentionItem }) {
  const facts = [
    ['Employee', item.employee?.name ?? 'No employee recorded'],
    ['Times seen', String(item.count)],
    ['First seen', formatDateTime(item.firstSeenAt)],
    ['Last seen', formatDateTime(item.lastSeenAt)],
  ] as const;

  return (
    <div className="grid content-start gap-5">
      {item.nextStep ? (
        <section
          className="grid gap-2 rounded-md border border-border bg-surface-muted p-4"
          aria-label="Next step"
        >
          <h3 className="m-0 text-meta text-text-secondary">Next step</h3>
          <NextStep item={item} />
        </section>
      ) : null}
      <dl className="m-0 divide-y divide-border border-y border-border text-ui tabular-nums">
        {facts.map(([label, value]) => (
          <div
            className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-2.5"
            key={label}
          >
            <dt className="text-text-secondary">{label}</dt>
            <dd className="m-0 text-right text-text">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** The drawer's bottom bar: Dismiss on the left, the fix on the right. */
export function StuckDrawerActions({
  dismissing,
  item,
  onDismiss,
}: {
  dismissing: boolean;
  item: OwnerAttentionItem;
  onDismiss: (id: string) => void;
}) {
  return (
    <>
      <Button
        className="pointer-coarse:min-h-11"
        disabled={dismissing}
        onClick={() => onDismiss(item.id)}
        type="button"
        variant="ghost"
      >
        {dismissing ? 'Dismissing…' : 'Dismiss'}
      </Button>
      {item.fix ? (
        <Link
          className={buttonVariants({ className: 'pointer-coarse:min-h-11' })}
          search={item.fix.search as never}
          to={item.fix.to as never}
        >
          {item.fix.label}
          <ArrowRight aria-hidden="true" />
        </Link>
      ) : null}
    </>
  );
}

function NextStep({ item }: { item: OwnerAttentionItem }) {
  const { command, nextStep } = item;
  if (!command || !nextStep?.endsWith(command)) {
    return <p className="m-0 text-ui text-text">{nextStep}</p>;
  }
  return (
    <div className="grid gap-2">
      <p className="m-0 text-ui text-text">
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
