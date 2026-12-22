import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight, MessagesSquare } from 'lucide-react';

import { MetricTile } from '../../../ui/compositions/metric-tile';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import {
  conversationsQuery,
  diagnosticsQuery,
  modelProviderQuery,
  questionCountLabel,
  questionsQuery,
} from '../operations-queries';
import { RuntimeHealth } from './diagnostics-route';

export function OverviewRoute() {
  const providers = useQuery(modelProviderQuery);
  const questions = useQuery(questionsQuery);
  const conversations = useQuery(conversationsQuery);
  const diagnostics = useQuery(diagnosticsQuery);
  const summary = useQuery(navigationSummaryQuery);
  const openAttention = summary.data?.attention?.open;

  return (
    <PageContainer>
      <PageHeader
        title="Overview"
        description="What needs your attention right now."
      />

      <section
        aria-label="Workspace activity"
        className="grid gap-4 md:grid-cols-2 xl:grid-cols-4"
      >
        {conversations.isSuccess ? (
          <MetricTile
            label={<span className="text-text-secondary">Conversations</span>}
            value={conversations.data.length}
            detail={`${conversations.data.filter((item) => item.status === 'active').length} active`}
          />
        ) : (
          <AgentDetailReadState label="conversations" query={conversations} />
        )}
        {providers.isSuccess ? (
          <MetricTile
            label={<span className="text-text-secondary">Model providers</span>}
            value={providers.data.length}
            detail={`${providers.data.filter((item) => item.health === 'ready').length} ready`}
          />
        ) : (
          <AgentDetailReadState label="provider accounts" query={providers} />
        )}
        {questions.isSuccess ? (
          <MetricTile
            label={
              <span className="text-text-secondary">Waiting questions</span>
            }
            value={questions.data.questions.length}
            detail={questionCountLabel(questions.data.questions.length)}
          />
        ) : (
          <AgentDetailReadState label="questions" query={questions} />
        )}
        {openAttention !== undefined ? (
          <MetricTile
            label={
              <span className="text-text-secondary">Needs your attention</span>
            }
            value={openAttention}
            detail={
              <Link
                className="inline-flex min-h-6 items-center gap-1 font-medium text-text no-underline hover:underline pointer-coarse:min-h-11"
                search={{ kind: 'all' }}
                to="/interactions"
              >
                Review stuck items
                <ArrowRight size={14} aria-hidden="true" />
              </Link>
            }
          />
        ) : summary.isSuccess ? null : (
          <AgentDetailReadState label="stuck items" query={summary} />
        )}
      </section>

      <Panel
        title="System health"
        action={
          <Link
            className="flex min-h-11 items-center justify-between gap-2 text-ui font-medium text-text no-underline hover:bg-surface-muted"
            search={{ status: 'all' }}
            to="/diagnostics"
          >
            View diagnostics
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        }
      >
        <RuntimeHealth query={diagnostics} />
      </Panel>

      {conversations.isSuccess && (
        <Panel
          title="Recent conversations"
          action={
            <Link
              className="inline-flex min-h-11 items-center text-meta font-medium text-text no-underline hover:underline"
              search={{
                q: '',
                status: 'all',
                page: 1,
                sort: 'updated',
                desc: true,
              }}
              to="/conversations"
            >
              View all
            </Link>
          }
        >
          <div className="divide-y divide-border">
            {conversations.data.length ? (
              conversations.data.slice(0, 4).map((conversation) => (
                <Link
                  className="grid min-h-16 gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4 px-4 text-text no-underline hover:bg-surface-muted"
                  key={conversation.id}
                  params={{ conversationId: conversation.id }}
                  to="/conversations/$conversationId"
                >
                  <span className="min-w-0">
                    <span className="block wrap-anywhere text-ui font-medium">
                      {conversation.title || 'Untitled conversation'}
                    </span>
                    <span className="mt-1 block wrap-anywhere text-meta text-text-secondary">
                      {conversation.kind} · {conversation.status}
                    </span>
                  </span>
                  <span className="text-meta text-text-secondary tabular-nums">
                    {new Date(conversation.updatedAt).toLocaleString()}
                  </span>
                </Link>
              ))
            ) : (
              <PageState
                kind="empty"
                title="No conversations yet"
                description="Connect a channel to see conversations here."
                icon={<MessagesSquare aria-hidden="true" />}
              />
            )}
          </div>
        </Panel>
      )}
    </PageContainer>
  );
}
