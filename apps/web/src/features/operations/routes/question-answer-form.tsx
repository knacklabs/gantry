import { useState, type FormEvent } from 'react';

import { Button } from '../../../ui/primitives/button';
import type {
  AnswerQuestionInput,
  PendingQuestion,
} from '../operations-queries';

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

/** The answer form for one question, shown in the Waiting on you drawer. */
export function QuestionAnswerForm({
  canAnswer,
  item,
  onAnswer,
  onEdit,
  pending,
}: {
  canAnswer: boolean;
  item: PendingQuestion;
  onAnswer: (
    selections: AnswerQuestionInput['selections'],
    done: () => void,
  ) => void;
  /** Called when a choice changes, so an old answer error can clear. */
  onEdit: () => void;
  pending: boolean;
}) {
  const [drafts, setDrafts] = useState<Record<number, number[]>>({});
  const selections = item.questions.flatMap((question, questionIndex) =>
    question.answer === undefined
      ? [
          {
            questionIndex,
            optionIndexes: drafts[questionIndex] ?? question.selected,
          },
        ]
      : [],
  );

  function updateSelection(
    question: PendingQuestion['questions'][number],
    questionIndex: number,
    optionIndex: number,
    checked: boolean,
  ) {
    onEdit();
    const current = drafts[questionIndex] ?? question.selected;
    const next = question.multiSelect
      ? checked
        ? [...current, optionIndex]
        : current.filter((index) => index !== optionIndex)
      : [optionIndex];
    setDrafts((value) => ({ ...value, [questionIndex]: next }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canAnswer) return;
    onAnswer(selections, () => setDrafts({}));
  }

  return (
    <form className="grid content-start gap-5" onSubmit={submit}>
      {item.questions.map((question, questionIndex) => (
        <fieldset
          disabled={!canAnswer || pending}
          className="m-0 grid min-w-0 gap-3 border-0 p-0"
          key={`${item.id}-${questionIndex}`}
        >
          <legend className="mb-1 text-sm text-text">
            {question.question}
          </legend>
          {question.answer !== undefined ? (
            <div className="rounded-md bg-surface-muted p-3">
              <p className="m-0 text-xs text-text-secondary">Saved answer</p>
              <p className="mt-1 mb-0 text-sm text-text">
                {Array.isArray(question.answer)
                  ? question.answer.join(', ')
                  : question.answer}
              </p>
            </div>
          ) : (
            question.options.map((option, optionIndex) => {
              const checked = (
                drafts[questionIndex] ?? question.selected
              ).includes(optionIndex);
              return (
                <label
                  className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-border px-3 py-2.5 text-sm text-text hover:bg-surface-muted"
                  key={`${option.label}-${optionIndex}`}
                >
                  <input
                    checked={checked}
                    className="mt-1 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    name={`${item.id}-${questionIndex}`}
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
      {canAnswer ? (
        <Button
          className="w-fit"
          type="submit"
          disabled={
            pending ||
            selections.some(({ optionIndexes }) => !optionIndexes.length)
          }
        >
          {pending ? 'Sending answer…' : 'Send answer'}
        </Button>
      ) : (
        <p className="m-0 text-sm text-text-secondary">
          Only administrators can answer questions.
        </p>
      )}
    </form>
  );
}

export function requestTitle(question: PendingQuestion): string {
  return (
    question.questions.find((item) => item.answer === undefined)?.question ??
    question.questions[0]?.question ??
    'Question from your AI employee'
  );
}

/** A date and time, for when an item was asked or seen. */
export function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : dateTimeFormatter.format(date);
}
