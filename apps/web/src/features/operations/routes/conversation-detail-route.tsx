import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { ArrowLeft, MessagesSquare } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import {
  PageHeader,
  ConsoleTitle,
  PendingTitle,
} from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import { MessageSender } from '../components/message-sender';
import {
  conversationMessagesQuery,
  conversationsQuery,
} from '../operations-queries';

export function ConversationDetailRoute() {
  const { conversationId } = useParams({
    from: '/conversations/$conversationId',
  });
  const conversations = useQuery(conversationsQuery);
  const conversation = conversations.data?.find(
    (item) => item.id === conversationId,
  );
  const messages = useQuery(conversationMessagesQuery(conversationId));
  const loading = conversations.isPending || messages.isPending;
  const unavailable =
    conversations.isError || messages.isError || !conversation;

  return (
    <PageContainer className="wrap-anywhere">
      <Link
        className="inline-flex min-h-11 w-fit items-center gap-2 text-ui text-text-secondary no-underline hover:text-text"
        search={{ q: '', status: 'all', page: 1, sort: 'updated', desc: true }}
        to="/conversations"
      >
        <ArrowLeft size={15} aria-hidden="true" />
        Conversations
      </Link>
      {loading || unavailable ? (
        <>
          {loading ? (
            <PendingTitle>Loading conversation</PendingTitle>
          ) : (
            <ConsoleTitle>Conversation unavailable</ConsoleTitle>
          )}
          <PageState
            kind={loading ? 'loading' : 'error'}
            icon={<MessagesSquare aria-hidden="true" />}
            title={
              loading ? 'Loading messages' : 'We couldn’t load the messages'
            }
            description="Return to Conversations and refresh the list."
          />
        </>
      ) : (
        <>
          <PageHeader
            title={conversation.title || 'Untitled conversation'}
            description={`${conversation.kind} · Updated ${new Date(conversation.updatedAt).toLocaleString()}`}
            action={<StatusBadge status={conversation.status} />}
          />
          <Panel
            title="Recent messages"
            description="Up to 50 messages, oldest first."
          >
            {messages.data.messages.length ? (
              <div className="divide-y divide-border">
                {messages.data.messages.map((message) => (
                  <article className="grid gap-2 px-5 py-4" key={message.id}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <MessageSender
                        kind={message.senderKind}
                        name={
                          message.senderKind === 'agent'
                            ? (message.agentName ?? 'AI employee')
                            : message.sender
                        }
                        approver={message.isApprover}
                      />
                      <time
                        className="text-meta text-text-secondary tabular-nums"
                        dateTime={message.createdAt}
                      >
                        {new Date(message.createdAt).toLocaleString()}
                      </time>
                    </div>
                    <p className="m-0 max-w-prose text-sm leading-6 whitespace-pre-wrap text-text-secondary">
                      {message.text || 'No displayable text'}
                    </p>
                  </article>
                ))}
              </div>
            ) : (
              <PageState
                kind="empty"
                icon={<MessagesSquare aria-hidden="true" />}
                title="No messages yet"
                description="New messages in this conversation will appear here."
              />
            )}
          </Panel>
        </>
      )}
    </PageContainer>
  );
}
