import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { CircleCheck, CircleHelp } from 'lucide-react';

import { isReportedRequestError } from '../../../lib/auth/request-errors';
import { ConsoleSearch } from '../../../ui/compositions/console-search';
import { PageContainer } from '../../../ui/compositions/page-container';
import {
  PageHeader,
  PageHeaderActions,
} from '../../../ui/compositions/page-header';
import { notify } from '../../../ui/compositions/notify';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { SideDrawer } from '../../../ui/compositions/side-drawer';
import { TableFrame } from '../../../ui/compositions/table-frame';
import { TablePager } from '../../../ui/compositions/table-pager';
import { useLocalTablePage } from '../../../ui/compositions/use-local-table-page';
import { Badge } from '../../../ui/primitives/badge';
import { Skeleton } from '../../../ui/primitives/skeleton';
import {
  answerQuestion,
  operationsQueryKeys,
  questionsQuery,
  type PendingQuestion,
} from '../operations-queries';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import {
  attentionQuery,
  dismissAttention,
  type OwnerAttentionItem,
} from '../attention-queries';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import {
  AttentionItem,
  DetailsButton,
  StuckDetails,
  StuckDrawerActions,
  WaitingRow,
} from './attention-item';
import {
  QuestionAnswerForm,
  formatDateTime,
  requestTitle,
} from './question-answer-form';

