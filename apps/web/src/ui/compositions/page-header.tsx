// forge-ui-ignore all-caps: the approved design uses uppercase DM Mono eyebrows.
// forge-ui-ignore bold-text: the approved design uses Schibsted Grotesk bold for page titles.
import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '../primitives/breadcrumb';
import { Spinner } from '../primitives/spinner';

export const ConsoleSlots = createContext<{
  parent: ReactNode;
  title: HTMLElement | null;
  search: HTMLElement | null;
}>({ parent: null, title: null, search: null });

export function ConsoleSearchSlot({ children }: { children: ReactNode }) {
  const { search } = useContext(ConsoleSlots);
  return search && createPortal(children, search);
}

export function ConsoleTitle({
  children,
  id = 'page-title',
}: {
  children: ReactNode;
  id?: string;
}) {
  const { title, parent } = useContext(ConsoleSlots);
  if (!title) return null;
  const heading = (
    <h1
      id={id}
      className="m-0 min-w-0 wrap-anywhere font-display text-section font-bold tracking-[-0.04em] text-text"
    >
      {parent ? (
        <BreadcrumbPage className="font-bold text-text">
          {children}
        </BreadcrumbPage>
      ) : (
        children
      )}
    </h1>
  );
  return createPortal(
    parent ? (
      <Breadcrumb>
        <BreadcrumbList className="m-0 list-none p-0 text-ui text-text-secondary">
          <BreadcrumbItem>
            {typeof parent === 'string' ? (
              parent
            ) : (
              <BreadcrumbLink
                asChild
                className="inline-flex min-h-6 items-center rounded-sm hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring max-md:min-h-[44px]"
              >
                {parent}
              </BreadcrumbLink>
            )}
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="min-w-0">{heading}</BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    ) : (
      heading
    ),
    title,
  );
}

export function PendingTitle({ children }: { children: string }) {
  return (
    <ConsoleTitle>
      <Spinner className="mr-2 inline-block align-middle" />
      {children}
    </ConsoleTitle>
  );
}

export function PageHeader({
  action,
  description,
  eyebrow,
  id = 'page-title',
  title,
}: {
  action?: ReactNode;
  description?: ReactNode;
  eyebrow?: string;
  id?: string;
  title: ReactNode;
}) {
  return (
    <header className="flex min-w-0 flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow ? (
          <span className="font-mono text-micro tracking-[0.18em] text-text-secondary uppercase">
            {eyebrow}
          </span>
        ) : null}
        <ConsoleTitle id={id}>{title}</ConsoleTitle>
        {description ? (
          <p className="mt-1.5 mb-0 max-w-3xl text-ui text-text-secondary">
            {description}
          </p>
        ) : null}
      </div>
      {action}
    </header>
  );
}
