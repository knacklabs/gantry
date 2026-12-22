import { Link } from '@tanstack/react-router';

import { Switch } from '../../../ui/primitives/switch';
import type { AgentToolServer } from '../agents-queries';

/** One header per attached tool server, with one switch for this employee. */
export function AgentToolServersGroup({
  agentName,
  onToggle,
  selected,
  servers,
}: {
  agentName: string;
  onToggle: (id: string) => void;
  selected: readonly string[];
  servers: readonly AgentToolServer[];
}) {
  return (
    <section aria-labelledby="agent-tool-servers" className="grid gap-2">
      <h3 className="m-0 text-xs font-medium text-text" id="agent-tool-servers">
        Tool servers
      </h3>
      <ul className="m-0 grid list-none overflow-hidden rounded-lg border border-border p-0">
        {servers.map((server) => {
          const entry = server.capability
            ? `${server.capability.id}:${server.capability.version}`
            : undefined;
          return (
            <li
              className="grid min-h-12 gap-1 border-b border-border px-3 py-2.5 last:border-b-0"
              key={server.serverId}
            >
              <div className="flex items-center justify-between gap-3">
                <h4 className="m-0 min-w-0 text-sm font-medium wrap-anywhere">
                  {server.name}
                </h4>
                {entry ? (
                  <Switch
                    aria-label={`Allow ${server.name} for ${agentName}`}
                    checked={selected.includes(entry)}
                    onCheckedChange={() => onToggle(entry)}
                  />
                ) : null}
              </div>
              {entry ? (
                <p className="m-0 font-mono text-xs wrap-anywhere text-text-secondary">
                  {server.tools.join(', ')}
                </p>
              ) : (
                <p className="m-0 text-xs text-text-secondary">
                  No tools allowed yet.{' '}
                  <Link
                    className="rounded-sm text-text underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
                    search={{ server: server.serverId, tab: 'overview' }}
                    to="/mcp-servers"
                  >
                    Choose tools on the server page
                  </Link>
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
