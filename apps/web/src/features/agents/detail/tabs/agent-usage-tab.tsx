import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { agentUsageQuery, type AgentDirectoryItem } from '../../agents-queries';
import { AgentDetailReadState } from '../agent-detail-read-state';
import { InfoCard, Metric } from '../agent-detail-shared';

export function AgentUsageTab({ agent }: { agent: AgentDirectoryItem }) {
  const [range, setRange] = useState<'seven_days' | 'today'>('seven_days');
  const usage = useQuery(agentUsageQuery(agent.id, range));
  const totals = (usage.data?.usage ?? []).reduce(
    (total, row) => ({
      inputTokens: total.inputTokens + row.inputTokens,
      outputTokens: total.outputTokens + row.outputTokens,
      requestCount: total.requestCount + row.requestCount,
    }),
    { inputTokens: 0, outputTokens: 0, requestCount: 0 },
  );
  return (
    <div className="grid gap-4 p-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="m-0 text-base font-medium">Usage</h2>
          <p className="mt-1 mb-0 text-sm text-text-secondary">
            Agent-scoped model usage recorded by Gantry.
          </p>
        </div>
        <label className="grid gap-1 text-xs font-medium text-text">
          Range
          <select
            className="h-8 rounded-md border border-border bg-surface px-2 text-xs font-medium"
            value={range}
            onChange={(event) =>
              setRange(event.target.value as 'seven_days' | 'today')
            }
          >
            <option value="seven_days">Last 7 days</option>
            <option value="today">Today</option>
          </select>
        </label>
      </div>
      {usage.data ? (
        <section className="grid overflow-hidden rounded-lg border border-border bg-surface sm:grid-cols-3">
          <Metric
            detail="Recorded"
            label="Input tokens"
            value={totals.inputTokens.toLocaleString()}
          />
          <Metric
            detail="Recorded"
            label="Output tokens"
            value={totals.outputTokens.toLocaleString()}
          />
          <Metric
            detail="Recorded"
            label="Requests"
            last
            value={String(totals.requestCount)}
          />
        </section>
      ) : null}
      <InfoCard
        title="Daily usage"
        description="Only usage events attributed to this AI employee appear here."
      >
        {!usage.data ? (
          <AgentDetailReadState label="usage" query={usage} />
        ) : usage.data.usage.length ? (
          <ul className="m-0 grid list-none divide-y divide-border p-0">
            {usage.data.usage.map((row) => (
              <li
                className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                key={row.day}
              >
                <span className="text-sm font-medium">
                  {row.day ?? 'Recorded'}
                </span>
                <span className="text-xs text-text-secondary">
                  {row.requestCount} requests ·{' '}
                  {row.inputTokens.toLocaleString()} in ·{' '}
                  {row.outputTokens.toLocaleString()} out
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-sm text-text-secondary">
            No usage has been recorded in this range.
          </p>
        )}
      </InfoCard>
    </div>
  );
}
