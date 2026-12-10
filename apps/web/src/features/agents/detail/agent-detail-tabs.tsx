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
      className="min-w-0 gap-0 rounded-[11px] border border-border bg-surface shadow-panel"
      value={value}
      onValueChange={(next) => onValueChange(next as AgentDetailTab)}
    >
      <div className="min-w-0 overflow-x-auto rounded-t-[11px] border-b border-border bg-surface-muted">
        <TabsList
          aria-label="AI employee detail"
          className="min-w-full justify-start gap-1 px-2 group-data-horizontal/tabs:h-auto"
          variant="line"
        >
          {Object.entries(tabs).map(([tab, label]) => (
            <TabsTrigger
              className="h-9 flex-none rounded-sm px-3 text-meta text-text-secondary motion-reduce:transition-none hover:text-text active:translate-y-px data-active:text-text data-active:after:inset-x-2 data-active:after:-bottom-0.5 motion-reduce:after:transition-none"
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
