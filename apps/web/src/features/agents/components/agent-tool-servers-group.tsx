import { Link } from '@tanstack/react-router';

import { Checkbox } from '../../../ui/primitives/checkbox';
import type { AgentToolServer } from '../agents-queries';

/** One row per attached tool server, granted or removed for this employee. */
export function AgentToolServersGroup({
  onToggle,
  selected,
  servers,
}: {
  onToggle: (id: string) => void;
  selected: readonly string[];
  servers: readonly AgentToolServer[];
}) {
  return (
    <section aria-labelledby="agent-tool-servers" className="grid gap-2">
      <h3
        className="m-0 text-xs font-semibold text-text"
        id="agent-tool-servers"
      >
        Tool servers
      </h3>
      <ul className="m-0 grid list-none overflow-hidden rounded-lg border border-border p-0">
        {servers.map((server) => {
          const entry = server.capability
            ? `${server.capability.id}:${server.capability.version}`
            : undefined;
          const tools = (
            <span className="font-mono text-xs wrap-anywhere text-text-secondary">
              {server.tools.join(', ')}
            </span>
          );
          return (
            <li
              className="border-b border-border last:border-b-0"
              key={server.serverId}
            >
              {entry ? (
                <label className="grid min-h-12 cursor-pointer grid-cols-[16px_minmax(0,1fr)] items-start gap-3 px-3 py-2.5 hover:bg-surface-muted">
                  <Checkbox
                    checked={selected.includes(entry)}
                    className="mt-0.5"
                    onCheckedChange={() => onToggle(entry)}
                  />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="text-sm font-medium wrap-anywhere">
                      {server.name}
                    </span>
                    {tools}
                  </span>
                </label>
              ) : (
                <div className="grid min-h-12 gap-0.5 px-3 py-2.5 pl-[44px]">
                  <span className="text-sm font-medium wrap-anywhere">
                    {server.name}
                  </span>
                  <span className="text-xs text-text-secondary">
                    No tools allowed yet.{' '}
                    <Link
                      className="rounded-sm text-text underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
                      search={{ server: server.serverId, tab: 'overview' }}
                      to="/mcp-servers"
                    >
                      Choose tools on the server page
                    </Link>
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
