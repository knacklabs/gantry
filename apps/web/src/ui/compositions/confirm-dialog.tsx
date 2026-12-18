import { useRef, type ComponentProps, type ReactNode } from 'react';

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../primitives/alert-dialog';
import { Button } from '../primitives/button';

export function ConfirmDialog({
  eyebrow,
  title,
  description,
  children,
  error,
  confirmLabel,
  variant,
  open,
  pending,
  onConfirm,
  onOpenChange,
  size = 'wide',
}: {
  eyebrow: string;
  title: string;
  description: string;
  children?: ReactNode;
  error?: string;
  confirmLabel: string;
  variant: ComponentProps<typeof Button>['variant'];
  open: boolean;
  pending: boolean;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  size?: ComponentProps<typeof AlertDialogContent>['size'];
}) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        size={size}
        onEscapeKeyDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onOpenAutoFocus={() => {
          opener.current = document.activeElement as HTMLElement;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener.current?.focus();
        }}
      >
        <AlertDialogHeader className="items-start text-left">
          <p className="m-0 font-mono text-xs font-medium tracking-[0.14em] text-text-secondary">
            {eyebrow}
          </p>
          <AlertDialogTitle className="text-2xl font-medium">
            {title}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-text-secondary">
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        {error ? (
          <p className="m-0 text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button disabled={pending} variant="secondary">
              Cancel
            </Button>
          </AlertDialogCancel>
          <Button
            className="data-[variant=destructive]:text-[color-mix(in_srgb,var(--danger)_75%,var(--text))]"
            disabled={pending}
            variant={variant}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
