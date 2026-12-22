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
import { StatusBadge } from '../../../ui/compositions/status-badge';
import { ConversationMessages } from '../components/conversation-messages';
import { conversationsQuery } from '../operations-queries';

export function ConversationDetailRoute() {
  const { conversationId } = useParams({
    from: '/conversations/$conversationId',
  });
  const conversations = useQuery(conversationsQuery);
  const conversation = conversations.data?.find(
    (item) => item.id === conversationId,
  );
  const loading = conversations.isPending;
  const unavailable = conversations.isError || !conversation;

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
          <ConversationMessages
            key={conversationId}
            conversationId={conversationId}
          />
        </>
      )}
    </PageContainer>
  );
}
