import { useLayoutEffect, useRef, type ReactNode } from 'react';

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

  useLayoutEffect(() => {
    const body = region.current!;
    const controls = footer.current!;
    const main = body.closest('main');
    function measure() {
      // Use the document position so scrolling the page cannot grow the table.
      const top = body.getBoundingClientRect().top + window.scrollY;
      const bottom = main
        ? parseFloat(getComputedStyle(main).paddingBottom)
        : 0;
      body.style.height =
        'calc(100dvh - ' + (top + controls.offsetHeight + bottom + 1) + 'px)';
    }
    measure();
    // Write after resize delivery, since the new height also resizes the panel.
    let frame = 0;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    resize.observe(controls);
    // Wrapping filters and inline notices can move the table without a window resize.
    for (
      let parent = body.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      resize.observe(parent);
      if (parent === main || parent.getAttribute('role') === 'dialog') break;
    }
    window.addEventListener('resize', measure);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', measure);
    };
  }, []);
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
