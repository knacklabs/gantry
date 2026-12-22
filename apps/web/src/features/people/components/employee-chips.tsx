import { Link } from '@tanstack/react-router';

import type { PersonWork } from '../people-queries';

/** One link per distinct AI employee, or "None yet". */
export function EmployeeChips({ work }: { work: PersonWork[] }) {
  const employees = new Map(work.map((item) => [item.agentId, item.agentName]));
  if (employees.size === 0)
    return <span className="text-text-secondary">None yet</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {Array.from(employees, ([agentId, agentName]) => (
        <Link
          key={agentId}
          to="/agents/$agentId"
          params={{ agentId }}
          search={{ tab: 'overview' }}
          className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-surface px-2 text-xs whitespace-nowrap text-text no-underline hover:bg-surface-muted active:bg-surface-strong focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:outline-none max-md:h-11"
        >
          <span
            aria-hidden="true"
            className="size-1.5 rounded-full bg-status-success"
          />
          {agentName}
        </Link>
      ))}
    </div>
  );
}
