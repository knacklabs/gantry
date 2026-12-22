import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  browserCsrfHeader,
  browserFetch,
} from '../../../lib/auth/browser-auth';
import { isReportedRequestError } from '../../../lib/auth/request-errors';
import { notify } from '../../../ui/compositions/notify';
import { Button } from '../../../ui/primitives/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../../ui/primitives/dialog';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import {
  agentDetailQuery,
  agentQueryKeys,
  type AgentDirectoryItem,
  type BrowserRole,
} from '../agents-queries';
import { AgentRoleSelector } from '../components/agent-role-selector';
import {
  RoleEditorDialog,
  type RoleEditorTarget,
} from '../components/role-editor-dialog';
import { InfoCard } from './agent-detail-shared';

export function AgentRoleAssignment({ agent }: { agent: AgentDirectoryItem }) {
  const [roleDialogOpen, setRoleDialogOpen] = useState(false);
  const hasRole = Boolean(agent.roleName && agent.rolePrompt);
  return (
    <div className="grid gap-4 p-4 lg:grid-cols-[1.4fr_0.9fr]">
      <InfoCard
        title={hasRole ? 'Role snapshot' : 'No role assigned'}
        description={
          hasRole && agent.configVersion
            ? `Copied into this AI employee at v${agent.configVersion}.`
            : 'This AI employee currently uses Gantry’s default Developer behavior.'
        }
      >
        {hasRole ? (
          <>
            <p className="mb-2 text-sm font-medium">{agent.roleName}</p>
            <pre className="m-0 max-h-80 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-surface-muted p-3 text-xs leading-5 text-text-secondary">
              {agent.rolePrompt}
            </pre>
          </>
        ) : (
          <p className="m-0 text-sm text-text-secondary">
            Assign a role to give this AI employee a reusable, visible behavior
            prompt. Its runtime, safety, and access rules remain separate.
          </p>
        )}
        <Button
          className="mt-4"
          variant="secondary"
          onClick={() => setRoleDialogOpen(true)}
        >
          {hasRole ? 'Update role' : 'Assign role'}
        </Button>
      </InfoCard>
      <InfoCard
        title="How role changes work"
        description="Role changes are versioned with this AI employee."
      >
        <p className="m-0 text-sm text-text-secondary">
          New work uses the saved role snapshot. Work already running keeps its
          current prompt.
        </p>
        <div className="mt-4 border-t border-border pt-3 text-xs text-text-secondary">
          Last changed {formatDate(agent.updatedAt)}
        </div>
      </InfoCard>
      <RoleAssignmentDialog
        agent={agent}
        open={roleDialogOpen}
        onOpenChange={setRoleDialogOpen}
      />
    </div>
  );
}

function RoleAssignmentDialog({
  agent,
  onOpenChange,
  open,
}: {
  agent: AgentDirectoryItem;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const queryClient = useQueryClient();
  const [selectedRole, setSelectedRole] = useState<BrowserRole>();
  const [roleEditor, setRoleEditor] = useState<RoleEditorTarget>();
  const hasRole = Boolean(agent.roleName && agent.rolePrompt);
  useEffect(() => {
    if (!open || !agent.roleId || !agent.roleName || !agent.rolePrompt) return;
    setSelectedRole({
      id: agent.roleId,
      name: agent.roleName,
      prompt: agent.rolePrompt,
      kind: agent.roleId.startsWith('built-in:') ? 'built-in' : 'custom',
    });
  }, [agent.roleId, agent.roleName, agent.rolePrompt, open]);
  const saveRole = useMutation({
    mutationFn: async () => {
      if (!selectedRole) throw new Error('Select a role.');
      const response = await browserFetch(
        `/ui/api/agents/${encodeURIComponent(agent.id)}`,
        {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
            ...browserCsrfHeader(),
          },
          body: JSON.stringify({ name: agent.name, roleId: selectedRole.id }),
        },
      );
      if (!response.ok) throw new Error('Role could not be updated.');
    },
    onSuccess: async () => {
      await queryClient.refetchQueries({
        queryKey: agentDetailQuery(agent.id).queryKey,
        type: 'active',
      });
      await queryClient.invalidateQueries({
        queryKey: agentQueryKeys.all,
        refetchType: 'active',
      });
      await queryClient.invalidateQueries({
        queryKey: navigationSummaryQuery.queryKey,
      });
      notify.success(hasRole ? 'Role updated' : 'Role assigned');
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="editor"
        showCloseButton={false}
        className="grid-rows-[auto_minmax(5rem,1fr)_auto] gap-0 p-0"
      >
        <header className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="grid gap-1">
            <DialogTitle className="text-lg font-medium">
              {hasRole ? 'Update role' : 'Assign role'}
            </DialogTitle>
            <DialogDescription className="text-xs text-text-secondary">
              Choose the reusable behavior prompt for {agent.name}.
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button
              aria-label="Close role dialog"
              size="icon-sm"
              variant="ghost"
            >
              <X size={16} aria-hidden="true" />
            </Button>
          </DialogClose>
        </header>
        <div className="min-h-0 overflow-y-auto p-5">
          <AgentRoleSelector
            currentRoleId={agent.roleId}
            error={
              saveRole.isError && !isReportedRequestError(saveRole.error)
                ? saveRole.error.message
                : undefined
            }
            value={selectedRole}
            onChange={setSelectedRole}
            onCreateCustom={() => setRoleEditor({ mode: 'create' })}
          />
          <p className="mt-4 mb-0 text-xs text-text-secondary">
            A changed role creates a new configuration version. New work uses
            it; running work is unchanged.
          </p>
          <RoleEditorDialog
            target={roleEditor}
            onOpenChange={(nextOpen) => !nextOpen && setRoleEditor(undefined)}
            onSaved={setSelectedRole}
          />
        </div>
        <DialogFooter layout="full">
          <DialogClose asChild>
            <Button disabled={saveRole.isPending} variant="secondary">
              Cancel
            </Button>
          </DialogClose>
          <Button
            disabled={!selectedRole || saveRole.isPending}
            onClick={() => saveRole.mutate()}
          >
            {saveRole.isPending
              ? 'Saving…'
              : hasRole
                ? 'Update role'
                : 'Assign role'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? value
    : new Intl.DateTimeFormat(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }).format(date);
}
