import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { browserFetch } from '../../../lib/auth/browser-auth';
import { Button } from '../../../ui/primitives/button';
import { Checkbox } from '../../../ui/primitives/checkbox';
import { Input } from '../../../ui/primitives/input';

type EligibleAgentsPage = {
  agents: Array<{
    id: string;
    name: string;
    status: 'active' | 'disabled' | 'offboarded';
    attachment: 'attached' | 'eligible';
  }>;
  pageSize: number;
  total: number;
};

export const mcpAttachmentLimit = 100;

export function mcpEligibleAgentsKey(serverId: string) {
  return ['mcp-eligible-agents', serverId] as const;
}

export function McpEligibleAgentsPicker({
  disabled = false,
  onToggle,
  selected,
  serverId,
}: {
  disabled?: boolean;
  onToggle: (agentId: string) => void;
  selected: ReadonlySet<string>;
  serverId: string;
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: [...mcpEligibleAgentsKey(serverId), page, search.trim()],
    queryFn: async ({ signal }): Promise<EligibleAgentsPage> => {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '25',
        q: search.trim(),
      });
      const response = await browserFetch(
        `/ui/api/mcp-servers/${encodeURIComponent(serverId)}/eligible-agents?${params}`,
        { signal },
      );
      if (!response.ok) throw new Error('AI employees could not be loaded.');
      return (await response.json()) as EligibleAgentsPage;
    },
    retry: false,
    networkMode: 'always',
    staleTime: 0,
  });

  const totalPages = Math.max(
    1,
    Math.ceil((query.data?.total ?? 0) / (query.data?.pageSize ?? 25)),
  );
  const atLimit = selected.size >= mcpAttachmentLimit;

  return (
    <div className="grid content-start gap-3">
      <label className="grid content-start gap-1.5 text-meta font-medium">
        Search AI employees
        <Input
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
          placeholder="Search AI employees by name…"
          value={search}
        />
      </label>
      <div className="h-[240px] overflow-y-auto rounded-lg border border-border">
        <table className="w-full table-fixed text-left text-ui">
          <thead className="sticky top-0 z-10 bg-surface-muted text-meta text-text-secondary">
            <tr>
              <th className="w-11 p-3" scope="col">
                <span className="sr-only">Select</span>
              </th>
              <th className="w-2/5 p-3 font-medium sm:w-[31%]" scope="col">
                AI employee
              </th>
              <th className="p-3 font-medium" scope="col">
                Status
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {!query.isError &&
              query.data?.agents.map((agent) => {
                const attached = agent.attachment === 'attached';
                const unavailable = agent.status !== 'active';
                const checked = selected.has(agent.id);
                return (
                  <tr className="h-[44px]" key={agent.id}>
                    <td className="p-3">
                      <Checkbox
                        aria-label={`Select ${agent.name}`}
                        checked={checked}
                        className="enabled:border-text-muted"
                        disabled={
                          attached ||
                          unavailable ||
                          disabled ||
                          query.isFetching ||
                          (atLimit && !checked)
                        }
                        onCheckedChange={() => onToggle(agent.id)}
                      />
                    </td>
                    <td className="wrap-anywhere p-3 font-medium">
                      {agent.name}
                    </td>
                    <td className="p-3 text-meta text-text-secondary">
                      {attached
                        ? 'Attached'
                        : unavailable
                          ? `Unavailable · AI employee is ${agent.status}`
                          : 'Eligible'}
                    </td>
                  </tr>
                );
              })}
            {query.isError || !query.data?.agents.length ? (
              <tr>
                <td className="p-4 text-text-secondary" colSpan={3}>
                  {query.isError ? (
                    <div
                      className="grid justify-items-start gap-2"
                      role="alert"
                    >
                      <span>
                        AI employees could not be loaded. Check your connection
                        and try again.
                      </span>
                      <Button
                        disabled={query.isFetching}
                        onClick={() => void query.refetch()}
                        size="sm"
                        variant="secondary"
                      >
                        Reload AI employees
                      </Button>
                    </div>
                  ) : (
                    <span role="status">
                      {query.isPending
                        ? 'Loading AI employees…'
                        : 'No matching AI employees.'}
                    </span>
                  )}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-meta text-text-secondary">
        <span>
          Page {page} of {query.data ? totalPages : '…'}
        </span>
        <Button
          disabled={page <= 1 || query.isFetching}
          onClick={() => setPage((value) => value - 1)}
          size="sm"
          variant="secondary"
        >
          Previous
        </Button>
        <Button
          disabled={page >= totalPages || query.isFetching}
          onClick={() => setPage((value) => value + 1)}
          size="sm"
          variant="secondary"
        >
          Next
        </Button>
      </div>
      {atLimit ? (
        <p className="m-0 text-meta text-text-secondary" role="status">
          You can attach up to {mcpAttachmentLimit} AI employees at a time.
        </p>
      ) : null}
    </div>
  );
}
