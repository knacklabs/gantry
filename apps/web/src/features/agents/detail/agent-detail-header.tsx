import { BackLink } from '../../../ui/compositions/back-link';
import { ConsoleTitle } from '../../../ui/compositions/page-header';
import type { AgentDirectoryItem } from '../agents-queries';

const statusPresentation = {
  active: { label: 'on shift', dot: 'bg-status-success' },
  disabled: { label: 'paused', dot: 'bg-status-idle' },
  offboarded: { label: 'offboarded', dot: 'bg-danger' },
} satisfies Record<
  AgentDirectoryItem['status'],
  { label: string; dot: string }
>;

export function AgentDetailHeader({ agent }: { agent: AgentDirectoryItem }) {
  const { label, dot } = statusPresentation[agent.status];
  return (
    <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <BackLink to="/agents">Roster</BackLink>
      <span className="inline-flex items-center gap-2 font-mono text-meta tracking-wide text-text-secondary">
        <span className={`size-2 rounded-full ${dot}`} aria-hidden="true" />
        {label}
      </span>
      <ConsoleTitle>{agent.name}</ConsoleTitle>
    </header>
  );
}
