import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { MessagesSquare, RefreshCw } from 'lucide-react';
import { type FormEvent, useMemo } from 'react';

import { PageState } from '../../../ui/compositions/page-state';
import { DataTable } from '../../../ui/compositions/data-table';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import { TextField } from '../../../ui/compositions/text-field';
import { Button } from '../../../ui/primitives/button';
import type { ChannelConversation } from '../../channel-accounts/channel-account-queries';
import { conversationsQuery } from '../operations-queries';

export function ConversationsRoute() {
  const search = useSearch({ from: '/conversations' });
  const navigate = useNavigate({ from: '/conversations' });
  const conversations = useQuery(conversationsQuery);
  const { data = [] } = conversations;
  const query = search.q.toLowerCase();
  const visible = data.filter(
    (conversation) =>
      (search.status === 'all' || conversation.status === search.status) &&
      (!query || conversation.title?.toLowerCase().includes(query)),
  );

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void navigate({
      search: { ...search, q: String(form.get('q') ?? ''), page: 1 },
    });
  }

  const columns = useMemo<ColumnDef<ChannelConversation>[]>(
    () => [
      {
        id: 'title',
        accessorFn: (item) => item.title || 'Untitled conversation',
        header: 'Conversation',
        cell: ({ row, getValue }) => (
          <Link
            className="grid min-h-9 content-center text-text no-underline hover:underline"
            params={{ conversationId: row.original.id }}
            to="/conversations/$conversationId"
          >
            <span className="font-medium wrap-anywhere">
              {String(getValue())}
            </span>
          </Link>
        ),
      },
      {
        accessorKey: 'status',
        header: 'Status',
        cell: ({ getValue }) => <StatusBadge status={String(getValue())} />,
      },
      {
        id: 'updated',
        accessorFn: (item) => Date.parse(item.updatedAt),
        header: 'Updated',
        cell: ({ row }) => (
          <time dateTime={row.original.updatedAt}>
            {new Date(row.original.updatedAt).toLocaleString()}
          </time>
        ),
      },
    ],
    [],
  );

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Operations"
        title="Conversations"
        description="Discovered channels, groups, and direct conversations available to Gantry."
        action={
          <Button
            variant="secondary"
            disabled={conversations.isFetching}
            onClick={() => void conversations.refetch()}
          >
            <RefreshCw size={16} aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      <form
        className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_190px_auto]"
        onSubmit={submitSearch}
      >
        <TextField
          defaultValue={search.q}
          id="conversation-search"
          label="Search conversations"
          name="q"
          placeholder="Conversation title"
        />
        <SelectField
          label="Status"
          value={search.status}
          options={[
            { label: 'All statuses', value: 'all' },
            { label: 'Active', value: 'active' },
            { label: 'Archived', value: 'archived' },
            { label: 'Disabled', value: 'disabled' },
          ]}
          onValueChange={(status) =>
            void navigate({ search: { ...search, status, page: 1 } })
          }
        />
        <Button variant="secondary" type="submit">
          Search
        </Button>
      </form>

      {conversations.isPaused || conversations.isError ? (
        <PageState
          kind={conversations.isPaused ? 'offline' : 'error'}
          icon={<MessagesSquare aria-hidden="true" />}
          title={
            conversations.isPaused
              ? 'You’re offline'
              : 'Conversations could not be loaded'
          }
          description="Check your connection and select Refresh."
        />
      ) : null}
      {visible.length > 0 ||
      (!conversations.isError && !conversations.isPaused) ? (
        <Panel
          className="min-w-0"
          title="Conversation directory"
          description={
            conversations.data &&
            `${visible.length} of ${data.length} conversations shown`
          }
        >
          <DataTable
            label="Conversations"
            loadingLabel={
              conversations.isPending ? 'Loading conversations' : undefined
            }
            isBusy={conversations.isFetching}
            columns={columns}
            data={visible}
            emptyMessage={
              data.length
                ? 'No conversations match these filters. Try a different title or status.'
                : 'No conversations yet. Connect a channel to see conversations here.'
            }
            page={search.page}
            filters={[search.q, search.status]}
            sort={search.sort}
            descending={search.desc}
            onPageChange={(page) =>
              void navigate({ search: { ...search, page } })
            }
            onSortChange={(sort, desc) =>
              void navigate({
                search: {
                  ...search,
                  sort: sort as typeof search.sort,
                  desc,
                  page: 1,
                },
              })
            }
          />
        </Panel>
      ) : null}
    </PageContainer>
  );
}
