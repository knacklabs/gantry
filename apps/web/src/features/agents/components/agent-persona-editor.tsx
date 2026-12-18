import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';

import { cn } from '../../../lib/utils';
import { Button } from '../../../ui/primitives/button';
import { Textarea } from '../../../ui/primitives/textarea';
import { toast } from '../../../ui/primitives/toast';
import {
  agentProfileQuery,
  saveAgentProfile,
  type AgentProfile,
  type AgentProfileKind,
} from '../agents-queries';
import { AgentDetailReadState } from '../detail/agent-detail-read-state';

const profileCopy = {
  soul: {
    title: 'Persona · SOUL.md',
    description:
      'Sets this AI employee’s voice and personality. Changes apply to new work.',
    label: 'Persona instructions',
    edit: 'Edit persona',
    save: 'Save persona',
    saved: 'Persona saved.',
    maxChars: 3000,
  },
  agents: {
    title: 'Working instructions · AGENTS.md',
    description:
      'Guides how this AI employee approaches work. Changes apply to new work.',
    label: 'Working instructions',
    edit: 'Edit AGENTS.md',
    save: 'Save AGENTS.md',
    saved: 'Working instructions saved.',
    maxChars: 4500,
  },
} as const;

type ProfileDraft = { base: AgentProfile; content: string };

export function AgentProfileEditor({
  agentId,
  kind,
  readOnly,
  onDirtyChange,
}: {
  agentId: string;
  kind: AgentProfileKind;
  readOnly: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const copy = profileCopy[kind];
  const id = useId();
  const options = agentProfileQuery(agentId, kind);
  const profile = useQuery(options);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const restoreFocus = useRef(false);
  const editing = draft !== null;
  const dirty = editing && draft.content !== draft.base.content;
  const update = useMutation({
    networkMode: 'always',
    mutationFn: (draft: ProfileDraft) =>
      saveAgentProfile(agentId, kind, {
        content: draft.content,
        expectedVersion: draft.base.version,
      }),
    onSuccess: async (saved) => {
      await queryClient.cancelQueries({
        queryKey: options.queryKey,
        exact: true,
      });
      queryClient.setQueryData(options.queryKey, saved);
      changeDraft(null);
      toast.success(copy.saved);
    },
  });
  const reload = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      if (!navigator.onLine) {
        throw new Error(
          'You’re offline. Connect to the internet and try again.',
        );
      }
      const result = await profile.refetch();
      if (!result.isSuccess) {
        throw new Error(
          'Could not load the latest version. Try reloading again.',
        );
      }
      return result.data;
    },
    onSuccess: (base) => {
      changeDraft({ base, content: base.content });
      update.reset();
      field.current?.focus();
    },
  });
  const conflict = update.error?.cause === 409;
  const busy = update.isPending || reload.isPending;
  const version = draft?.base.version ?? profile.data?.version;
  // Keep longer files written through the API editable in the Console.
  const maxChars = Math.max(copy.maxChars, draft?.base.content.length ?? 0);

  useEffect(() => {
    if (editing) {
      field.current?.focus();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      editButton.current?.focus();
    }
  }, [editing]);

  function changeDraft(next: ProfileDraft | null) {
    setDraft(next);
    onDirtyChange(next !== null && next.content !== next.base.content);
  }

  function cancel() {
    changeDraft(null);
    update.reset();
    reload.reset();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      dirty &&
      !busy &&
      !readOnly &&
      !conflict &&
      draft.content.length <= maxChars
    ) {
      update.mutate(draft);
    }
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="min-w-0 rounded-lg border border-border bg-surface p-4"
    >
      <div
        className={cn(
          'flex flex-wrap items-start gap-3',
          kind === 'soul' ? 'justify-between' : 'flex-col',
        )}
      >
        <div className="min-w-0">
          <h2 className="m-0 text-base font-medium" id={`${id}-title`}>
            {copy.title}
          </h2>
          <p className="mt-1 mb-0 text-sm text-text-secondary">
            {copy.description}
          </p>
        </div>
        {profile.data && !editing && !readOnly ? (
          <Button
            className="pointer-coarse:min-h-11"
            ref={editButton}
            variant="secondary"
            onClick={() => {
              if (profile.data) {
                restoreFocus.current = true;
                changeDraft({
                  base: profile.data,
                  content: profile.data.content,
                });
              }
            }}
          >
            {copy.edit}
          </Button>
        ) : null}
      </div>

      {version === undefined ? (
        <AgentDetailReadState
          label={copy.label.toLowerCase()}
          query={profile}
        />
      ) : (
        <p className="mt-4 mb-2 text-xs text-text-secondary">
          {version === 0 ? 'No file saved yet' : `Saved · Version ${version}`}
        </p>
      )}

      {draft ? (
        <form className="grid min-w-0 gap-3" onSubmit={submit}>
          <label className="text-sm font-medium" htmlFor={`${id}-field`}>
            {copy.label}
          </label>
          <Textarea
            aria-describedby={`${id}-length`}
            className="field-sizing-fixed min-h-72 resize-y font-mono leading-6"
            id={`${id}-field`}
            maxLength={maxChars}
            readOnly={busy || readOnly}
            ref={field}
            value={draft.content}
            onChange={(event) =>
              changeDraft({ ...draft, content: event.target.value })
            }
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span
              className="text-xs text-text-secondary tabular-nums"
              id={`${id}-length`}
            >
              {draft.content.length.toLocaleString()} /{' '}
              {maxChars.toLocaleString()} characters
            </span>
            <div className="flex flex-wrap gap-2">
              <Button
                className="pointer-coarse:min-h-11"
                disabled={busy}
                type="button"
                variant="secondary"
                onClick={cancel}
              >
                Cancel
              </Button>
              <Button
                className="pointer-coarse:min-h-11"
                disabled={!dirty || busy || readOnly || conflict}
                type="submit"
              >
                {update.isPending ? 'Saving…' : copy.save}
              </Button>
            </div>
          </div>
          {update.isError ? (
            <div className="grid justify-items-start gap-2">
              <p className="m-0 text-sm text-danger" role="alert">
                {update.error.message}
                {conflict
                  ? '. Copy your changes before reloading the latest version.'
                  : ''}
              </p>
              {conflict ? (
                <Button
                  className="pointer-coarse:min-h-11"
                  disabled={busy}
                  type="button"
                  variant="secondary"
                  onClick={() => reload.mutate()}
                >
                  {reload.isPending ? 'Reloading…' : 'Reload latest'}
                </Button>
              ) : null}
              {reload.isError ? (
                <p className="m-0 text-sm text-danger" role="alert">
                  {reload.error.message}
                </p>
              ) : null}
            </div>
          ) : null}
        </form>
      ) : profile.data?.content ? (
        <pre className="m-0 max-h-80 overflow-auto rounded-md border border-border bg-surface-muted p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-text-secondary [overflow-wrap:anywhere]">
          {profile.data.content}
        </pre>
      ) : null}
    </section>
  );
}
