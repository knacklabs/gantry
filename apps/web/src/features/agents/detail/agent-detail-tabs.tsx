import type { ReactNode } from 'react';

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

export function AgentDetailTabs({
  children,
  value,
  onValueChange,
}: {
  children: ReactNode;
  value: AgentDetailTab;
  onValueChange: (tab: AgentDetailTab) => void;
}) {
  return (
    <Tabs
      className="min-w-0 flex-col gap-0 rounded-[11px] border border-border bg-surface shadow-panel"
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
  );
}
