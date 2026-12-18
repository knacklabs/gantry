import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';

import { ConfirmDialog } from '../../../ui/compositions/confirm-dialog';
import { Checkbox } from '../../../ui/primitives/checkbox';
import { toast } from '../../../ui/primitives/toast';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import {
  agentQueryKeys,
  deleteEmployee,
  type AgentDirectoryItem,
  type EmployeeDataKind,
} from '../agents-queries';

const choices = [
  ['conversations', 'Conversations and messages'],
  ['memory', 'Memory'],
] as const;

export function AgentDeleteDialog({
  agent,
  onClose,
}: {
  agent: AgentDirectoryItem;
  onClose: () => void;
}) {
  const [keep, setKeep] = useState<EmployeeDataKind[]>([]);
  const client = useQueryClient();
  const navigate = useNavigate();
  const deletion = useMutation({
    networkMode: 'always',
    mutationFn: () => deleteEmployee(agent.id, keep),
    onSuccess: async ({ deleted, cleanupFailed }) => {
      const message = `${deleted.name} was deleted`;
      const kept = deleted.archiveId
        ? 'Kept data is in Settings → Archives'
        : undefined;
      if (cleanupFailed.length) {
        toast.warning(message, {
          description: (
            <div className="wrap-anywhere">
              Gantry could not finish cleanup.
              <ul className="list-disc pl-4">
                {cleanupFailed.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              {kept}
            </div>
          ),
        });
      } else {
        toast.success(message, { description: kept });
      }
      // The deleted profile can no longer be saved. Skip its unsaved edits prompt.
      await navigate({ to: '/agents', replace: true, ignoreBlocker: true });
      void client.invalidateQueries({ queryKey: agentQueryKeys.all });
      void client.invalidateQueries({
        queryKey: navigationSummaryQuery.queryKey,
      });
    },
  });
  return (
    <ConfirmDialog
      open
      size="form"
      eyebrow="Delete AI employee"
      title={`Delete ${agent.name}?`}
      description="Choose what to delete. You cannot undo this action."
      confirmLabel={deletion.isPending ? 'Deleting…' : 'Delete AI employee'}
      variant="destructive"
      pending={deletion.isPending}
      error={deletion.error?.message}
      onConfirm={() => deletion.mutate()}
      onOpenChange={onClose}
    >
      <div className="divide-y divide-border rounded-lg border border-border bg-surface-muted px-4">
        {choices.map(([kind, label]) => (
          <label
            key={kind}
            className="flex min-h-12 cursor-pointer items-center gap-3"
          >
            <Checkbox
              disabled={deletion.isPending}
              checked={!keep.includes(kind)}
              onCheckedChange={(checked) =>
                setKeep((current) =>
                  checked
                    ? current.filter((item) => item !== kind)
                    : [...current, kind],
                )
              }
            />
            {label}
          </label>
        ))}
      </div>
      <p className="m-0">Unticked data moves to Settings → Archives.</p>
      <p className="m-0 text-text-secondary">
        Gantry always deletes this employee’s credentials and channel accounts,
        tokens saved by Gantry, files, all saved browser logins (including
        copies on workers and logins from past conversations), private skills,
        settings, schedules, webhooks, conversation links, open approval
        requests and remembered approval choices.
      </p>
    </ConfirmDialog>
  );
}
