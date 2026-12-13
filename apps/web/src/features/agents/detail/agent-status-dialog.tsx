import { ArrowRight, Check, X } from 'lucide-react';
import { useRef, type ReactNode } from 'react';

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../../ui/primitives/alert-dialog';
import { Button } from '../../../ui/primitives/button';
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
  const opener = useRef<HTMLElement | null>(null);
  const disabling = action === 'disable';
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        size="wide"
        onOpenAutoFocus={() => {
          opener.current = document.activeElement as HTMLElement;
        }}
        onCloseAutoFocus={() => opener.current?.focus()}
      >
        <AlertDialogHeader className="items-start text-left">
          <p className="m-0 font-mono text-xs font-medium tracking-[0.14em] text-text-secondary">
            Availability change
          </p>
          <AlertDialogTitle className="text-2xl font-medium">
            {disabling ? 'Disable' : 'Enable'} {agent.name}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {disabling
              ? 'Gantry will reject new sessions and delegation to this AI employee.'
              : 'Gantry will allow new sessions and delegation to this AI employee again.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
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
        {failed ? (
          <p className="m-0 text-sm text-danger" role="alert">
            Availability could not be updated. Try again.
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button disabled={pending} variant="secondary">
              Cancel
            </Button>
          </AlertDialogCancel>
          <Button
            disabled={pending}
            variant={disabling ? 'destructive' : 'default'}
            onClick={onConfirm}
          >
            {pending
              ? 'Saving…'
              : `${disabling ? 'Disable' : 'Enable'} AI employee`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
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
