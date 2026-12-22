import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { CircleCheck, CircleHelp } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { SideDrawer } from '../../../ui/compositions/side-drawer';
import { Badge } from '../../../ui/primitives/badge';
import { Skeleton } from '../../../ui/primitives/skeleton';
import {
  answerQuestion,
  operationsQueryKeys,
  questionsQuery,
} from '../operations-queries';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import { attentionQuery, dismissAttention } from '../attention-queries';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import {
  AttentionItem,
  DetailsButton,
  StuckDetails,
  WaitingRow,
} from './attention-item';
import {
  QuestionAnswerForm,
  formatDateTime,
  requestTitle,
} from './question-answer-form';

type Show = 'all' | 'question' | 'stuck';

const showTitles = {
  all: 'All items',
  question: 'Questions',
  stuck: 'Stuck items',
} satisfies Record<Show, string>;

const answerErrorMessage =
  'Your answer could not be saved. The question list has been refreshed. Review your choices and try again.';

export function InteractionsRoute() {
  const search = useSearch({ from: '/interactions' });
  const navigate = useNavigate({ from: '/interactions' });
  const queryClient = useQueryClient();
  const questionsResult = useQuery(questionsQuery);
  const stuckResult = useQuery(attentionQuery);
  const [show, setShow] = useState<Show>('all');

  const questions = questionsResult.data?.questions ?? [];
  // Only administrators see stuck items; other roles get `null`.
  const seesStuck = stuckResult.data !== null;
  const stuck = stuckResult.data ?? [];
  const openQuestion = questions.find(
    (item) => `question:${item.id}` === search.selected,
  );
  const openStuck = stuck.find(
    (item) => `stuck:${item.id}` === search.selected,
  );
  const drawerOpen = Boolean(openQuestion ?? openStuck);

  function openItem(selected: string | undefined) {
    void navigate({ search: { ...search, selected } });
  }

  const answerMutation = useMutation({
    mutationFn: answerQuestion,
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: operationsQueryKeys.questions(),
      }),
  });
  const dismiss = useMutation({
    mutationFn: dismissAttention,
    onSuccess: (_, id) => {
      if (search.selected === `stuck:${id}`) openItem(undefined);
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: attentionQuery.queryKey }),
        queryClient.invalidateQueries({
          queryKey: navigationSummaryQuery.queryKey,
        }),
      ]),
  });

  const total = questions.length + stuck.length;
  const showQuestions = show !== 'stuck';
  const showStuck = show !== 'question' && seesStuck;
  const nothingWaiting =
    show === 'all' &&
    questionsResult.isSuccess &&
    (stuckResult.isSuccess || !seesStuck) &&
    total === 0;

  // Messages show in the drawer while it is open, because it hides the page.
  const feedback = (
    <>
      {answerMutation.isError ? (
        <p role="alert" className="m-0 text-sm text-danger">
          {questionsResult.isError
            ? 'Your answer could not be saved. Reload the list and try again.'
            : answerErrorMessage}
        </p>
      ) : answerMutation.isSuccess ? (
        <p role="status" className="m-0 text-sm text-text">
          Your answer was saved.
        </p>
      ) : null}
      {dismiss.isError ? (
        <p role="alert" className="m-0 text-sm text-danger">
          This item could not be dismissed. Reload the page and try again.
        </p>
      ) : null}
    </>
  );

  return (
    <PageContainer className="wrap-anywhere">
      <PageHeader
        title="Waiting on you"
        description="Questions your employees asked and work they are stuck on."
        action={
          <Badge variant="attention">
            {questionsResult.isPending || stuckResult.isPending
              ? 'Loading'
              : questionsResult.isError || stuckResult.isError
                ? 'Unavailable'
                : `${total} waiting`}
          </Badge>
        }
      />

      {drawerOpen ? null : feedback}
      <span role="status" className="sr-only">
        {dismiss.isSuccess ? 'Item dismissed.' : ''}
      </span>

      {seesStuck ? (
        <div className="w-full sm:w-56">
          <SelectField
            label="Show"
            value={show}
            options={[
              { label: `All (${total})`, value: 'all' },
              { label: `Questions (${questions.length})`, value: 'question' },
              { label: `Stuck (${stuck.length})`, value: 'stuck' },
            ]}
            onValueChange={setShow}
          />
        </div>
      ) : null}

      <Panel className="min-w-0" title={showTitles[show]}>
        {nothingWaiting ? (
          <div className="p-4">
            <PageState
              description="Questions from your employees, and anything they get stuck on, show here."
              icon={<CircleCheck aria-hidden="true" />}
              kind="empty"
              title="Nothing is waiting on you"
            />
          </div>
        ) : (
          <div className="divide-y divide-border">
            {showQuestions ? (
              <GroupState
                count={questions.length}
                empty="No questions are waiting"
                label="questions"
                query={questionsResult}
              />
            ) : null}
            {(showQuestions && questions.length) ||
            (showStuck && stuck.length) ? (
              <ul
                aria-label="Waiting on you"
                className="m-0 list-none divide-y divide-border p-0"
              >
                {(showQuestions ? questions : []).map((item) => {
                  const titleId = `question-${item.id}`;
                  return (
                    <WaitingRow
                      actions={
                        <DetailsButton
                          describedBy={titleId}
                          onOpen={() => openItem(`question:${item.id}`)}
                        />
                      }
                      icon={CircleHelp}
                      key={item.id}
                      kind="question"
                      meta={`${item.sourceAgentFolder} · ${formatDateTime(item.createdAt)}`}
                      title={requestTitle(item)}
                      titleId={titleId}
                    />
                  );
                })}
                {(showStuck ? stuck : []).map((item) => (
                  <AttentionItem
                    dismissing={
                      dismiss.isPending && dismiss.variables === item.id
                    }
                    item={item}
                    key={item.id}
                    onDismiss={dismiss.mutate}
                    onOpen={() => openItem(`stuck:${item.id}`)}
                  />
                ))}
              </ul>
            ) : null}
            {showStuck ? (
              <GroupState
                count={stuck.length}
                empty="Nothing is stuck right now"
                label="stuck items"
                query={stuckResult}
              />
            ) : null}
          </div>
        )}
      </Panel>

      <SideDrawer
        closeLabel="Close details"
        description={
          openQuestion
            ? `From ${openQuestion.sourceAgentFolder} · ${formatDateTime(openQuestion.createdAt)}`
            : 'What the employee could not do, and how to fix it'
        }
        eyebrow={openQuestion ? 'Question' : 'Stuck'}
        onOpenChange={(open) => {
          if (!open) openItem(undefined);
        }}
        open={drawerOpen}
        title={
          openQuestion ? requestTitle(openQuestion) : (openStuck?.summary ?? '')
        }
      >
        {drawerOpen ? feedback : null}
        {openQuestion ? (
          <QuestionAnswerForm
            canAnswer={questionsResult.data?.role === 'administrator'}
            item={openQuestion}
            key={openQuestion.id}
            onAnswer={(selections, done) =>
              answerMutation.mutate(
                {
                  requestId: openQuestion.requestId,
                  sourceAgentFolder: openQuestion.sourceAgentFolder,
                  selections,
                },
                { onSettled: done, onSuccess: () => openItem(undefined) },
              )
            }
            onEdit={() => answerMutation.reset()}
            pending={answerMutation.isPending}
          />
        ) : openStuck ? (
          <StuckDetails
            dismissing={dismiss.isPending}
            item={openStuck}
            onDismiss={dismiss.mutate}
          />
        ) : null}
      </SideDrawer>
    </PageContainer>
  );
}

/** A group's loading, error or empty line. Its rows render in the shared list. */
function GroupState({
  count,
  empty,
  label,
  query,
}: {
  count: number;
  empty: string;
  label: string;
  query: Pick<
    UseQueryResult,
    'fetchStatus' | 'isError' | 'isPending' | 'refetch'
  >;
}) {
  if (query.isError || query.fetchStatus === 'paused') {
    return (
      <div className="p-4">
        <AgentDetailReadState label={label} query={query} />
      </div>
    );
  }
  if (query.isPending) {
    return (
      <div className="grid gap-3 p-4 md:px-6" aria-label={`Loading ${label}`}>
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  }
  return count === 0 ? (
    <p className="m-0 px-4 py-3 text-meta text-text-secondary md:px-6">
      {empty}
    </p>
  ) : null;
}
