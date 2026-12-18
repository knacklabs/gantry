import { useQuery } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { useEffect, useState } from 'react';

import { browserFetch } from '../../../lib/auth/browser-auth';
import { PageState } from '../../../ui/compositions/page-state';
import { TableFrame } from '../../../ui/compositions/table-frame';
import {
  TablePager,
  tablePageSizes,
} from '../../../ui/compositions/table-pager';
import { Checkbox } from '../../../ui/primitives/checkbox';
import { Input } from '../../../ui/primitives/input';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';

type EligibleAgentsPage = {
  agents: Array<{
    id: string;
    name: string;
    status: 'active' | 'disabled' | 'offboarded';
    attachment: 'attached' | 'eligible';
  }>;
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
  const [pageSize, setPageSize] = useState<number>(tablePageSizes[0]);
  const query = useQuery({
    queryKey: [
      ...mcpEligibleAgentsKey(serverId),
      page,
      pageSize,
      search.trim(),
    ],
    queryFn: async ({ signal }): Promise<EligibleAgentsPage> => {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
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
    staleTime: 0,
  });

  const data = query.data;
  useEffect(() => {
    if (data && query.isSuccess && !query.isFetching) {
      const last = Math.max(1, Math.ceil(data.total / pageSize));
      if (page > last) setPage(last);
    }
  }, [data, page, pageSize, query.isFetching, query.isSuccess]);
  const atLimit = selected.size >= mcpAttachmentLimit;

  return (
    <div className="flex flex-auto flex-col gap-3">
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
      {/* The dialog body reserves its own header and actions. Let the region
          fill the remaining space and keep the frame's ten-row minimum. */}
      <div className="flex flex-auto flex-col rounded-lg border border-border [&>div]:flex [&>div]:flex-auto [&>div]:flex-col [&_[role=region]]:flex-[1_0_0px]">
        <TableFrame
          label="AI employees"
          page={page}
          scrollResetKey={JSON.stringify([pageSize, search.trim()])}
          pager={
            <TablePager
              label="AI employees"
              page={page}
              pageSize={pageSize}
              disabled={disabled || !data}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              {...(data ? { total: data.total } : { hasNext: false })}
            />
          }
        >
          {!data || query.isError ? (
            <AgentDetailReadState label="AI employees" query={query} />
          ) : data.agents.length ? (
            <table className="w-full table-fixed text-left text-ui">
              <thead className="text-meta text-text-secondary">
                <tr className="h-[var(--table-header-height)]">
                  <th className="w-11 px-3" scope="col">
                    <span className="sr-only">Select</span>
                  </th>
                  <th
                    className="w-2/5 px-3 py-1 font-medium sm:w-[31%]"
                    scope="col"
                  >
                    AI employee
                  </th>
                  <th className="px-3 py-1 font-medium" scope="col">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.agents.map((agent) => {
                  const attached = agent.attachment === 'attached';
                  const unavailable = agent.status !== 'active';
                  const checked = selected.has(agent.id);
                  return (
                    <tr className="h-[var(--table-row-height)]" key={agent.id}>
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
                      <td className="wrap-anywhere px-3 py-1 font-medium">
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
              </tbody>
            </table>
          ) : page > 1 ? (
            <PageState kind="loading" title="Loading AI employees" />
          ) : (
            <PageState
              kind="empty"
              icon={<Users aria-hidden="true" />}
              title={
                search.trim()
                  ? 'No matching AI employees.'
                  : 'No AI employees yet.'
              }
              description={
                search.trim()
                  ? 'Try a different name.'
                  : 'Create an AI employee before you attach this server.'
              }
            />
          )}
        </TableFrame>
      </div>
      {atLimit ? (
        <p className="m-0 text-meta text-text-secondary" role="status">
          You can attach up to {mcpAttachmentLimit} AI employees at a time.
        </p>
      ) : null}
    </div>
  );
}
