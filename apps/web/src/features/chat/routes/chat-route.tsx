import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { MessageSquarePlus } from 'lucide-react';

import { useConnectionGate } from '../../../ui/compositions/connection-gate';
import { PageContainer } from '../../../ui/compositions/page-container';
import {
  PageHeader,
  PageHeaderActions,
} from '../../../ui/compositions/page-header';
import { Panel } from '../../../ui/compositions/panel';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import { SelectField } from '../../../ui/compositions/select-field';
import {
  ConsoleSearch,
  useSearchDraft,
} from '../../../ui/compositions/console-search';
import { Badge } from '../../../ui/primitives/badge';
import { Button } from '../../../ui/primitives/button';
import { sessionPreviewQuery } from '../chat-queries';

const statuses = ['all', 'active', 'waiting', 'completed'] as const;
const agents = [
  'all',
  'Support triage',
  'Research assistant',
  'Operations analyst',
] as const;

export function ChatRoute() {
  const search = useSearch({ from: '/chat' });
  const navigate = useNavigate({ from: '/chat' });
  const { data } = useQuery(sessionPreviewQuery);
  const { requestConnection } = useConnectionGate();
  const query = search.q.toLowerCase();
  const visible = data.filter(
    (session) =>
      (search.status === 'all' || session.status === search.status) &&
      (search.agent === 'all' || session.agent === search.agent) &&
      (!query ||
        `${session.title} ${session.agent} ${session.preview}`
          .toLowerCase()
          .includes(query)),
  );

  const draft = useSearchDraft(search.q);

  return (
    <PageContainer>
      <PageHeader
        title="Chat"
        description="Your recent chat sessions."
        action={
          <PageHeaderActions>
            <FilterSelect
              label="Status"
              options={statuses}
              value={search.status}
              onChange={(status) =>
                void navigate({ search: { ...search, status } })
              }
            />
            <FilterSelect
              label="AI employee"
              options={agents}
              value={search.agent}
              onChange={(agent) =>
                void navigate({ search: { ...search, agent } })
              }
            />
            <Button onClick={() => requestConnection('Create chat session')}>
              <MessageSquarePlus size={16} aria-hidden="true" />
              New chat
            </Button>
          </PageHeaderActions>
        }
      />

      <ConsoleSearch
        id="chat-search"
        label="Search sessions"
        placeholder="Title, AI employee, or content"
        {...draft}
        onSubmit={(q) => void navigate({ search: { ...search, q } })}
      />
      <Panel
        title="Sessions"
        description={`${visible.length} matching sessions`}
      >
        <div className="divide-y divide-border">
          {visible.map((session) => (
            <Link
              className="grid gap-3 px-5 py-4 text-text no-underline hover:bg-surface-muted sm:grid-cols-[minmax(0,1fr)_auto]"
              key={session.id}
              params={{ sessionId: session.id }}
              search={{ inspector: 'thread' }}
              to="/chat/$sessionId"
            >
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-2">
                  <strong className="text-sm">{session.title}</strong>
                  <StatusBadge status={session.status} />
                  {session.unread ? (
                    <Badge variant="attention">{session.unread} new</Badge>
                  ) : null}
                </span>
                <span className="mt-1 block text-xs text-text-secondary">
                  {session.agent} · {session.conversation}
                </span>
                <span className="mt-2 block truncate text-[13px] text-text-secondary">
                  {session.preview}
                </span>
              </span>
              <span className="text-xs text-text-muted">
                {session.activity}
              </span>
            </Link>
          ))}
          {visible.length === 0 ? (
            <p className="m-0 px-5 py-12 text-center text-sm text-text-secondary">
              No sessions match these filters.
            </p>
          ) : null}
        </div>
      </Panel>
    </PageContainer>
  );
}

function FilterSelect<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <SelectField
      size="compact"
      label={label}
      onValueChange={onChange}
      options={options.map((value) => ({
        label: value === 'all' ? `All ${label.toLowerCase()}s` : value,
        value,
      }))}
      value={value}
    />
  );
}
