import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { CircleCheck, CircleHelp, RefreshCw } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { Badge } from '../../../ui/primitives/badge';
import { Button } from '../../../ui/primitives/button';
import {
  Empty,
  EmptyDescription,
  EmptyTitle,
} from '../../../ui/primitives/empty';
import { Skeleton } from '../../../ui/primitives/skeleton';
import {
  answerQuestion,
  operationsQueryKeys,
  questionCountLabel,
  questionsQuery,
  type PendingQuestion,
} from '../operations-queries';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import { attentionQuery, dismissAttention } from '../attention-queries';
import { AttentionItem } from './attention-item';

const answerErrorMessage =
  'Your answer could not be saved. The question list has been refreshed. Review your choices and try again.';
const questionDateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function InteractionsRoute() {
  const search = useSearch({ from: '/interactions' });
  const navigate = useNavigate({ from: '/interactions' });
  const queryClient = useQueryClient();
  const { data, isPending, isError, refetch } = useQuery(questionsQuery);
  const [drafts, setDrafts] = useState<
    Record<string, Record<number, number[]>>
  >({});
  const questions = data?.questions ?? [];
  const selected =
    questions.find((item) => item.id === search.selected) ?? questions[0];
  const selectedDrafts = selected ? (drafts[selected.id] ?? {}) : {};

  const selections = selected?.questions.flatMap((question, questionIndex) =>
    question.answer === undefined
      ? [
          {
            questionIndex,
            optionIndexes: selectedDrafts[questionIndex] ?? question.selected,
          },
        ]
      : [],
  );
  const answerMutation = useMutation({
    mutationFn: answerQuestion,
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: operationsQueryKeys.questions(),
      }),
  });

  function updateSelection(
    question: PendingQuestion['questions'][number],
    questionIndex: number,
    optionIndex: number,
    checked: boolean,
  ) {
    if (!selected) return;
    answerMutation.reset();
    const current = selectedDrafts[questionIndex] ?? question.selected;
    const next = question.multiSelect
      ? checked
        ? [...current, optionIndex]
        : current.filter((index) => index !== optionIndex)
      : [optionIndex];
    setDrafts((value) => ({
      ...value,
      [selected.id]: {
        ...(value[selected.id] ?? {}),
        [questionIndex]: next,
      },
    }));
  }

  function submitAnswer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !selections || data?.role !== 'administrator') return;
    answerMutation.mutate(
      {
        requestId: selected.requestId,
        sourceAgentFolder: selected.sourceAgentFolder,
        selections,
      },
      {
        onSettled: () =>
          setDrafts((current) => {
            const next = { ...current };
            delete next[selected.id];
            return next;
          }),
      },
    );
  }

  return (
    <PageContainer className="wrap-anywhere">
      <PageHeader
        title="Waiting on you"
        description="What your employees are stuck on, and the questions they need you to answer."
        action={
          <Badge variant="attention">
            {isPending
              ? 'Loading'
              : isError
                ? 'Unavailable'
                : `${questions.length} pending`}
          </Badge>
        }
      />

      {answerMutation.isError ? (
        <p role="alert" className="m-0 text-sm text-danger">
          {isError
            ? 'Your answer could not be saved. Reload the list and try again.'
            : answerErrorMessage}
        </p>
      ) : answerMutation.isSuccess ? (
        <p role="status" className="m-0 text-sm text-text">
          Your answer was saved.
        </p>
      ) : null}

      <AttentionPanel />

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(300px,.8fr)_minmax(0,1.2fr)]">
        <Panel
          title="Pending questions"
          description={
            isPending
              ? 'Loading questions'
              : isError
                ? 'Question count unavailable'
                : questionCountLabel(questions.length)
          }
        >
          <div className="divide-y divide-border">
            {isPending ? (
              <div className="grid gap-3 p-4" aria-label="Loading questions">
                <Skeleton className="h-5 w-3/4" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            ) : isError ? (
              <div className="grid gap-3 p-4">
                <p role="alert" className="m-0 text-sm text-danger">
                  Questions could not be loaded. Try again.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void refetch()}
                >
                  Retry questions
                </Button>
              </div>
            ) : questions.length === 0 ? (
              <Empty className="border-0">
                <CircleHelp
                  className="size-5 text-text-muted"
                  aria-hidden="true"
                />
                <EmptyTitle>No questions are waiting for you</EmptyTitle>
                <EmptyDescription>
                  Questions from your AI employees will appear here.
                </EmptyDescription>
              </Empty>
            ) : (
              questions.map((item) => (
                <button
                  aria-pressed={selected?.id === item.id}
                  className={`grid min-h-16 w-full grid-cols-[auto_minmax(0,1fr)] gap-3 px-4 py-3 text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus-ring ${selected?.id === item.id ? 'bg-surface-strong' : 'bg-transparent'}`}
                  key={item.id}
                  type="button"
                  onClick={() =>
                    void navigate({
                      search: { ...search, selected: item.id },
                    })
                  }
                >
                  <CircleHelp
                    className="mt-0.5 text-text-secondary"
                    size={17}
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm text-text">
                      {requestTitle(item)}
                    </span>
                    <span className="mt-1 block text-xs text-text-secondary">
                      {item.sourceAgentFolder} · {formatDate(item.createdAt)}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
        </Panel>

        {isError ? (
          <Panel title="Questions unavailable">
            <p className="m-0 p-5 text-sm text-text-secondary">
              Reload the questions to continue.
            </p>
          </Panel>
        ) : selected ? (
          <Panel
            title={requestTitle(selected)}
            description={`From ${selected.sourceAgentFolder} · ${formatDate(selected.createdAt)}`}
          >
            <form className="grid gap-5 p-5" onSubmit={submitAnswer}>
              {selected.questions.map((question, questionIndex) => (
                <fieldset
                  disabled={
                    data?.role !== 'administrator' || answerMutation.isPending
                  }
                  className="m-0 grid min-w-0 gap-3 border-0 p-0"
                  key={`${selected.id}-${questionIndex}`}
                >
                  <legend className="mb-1 text-sm text-text">
                    {question.question}
                  </legend>
                  {question.answer !== undefined ? (
                    <div className="rounded-md bg-surface-muted p-3">
                      <p className="m-0 text-xs text-text-secondary">
                        Saved answer
                      </p>
                      <p className="mt-1 mb-0 text-sm text-text">
                        {Array.isArray(question.answer)
                          ? question.answer.join(', ')
                          : question.answer}
                      </p>
                    </div>
                  ) : (
                    question.options.map((option, optionIndex) => {
                      const selectedOptions =
                        selectedDrafts[questionIndex] ?? question.selected;
                      const checked = selectedOptions.includes(optionIndex);
                      return (
                        <label
                          className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-border px-3 py-2.5 text-sm text-text hover:bg-surface-muted"
                          key={`${option.label}-${optionIndex}`}
                        >
                          <input
                            checked={checked}
                            className="mt-1 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                            name={`${selected.id}-${questionIndex}`}
                            type={question.multiSelect ? 'checkbox' : 'radio'}
                            value={optionIndex}
                            onChange={(event) =>
                              updateSelection(
                                question,
                                questionIndex,
                                optionIndex,
                                event.target.checked,
                              )
                            }
                          />
                          <span className="min-w-0">
                            <span className="block">{option.label}</span>
                            {option.description ? (
                              <span className="mt-0.5 block text-xs text-text-secondary">
                                {option.description}
                              </span>
                            ) : null}
                          </span>
                        </label>
                      );
                    })
                  )}
                </fieldset>
              ))}
              {data?.role === 'administrator' ? (
                <Button
                  className="w-fit"
                  type="submit"
                  disabled={
                    answerMutation.isPending ||
                    selections?.some(
                      ({ optionIndexes }) => !optionIndexes.length,
                    )
                  }
                >
                  {answerMutation.isPending ? 'Sending answer…' : 'Send answer'}
                </Button>
              ) : (
                <p className="m-0 text-sm text-text-secondary">
                  Only administrators can answer questions.
                </p>
              )}
            </form>
          </Panel>
        ) : isPending ? (
          <Panel title="Loading question">
            <div className="grid gap-3 p-5" aria-label="Loading question">
              <Skeleton className="h-5 w-3/4" />
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-11 w-full" />
            </div>
          </Panel>
        ) : null}
      </div>
    </PageContainer>
  );
}

function AttentionPanel() {
  const queryClient = useQueryClient();
  const { data: items, isPending, isError, refetch } = useQuery(attentionQuery);
  const dismiss = useMutation({
    mutationFn: dismissAttention,
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: attentionQuery.queryKey }),
        queryClient.invalidateQueries({
          queryKey: navigationSummaryQuery.queryKey,
        }),
      ]),
  });
  // Only administrators see stuck items; other roles get no list at all.
  if (items === null) return null;

  return (
    <Panel
      title="Needs your attention"
      description={
        isPending
          ? 'Loading stuck items'
          : isError
            ? 'Stuck items unavailable'
            : attentionCountLabel(items.length)
      }
    >
      {dismiss.isError ? (
        <p role="alert" className="m-0 px-4 pt-4 text-sm text-danger md:px-6">
          This item could not be dismissed. Reload the page and try again.
        </p>
      ) : null}
      <span role="status" className="sr-only">
        {dismiss.isSuccess ? 'Item dismissed.' : ''}
      </span>
      {isPending ? (
        <div
          className="grid gap-3 p-4 md:px-6"
          aria-label="Loading stuck items"
        >
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : isError ? (
        <div className="p-4">
          <PageState
            action={
              <Button
                type="button"
                variant="outline"
                onClick={() => void refetch()}
              >
                Retry
              </Button>
            }
            description="Stuck items could not be loaded. Try again."
            icon={<RefreshCw size={18} aria-hidden="true" />}
            kind="error"
            title="Could not load stuck items"
          />
        </div>
      ) : items.length === 0 ? (
        <div className="p-4">
          <PageState
            description="When an employee cannot do something, it shows here with the next step."
            icon={<CircleCheck aria-hidden="true" />}
            kind="empty"
            title="Nothing is stuck right now"
          />
        </div>
      ) : (
        <ul
          aria-label="Needs your attention"
          className="m-0 list-none divide-y divide-border p-0"
        >
          {items.map((item) => (
            <AttentionItem
              dismissing={dismiss.isPending && dismiss.variables === item.id}
              item={item}
              key={item.id}
              onDismiss={(id) => dismiss.mutate(id)}
            />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function attentionCountLabel(count: number): string {
  return count === 1 ? '1 item needs you' : `${count} items need you`;
}

function requestTitle(question: PendingQuestion): string {
  return (
    question.questions.find((item) => item.answer === undefined)?.question ??
    question.questions[0]?.question ??
    'Question from your AI employee'
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : questionDateFormatter.format(date);
}
