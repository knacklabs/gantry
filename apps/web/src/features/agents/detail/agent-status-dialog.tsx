import { ArrowRight, Check, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { ConfirmDialog } from '../../../ui/compositions/confirm-dialog';
import type { AgentDirectoryItem } from '../agents-queries';

export function AgentStatusDialog({
  action,
  agent,
  failed,
  onConfirm,
  onOpenChange,
  open,
  pending,
}: {
  action: 'enable' | 'disable';
  agent: AgentDirectoryItem;
  failed: boolean;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  pending: boolean;
}) {
  const disabling = action === 'disable';
  const verb = disabling ? 'Disable' : 'Enable';
  return (
    <ConfirmDialog
      eyebrow="Availability change"
      title={`${verb} ${agent.name}?`}
      description={
        disabling
          ? 'Gantry will reject new sessions and delegation to this AI employee.'
          : 'Gantry will allow new sessions and delegation to this AI employee again.'
      }
      error={
        failed ? 'Availability could not be updated. Try again.' : undefined
      }
      confirmLabel={pending ? 'Saving…' : `${verb} AI employee`}
      variant={disabling ? 'destructive' : 'default'}
      open={open}
      pending={pending}
      onConfirm={onConfirm}
      onOpenChange={onOpenChange}
    >
      {disabling ? (
        <>
          <div className="grid gap-3 rounded-lg border border-border bg-surface-muted p-4 text-sm text-text-secondary">
            <Impact
              icon={<X size={16} />}
              text="New sessions and delegation will be rejected."
            />
            <Impact
              icon={<Check size={16} />}
              text="Configuration, history, memory, and audit records remain available."
            />
            <Impact
              icon={<ArrowRight size={16} />}
              text="Work already running is not cancelled."
            />
          </div>
          <div className="rounded-lg border border-status-attention/40 bg-status-attention-soft p-4 text-sm">
            <strong className="block">
              This does not delete the AI employee.
            </strong>
            <span>You can enable it again from Settings.</span>
          </div>
        </>
      ) : (
        <div className="rounded-lg border border-status-success/40 bg-status-success-soft p-4 text-sm">
          Existing configuration, history, and access remain unchanged.
        </div>
      )}
    </ConfirmDialog>
  );
}

function Impact({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <p className="m-0 flex items-center gap-4">
      <span className="text-text">{icon}</span>
      {text}
    </p>
  );
}
