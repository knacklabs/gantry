import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { MessagesSquare } from 'lucide-react';

import { BackLink } from '../../../ui/compositions/back-link';
import { PageContainer } from '../../../ui/compositions/page-container';
import {
  ConsoleTitle,
  PendingTitle,
} from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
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

  const back = (
    <BackLink
      search={{ q: '', status: 'all', page: 1, sort: 'updated', desc: true }}
      to="/conversations"
    >
      Conversations
    </BackLink>
  );

  return (
    <PageContainer className="wrap-anywhere">
      {loading || unavailable ? (
        <>
          {back}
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
          <ConsoleTitle>
            {conversation.title || 'Untitled conversation'}
          </ConsoleTitle>
          <ConversationMessages
            key={conversationId}
            conversationId={conversationId}
            leading={back}
          />
        </>
      )}
    </PageContainer>
  );
}
