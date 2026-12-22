import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';

import {
  browserCsrfHeader,
  browserFetch,
} from '../../../lib/auth/browser-auth';
import { isReportedRequestError } from '../../../lib/auth/request-errors';
import { notify } from '../../../ui/compositions/notify';
import { TextField } from '../../../ui/compositions/text-field';
import { Button } from '../../../ui/primitives/button';
import { agentQueryKeys, type AgentDirectoryItem } from '../agents-queries';
import { AgentDeleteDialog } from '../detail/agent-delete-dialog';
import { AgentModelSelect } from './agent-model-select';

export function AgentSettings({
  agent,
  onStatusRequest,
}: {
  agent: AgentDirectoryItem;
  onStatusRequest: () => void;
}) {
  const queryClient = useQueryClient();
  const offboarded = agent.status === 'offboarded';
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [name, setName] = useState(agent.name);
  const [modelAlias, setModelAlias] = useState<string | null>(agent.modelAlias);
  useEffect(() => setName(agent.name), [agent.name]);
  useEffect(() => setModelAlias(agent.modelAlias), [agent.modelAlias]);
  const rename = useMutation({
    mutationFn: async () => {
      const response = await browserFetch(
        `/ui/api/agents/${encodeURIComponent(agent.id)}`,
        {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
            ...browserCsrfHeader(),
          },
          body: JSON.stringify({ name, modelAlias }),
        },
      );
      if (!response.ok) throw new Error('AI employee name could not be saved.');
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: agentQueryKeys.all });
      notify.success('Settings saved');
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      name.trim() &&
      (name.trim() !== agent.name || modelAlias !== agent.modelAlias)
    )
      rename.mutate();
  }

  return (
    <div className="grid gap-4 p-4 lg:grid-cols-[1.4fr_0.9fr]">
      <section className="rounded-lg border border-border bg-surface p-4">
        <h2 className="m-0 text-base font-medium">General settings</h2>
        <p className="mt-1 mb-4 text-sm text-text-secondary">
          {offboarded
            ? 'You cannot edit an offboarded AI employee.'
            : 'Changes to the name are saved directly to this AI employee.'}
        </p>
        <form className="grid max-w-xl gap-3" onSubmit={submit}>
          <TextField
            disabled={offboarded}
            error={
              rename.isError && !isReportedRequestError(rename.error)
                ? rename.error.message
                : undefined
            }
            id="agent-name"
            label="AI employee name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <AgentModelSelect
            disabled={offboarded}
            value={modelAlias}
            onValueChange={setModelAlias}
          />
          <div>
            <Button
              disabled={
                offboarded ||
                !name.trim() ||
                (name.trim() === agent.name &&
                  modelAlias === agent.modelAlias) ||
                rename.isPending
              }
              type="submit"
            >
              {rename.isPending ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        </form>
      </section>
      <aside className="rounded-lg border border-border bg-surface p-4">
        <h2 className="m-0 text-base font-medium">Availability</h2>
        <p className="mt-1 mb-4 text-sm text-text-secondary">
          {offboarded
            ? 'This AI employee is permanently unavailable. Its secrets were retained, while accounts and conversation installs were removed.'
            : agent.status === 'active'
              ? 'Disable this AI employee to reject new sessions and delegation.'
              : 'Enable this AI employee to accept new sessions and delegation.'}
        </p>
        <p className="mb-4 text-sm font-medium capitalize">
          Current status: {agent.status}
        </p>
        {!offboarded ? (
          <Button
            variant={agent.status === 'active' ? 'destructive' : 'default'}
            onClick={onStatusRequest}
          >
            {agent.status === 'active'
              ? 'Disable AI employee'
              : 'Enable AI employee'}
          </Button>
        ) : null}
        <div className="mt-4 rounded-md border border-status-attention/40 bg-status-attention-soft p-3 text-xs text-text-secondary">
          History and saved configuration are retained when availability
          changes.
        </div>
        <section className="mt-4 border-t border-border pt-4">
          <h2 className="m-0 text-base font-medium">Delete AI employee</h2>
          <p className="mt-1 mb-4 text-sm text-text-secondary">
            {agent.isDefault
              ? 'The default AI employee cannot be deleted.'
              : 'Choose which data to delete permanently and which to keep in Archives.'}
          </p>
          <Button
            className="text-[color-mix(in_srgb,var(--danger)_75%,var(--text))]"
            disabled={agent.isDefault}
            variant="destructive"
            onClick={() => setDeleteOpen(true)}
          >
            Delete AI employee
          </Button>
          {deleteOpen ? (
            <AgentDeleteDialog
              agent={agent}
              onClose={() => setDeleteOpen(false)}
            />
          ) : null}
        </section>
      </aside>
    </div>
  );
}