type Show = 'all' | 'question' | 'stuck';
type Waiting =
  | { kind: 'question'; item: PendingQuestion }
  | { kind: 'stuck'; item: OwnerAttentionItem };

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
  const summary = useQuery(navigationSummaryQuery);
  const [show, setShow] = useState<Show>('all');
  const [query, setQuery] = useState('');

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

  // A finished save closes its own drawer only, never the one opened since.
  const selectedRef = useRef(search.selected);
  useEffect(() => {
    selectedRef.current = search.selected;
  }, [search.selected]);

  function openItem(selected: string | undefined) {
    // A message about one item must not show in the next item's drawer.
    // A save still running keeps its result, so a failure after the drawer closes is not lost.
    if (selected) {
      if (!answerMutation.isPending) answerMutation.reset();
      if (!dismiss.isPending) dismiss.reset();
    }
    void navigate({ search: (previous) => ({ ...previous, selected }) });
  }

  const answerMutation = useMutation({
    mutationFn: answerQuestion,
    onSuccess: () => notify.success('Answer saved'),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: operationsQueryKeys.questions(),
      }),
  });
  const dismiss = useMutation({
    mutationFn: dismissAttention,
    onSuccess: (_, id) => {
      notify.success('Item dismissed');
      if (selectedRef.current === `stuck:${id}`) openItem(undefined);
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: attentionQuery.queryKey }),
        queryClient.invalidateQueries({
          queryKey: navigationSummaryQuery.queryKey,
        }),
      ]),
  });

  // A failure shows in the open drawer when the drawer is for the item that failed.
  // Otherwise it is a toast.
  const answerInDrawer =
    Boolean(openQuestion) &&
    answerMutation.variables?.requestId === openQuestion?.requestId;
  const dismissInDrawer =
    Boolean(openStuck) && dismiss.variables === openStuck?.id;
  const seenErrors = useRef(new WeakSet<Error>());
  const answerError = answerMutation.error;
  const dismissError = dismiss.error;
  useEffect(() => {
    toastUnseen(
      seenErrors.current,
      answerError,
      answerInDrawer,
      "Couldn't save your answer",
      'The question list was refreshed. Review your choices and try again.',
    );
  }, [answerError, answerInDrawer]);
  useEffect(() => {
    toastUnseen(
      seenErrors.current,
      dismissError,
      dismissInDrawer,
      "Couldn't dismiss the item",
      'Reload the page and try again.',
    );
  }, [dismissError, dismissInDrawer]);

  // The sidebar's count is the source for stuck items, so both totals agree
  // even past the list's 100-item cap.
  const total =
    questions.length + (summary.data?.attention?.open ?? stuck.length);
  const showQuestions = show !== 'stuck';
  const showStuck = show !== 'question' && seesStuck;
  const term = query.trim().toLowerCase();
  const matches = (fields: (string | undefined)[]) =>
    fields.some((field) => field?.toLowerCase().includes(term));
  // Questions stay first: the employee is paused until you answer.
  const waiting: Waiting[] = [
    ...(showQuestions ? questions : [])
      .filter((item) =>
        matches([
          item.sourceAgentFolder,
          ...item.questions.map(({ question }) => question),
        ]),
      )
      .map((item) => ({ kind: 'question' as const, item })),
    ...(showStuck ? stuck : [])
      .filter((item) => matches([item.summary, item.employee?.name]))
      .map((item) => ({ kind: 'stuck' as const, item })),
  ];
  const {
    rows = [],
    frame,
    pager,
  } = useLocalTablePage('Waiting on you', waiting);
  const nothingWaiting =
    show === 'all' &&
    questionsResult.isSuccess &&
    (stuckResult.isSuccess || !seesStuck) &&
    total === 0;

  // Failures show in the drawer while it is open, because it hides the page.
  // Ones a toast already reported show nowhere else.
  const feedback = (
    <>
      {answerInDrawer &&
      answerMutation.isError &&
      !isReportedRequestError(answerMutation.error) ? (
        <p role="alert" className="m-0 text-sm text-danger">
          {questionsResult.isError
            ? 'Your answer could not be saved. Reload the list and try again.'
            : answerErrorMessage}
        </p>
      ) : null}
      {dismissInDrawer &&
      dismiss.isError &&
      !isReportedRequestError(dismiss.error) ? (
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
          <PageHeaderActions>
            {seesStuck ? (
              <SelectField
                size="compact"
                label="Show"
                value={show}
                options={[
                  { label: `All (${total})`, value: 'all' },
                  {
                    label: `Questions (${questions.length})`,
                    value: 'question',
                  },
                  { label: `Stuck (${stuck.length})`, value: 'stuck' },
                ]}
                onValueChange={(value) => {
                  setShow(value);
                  pager.onPageChange(1);
                }}
              />
            ) : null}
            <Badge variant="attention">
              {questionsResult.isPending ||
              stuckResult.isPending ||
              summary.isPending
                ? 'Loading'
                : questionsResult.isError || stuckResult.isError
                  ? 'Unavailable'
                  : `${total} waiting`}
            </Badge>
          </PageHeaderActions>
        }
      />

      <ConsoleSearch
        id="waiting-search"
        label="Search waiting items"
        placeholder="Question, problem or employee"
        value={query}
        onChange={(value) => {
          setQuery(value);
          pager.onPageChange(1);
        }}
      />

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
          <TableFrame {...frame} pager={<TablePager {...pager} />}>
            <div className="divide-y divide-border">
              {showQuestions ? (
                <GroupState
                  count={questions.length}
                  empty={term ? undefined : 'No questions are waiting'}
                  label="questions"
                  query={questionsResult}
                />
              ) : null}
              {term && !waiting.length ? (
                <QuietLine>No items match this search</QuietLine>
              ) : null}
              {rows.length ? (
                <ul
                  aria-label="Waiting on you"
                  className="m-0 list-none divide-y divide-border p-0"
                >
                  {rows.map((row) =>
                    row.kind === 'question' ? (
                      <WaitingRow
                        actions={
                          <DetailsButton
                            describedBy={`question-${row.item.id}`}
                            onOpen={() => openItem(`question:${row.item.id}`)}
                          />
                        }
                        icon={CircleHelp}
                        key={`question:${row.item.id}`}
                        kind="question"
                        meta={`${row.item.sourceAgentFolder} · ${formatDateTime(row.item.createdAt)}`}
                        title={requestTitle(row.item)}
                        titleId={`question-${row.item.id}`}
                      />
                    ) : (
                      <AttentionItem
                        dismissing={
                          dismiss.isPending && dismiss.variables === row.item.id
                        }
                        item={row.item}
                        key={`stuck:${row.item.id}`}
                        onDismiss={dismiss.mutate}
                        onOpen={() => openItem(`stuck:${row.item.id}`)}
                      />
                    ),
                  )}
                </ul>
              ) : null}
              {showStuck ? (
                <GroupState
                  count={stuck.length}
                  empty={term ? undefined : 'Nothing is stuck right now'}
                  label="stuck items"
                  query={stuckResult}
                />
              ) : null}
            </div>
          </TableFrame>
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
        footer={
          openStuck ? (
            <StuckDrawerActions
              dismissing={dismiss.isPending}
              item={openStuck}
              onDismiss={dismiss.mutate}
            />
          ) : null
        }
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
                {
                  onSettled: done,
                  onSuccess: () => {
                    if (selectedRef.current === `question:${openQuestion.id}`) {
                      openItem(undefined);
                    }
                  },
                },
              )
            }
            onEdit={() => answerMutation.reset()}
            pending={answerMutation.isPending && answerInDrawer}
          />
        ) : openStuck ? (
          <StuckDetails item={openStuck} />
        ) : null}
      </SideDrawer>
    </PageContainer>
  );
}

/** Toasts an error once, and only if no open drawer already showed it. */
function toastUnseen(
  seen: WeakSet<Error>,
  error: Error | null,
  drawerOpen: boolean,
  title: string,
  description: string,
) {
  if (!error || seen.has(error)) return;
  seen.add(error);
  if (!drawerOpen) notify.failed(error, title, description);
}

/** A group's loading, error or empty line. Its rows render in the shared list. */
function GroupState({
  count,
  empty,
  label,
  query,
}: {
  count: number;
  /** The quiet line for an empty group; none while a search is on. */
  empty?: string;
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
  return count === 0 && empty ? <QuietLine>{empty}</QuietLine> : null;
}

function QuietLine({ children }: { children: string }) {
  return (
    <p className="m-0 px-4 py-3 text-meta text-text-secondary md:px-6">
      {children}
    </p>
  );
}
