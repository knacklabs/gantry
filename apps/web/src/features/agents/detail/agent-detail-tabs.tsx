import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../../../ui/primitives/tabs';
import type { AgentDetailTab } from '../agents-search';

const tabs = {
  overview: 'Overview',
  conversations: 'Conversations',
  jobs: 'Jobs',
  access: 'Access',
  audit: 'Audit',
  approvals: 'Approvals',
  usage: 'Usage',
  settings: 'Settings',
} satisfies Record<AgentDetailTab, string>;

/**
 * Swapping the panel makes the page shorter for a moment, and the browser then
 * clamps the window scroll, often to the top. The wrapper keeps the height the
 * page had before the swap. It lets go once the reader scrolls to a place the
 * new panel can show without the extra height.
 */
function useKeepScrollOnSwitch(value: AgentDetailTab) {
  const holderRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const lastHeight = useRef(0);
  const lastScroll = useRef(0);
  const shown = useRef(value);

  useEffect(() => {
    const holder = holderRef.current;
    const tabs = tabsRef.current;
    if (!holder || !tabs) return;
    const observer = new ResizeObserver(() => {
      lastHeight.current = holder.offsetHeight;
    });
    observer.observe(holder);
    const onScroll = () => {
      lastScroll.current = window.scrollY;
      if (!holder.style.minHeight) return;
      const extra = holder.offsetHeight - tabs.offsetHeight;
      const furthest =
        document.documentElement.scrollHeight - extra - window.innerHeight;
      if (window.scrollY <= Math.max(furthest, 0)) holder.style.minHeight = '';
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  useLayoutEffect(() => {
    if (shown.current === value) return;
    shown.current = value;
    const holder = holderRef.current;
    if (!holder) return;
    // At the top the scroll cannot be clamped, so no space is held.
    if (lastScroll.current === 0) return;
    holder.style.minHeight = `${lastHeight.current}px`;
    // A layout read during the swap may already have clamped the scroll.
    if (window.scrollY !== lastScroll.current)
      window.scrollTo({ top: lastScroll.current, behavior: 'instant' });
  }, [value]);

  return { holderRef, tabsRef };
}

export function AgentDetailTabs({
  children,
  value,
  onValueChange,
}: {
  children: ReactNode;
  value: AgentDetailTab;
  onValueChange: (tab: AgentDetailTab) => void;
}) {
  const { holderRef, tabsRef } = useKeepScrollOnSwitch(value);
  return (
    <div className="min-w-0" ref={holderRef}>
      <Tabs
        className="min-w-0 flex-col gap-0 rounded-[11px] border border-border bg-surface shadow-panel"
        ref={tabsRef}
        value={value}
        onValueChange={(next) => onValueChange(next as AgentDetailTab)}
      >
        <div className="mx-4 w-fit max-w-[calc(100%_-_2rem)] overflow-x-auto border-b border-border pt-1">
          <TabsList
            aria-label="AI employee detail"
            className="justify-start gap-1 px-0"
            variant="line"
          >
            {Object.entries(tabs).map(([tab, label]) => (
              <TabsTrigger
                className="h-9 flex-none rounded-sm px-3 text-ui text-text-secondary transition-colors after:inset-x-2 after:-bottom-0.5 after:h-0.5 after:bg-text hover:text-text active:translate-y-px aria-selected:text-text aria-selected:after:opacity-100 motion-reduce:transition-none motion-reduce:after:transition-none dark:text-text-secondary dark:aria-selected:text-text"
                key={tab}
                value={tab}
              >
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {Object.keys(tabs).map((tab) => (
          <TabsContent
            className="min-w-0 rounded-b-[11px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring"
            key={tab}
            value={tab}
          >
            {tab === value ? children : null}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
