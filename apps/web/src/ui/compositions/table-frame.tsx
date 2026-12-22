import { useLayoutEffect, useRef, type ReactNode } from 'react';

import { useFillHeight } from './use-fill-height';

export function TableFrame({
  label,
  children,
  pager,
  page,
  scrollResetKey,
  busy,
}: {
  label: string;
  children: ReactNode;
  pager: ReactNode;
  page: number;
  scrollResetKey?: string;
  busy?: boolean;
}) {
  const region = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);

  useFillHeight(region, footer);
  useLayoutEffect(() => {
    region.current!.scrollTop = 0;
  }, [page, scrollResetKey]);

  return (
    <div className="min-w-0">
      <div
        ref={region}
        role="region"
        aria-label={label}
        aria-busy={busy || undefined}
        tabIndex={0}
        className="min-h-[calc(var(--table-header-height)+10*var(--table-row-height))] overflow-auto scroll-pt-[var(--table-header-height)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring [&_[data-slot=table-container]]:overflow-visible [&_thead]:sticky [&_thead]:top-0 [&_thead]:z-10 [&_thead]:bg-surface-muted"
      >
        {children}
      </div>
      <div ref={footer}>{pager}</div>
    </div>
  );
}
