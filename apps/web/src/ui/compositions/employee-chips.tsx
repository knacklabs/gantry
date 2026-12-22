import { Link } from '@tanstack/react-router';

const chip =
  'inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-surface px-2 text-xs whitespace-nowrap text-text no-underline';

/**
 * One chip per distinct AI employee, or the empty label. `link` chips open
 * the employee; `plain` chips only name them.
 */
export function EmployeeChips({
  employees,
  variant = 'link',
  emptyLabel = 'None yet',
}: {
  employees: { id: string; name: string }[];
  variant?: 'link' | 'plain';
  emptyLabel?: string;
}) {
  const distinct = new Map(employees.map(({ id, name }) => [id, name]));
  if (distinct.size === 0)
    return <span className="text-text-secondary">{emptyLabel}</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {Array.from(distinct, ([id, name]) => {
        const content = (
          <>
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-status-success"
            />
            {name}
          </>
        );
        return variant === 'plain' ? (
          <span key={id} className={chip}>
            {content}
          </span>
        ) : (
          <Link
            key={id}
            to="/agents/$agentId"
            params={{ agentId: id }}
            search={{ tab: 'overview' }}
            className={`${chip} hover:bg-surface-muted active:bg-surface-strong focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:outline-none max-md:h-11`}
          >
            {content}
          </Link>
        );
      })}
    </div>
  );
}
