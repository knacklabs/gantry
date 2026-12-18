// forge-ui-ignore all-caps: the approved design uses uppercase DM Mono panel titles.
import type { ReactNode } from 'react';

import { Card, CardHeader } from '../primitives/card';

type PanelProps = {
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  description?: ReactNode;
  title?: ReactNode;
};

export function Panel({
  action,
  children,
  className = '',
  description,
  title,
}: PanelProps) {
  return (
    <Card
      className={`gap-0 rounded-panel border border-border bg-surface py-0 text-text ring-0 shadow-panel ${className}`}
    >
      {title || action ? (
        <CardHeader className="flex min-h-[58px] flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-t-panel border-b border-border px-4 py-2.5 md:px-6">
          <div className="min-w-0">
            {title ? (
              <h2 className="m-0 font-mono text-micro tracking-[0.14em] wrap-break-word text-text-secondary uppercase">
                {title}
              </h2>
            ) : null}
            {description ? (
              <p className="mt-0.5 mb-0 text-meta text-text-secondary">
                {description}
              </p>
            ) : null}
          </div>
          {action}
        </CardHeader>
      ) : null}
      {children}
    </Card>
  );
}
