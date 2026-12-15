import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Brain, Lock } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { StatusList } from '../../../ui/compositions/status-list';
import { Badge } from '../../../ui/primitives/badge';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { memoriesQuery } from '../chat-queries';
import { memoryKinds } from '../chat-search';

const kinds = ['all', ...memoryKinds] as const;

export function MemoryRoute() {
  return (
    <PageContainer>
      <PageHeader
        eyebrow="Workspace"
        title="What I remember"
        description="Only memories shared across this workspace appear here, excluding private memories about one person."
      />
      <SharedMemories />
    </PageContainer>
  );
}

function SharedMemories() {
  const { kind } = useSearch({ from: '/memory' });
  const navigate = useNavigate({ from: '/memory' });
  const query = useQuery(memoriesQuery);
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
    <Panel
      title="Recent memories shared across the workspace"
      action={
        <div className="w-full sm:w-56">
          <SelectField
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
        </div>
      }
    >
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
