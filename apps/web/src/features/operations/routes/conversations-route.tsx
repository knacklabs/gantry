import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { MessagesSquare, RefreshCw } from 'lucide-react';

import { PageState } from '../../../ui/compositions/page-state';
import { DataTable } from '../../../ui/compositions/data-table';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import {
  ConsoleSearch,
  useSearchDraft,
} from '../../../ui/compositions/console-search';
import { Button } from '../../../ui/primitives/button';
import type { ChannelConversation } from '../../channel-accounts/channel-account-queries';
import { conversationsQuery } from '../operations-queries';
import { conversationColumns, conversationName } from './conversation-columns';

/** A search matches the shown title, chat app, workspace or any employee name. */
function matchesQuery(conversation: ChannelConversation, query: string) {
  return [
    conversationName(conversation),
    conversation.chatApp?.label,
    conversation.workspace,
    ...conversation.employees.map(({ name }) => name),
  ].some((value) => value?.toLowerCase().includes(query));
}

export function ConversationsRoute() {
  const search = useSearch({ from: '/conversations' });
  const navigate = useNavigate({ from: '/conversations' });
  // Only this page reloads on a timer. The detail page and Overview share the
  // query, and one failed background fetch there would unmount what is open.
  const conversations = useQuery({
    ...conversationsQuery,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
  const { data = [] } = conversations;
  const query = search.q.toLowerCase();
  const visible = data.filter(
    (conversation) =>
      (search.status === 'all' || conversation.status === search.status) &&
      (!query || matchesQuery(conversation, query)),
  );

  const draft = useSearchDraft(search.q);

  return (
    <PageContainer>
      <PageHeader
        title="Conversations"
        description="Channels and chats Gantry can see."
        action={
          <div className="flex items-center gap-2">
            <SelectField
              size="compact"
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
            {/* Stays enabled while the list reloads by itself, so keyboard focus is not lost. */}
            <Button
              variant="secondary"
              aria-busy={conversations.isFetching || undefined}
              onClick={() =>
                void conversations.refetch({ cancelRefetch: false })
              }
            >
              <RefreshCw
                size={16}
                aria-hidden="true"
                className={
                  conversations.isFetching
                    ? 'motion-safe:animate-spin'
                    : undefined
                }
              />
              Refresh
            </Button>
          </div>
        }
      />

      <ConsoleSearch
        id="conversation-search"
        label="Search conversations"
        placeholder="Title, employee, chat app or workspace"
        {...draft}
        onSubmit={(q) => void navigate({ search: { ...search, q, page: 1 } })}
      />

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
            columns={conversationColumns}
            data={visible}
            emptyMessage={
              data.length
                ? 'No conversations match these filters. Try a different search or status.'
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
