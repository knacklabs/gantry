import * as React from 'react';
import { ChevronRight } from 'lucide-react';

import { cn } from '@/lib/utils';

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from './collapsible';

/** A closed-by-default section for an agent's working: small muted row, chevron, left rule when open. */
function Trace({
  className,
  ...props
}: React.ComponentProps<typeof Collapsible>) {
  return (
    <Collapsible
      data-slot="trace"
      className={cn('group/trace', className)}
      {...props}
    />
  );
}

function TraceTrigger({
  className,
  children,
  icon,
  meta,
  ...props
}: React.ComponentProps<typeof CollapsibleTrigger> & {
  icon?: React.ReactNode;
  meta?: React.ReactNode;
}) {
  return (
    <CollapsibleTrigger
      data-slot="trace-trigger"
      className={cn(
        'flex w-fit max-w-full cursor-pointer items-center gap-2 rounded-md py-1 text-meta text-text-secondary hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring [&_svg]:size-3.5 [&_svg]:shrink-0',
        className,
      )}
      {...props}
    >
      {icon}
      <span>{children}</span>
      {meta ? <span>{meta}</span> : null}
      <ChevronRight
        aria-hidden="true"
        className="group-data-[state=open]/trace:rotate-90"
      />
    </CollapsibleTrigger>
  );
}

function TraceContent({
  className,
  ...props
}: React.ComponentProps<typeof CollapsibleContent>) {
  return (
    <CollapsibleContent
      data-slot="trace-content"
      className={cn(
        'mt-1 ml-1.5 border-l border-border-strong pl-4 text-meta text-text-secondary',
        className,
      )}
      {...props}
    />
  );
}

export { Trace, TraceTrigger, TraceContent };
