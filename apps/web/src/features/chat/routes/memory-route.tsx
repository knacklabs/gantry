import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Brain, Lock } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import {
  PageHeader,
  PageHeaderActions,
} from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { StatusList } from '../../../ui/compositions/status-list';
import { Badge } from '../../../ui/primitives/badge';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { memoriesQuery, type MemoriesResponse } from '../chat-queries';
import { memoryKinds } from '../chat-search';

const kinds = ['all', ...memoryKinds] as const;

export function MemoryRoute() {
  const { kind } = useSearch({ from: '/memory' });
  const navigate = useNavigate({ from: '/memory' });
  const query = useQuery(memoriesQuery);
  // The kinds are fixed, but the list only exists once memory is on.
  const ready =
    query.isSuccess && query.fetchStatus !== 'paused' && query.data?.enabled;
  return (
    <PageContainer>
      <PageHeader
        title="What I remember"
        description="Memories shared across this workspace."
        action={
          ready ? (
            <PageHeaderActions>
              <SelectField
                size="compact"
                label="Kind"
                options={kinds.map((value) => ({
                  value,
                  label:
                    value === 'all'
                      ? 'All kinds'
                      : value[0].toUpperCase() + value.slice(1),
                }))}
                value={kind}
                onValueChange={(kind) => void navigate({ search: { kind } })}
              />
            </PageHeaderActions>
          ) : null
        }
      />
      <MemoryList kind={kind} query={query} />
    </PageContainer>
  );
}

function MemoryList({
  kind,
  query,
}: {
  kind: string;
  query: UseQueryResult<MemoriesResponse | null>;
}) {
  if (!query.isSuccess || query.fetchStatus === 'paused') {
    return <AgentDetailReadState label="shared memories" query={query} />;
  }
  if (!query.data) {
    return (
      <PageState
        kind="error"
        icon={<Lock aria-hidden="true" />}
        title="Access restricted"
        description="Ask your administrator for access to shared memories."
      />
    );
  }
  if (!query.data.enabled) {
    return (
      <PageState
        kind="empty"
        icon={<Brain aria-hidden="true" />}
        title="Memory is off"
        description="Turn on memory in the runtime settings to see shared memories."
      />
    );
  }

  const { memories } = query.data;
  const visible = memories.filter(
    (item) => kind === 'all' || item.kind === kind,
  );
  return (
    <Panel title="Recent memories shared across the workspace">
      {visible.length === 0 ? (
        <PageState
          kind="empty"
          icon={<Brain aria-hidden="true" />}
          title={
            memories.length ? 'No matching memories' : 'No shared memories yet'
          }
          description={
            memories.length
              ? 'Select All kinds to see recent shared memories.'
              : 'Check back after an employee saves a shared memory.'
          }
        />
      ) : (
        <StatusList
          items={visible.map((item, index) => ({
            id: String(index),
            label: (
              <span className="wrap-anywhere whitespace-pre-wrap">
                {item.value}
              </span>
            ),
            detail: (
              <div className="flex flex-wrap gap-x-4">
                <span className="wrap-anywhere">{item.agentName}</span>
                <span className="tabular-nums">
                  Confidence {item.confidence}
                </span>
              </div>
            ),
            action: (
              <Badge variant="neutral" className="capitalize">
                {item.kind}
              </Badge>
            ),
          }))}
        />
      )}
    </Panel>
  );
}
