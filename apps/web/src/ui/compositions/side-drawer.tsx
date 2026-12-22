import { useRef, type ReactElement, type ReactNode } from 'react';
import { X } from 'lucide-react';

import { Button } from '../primitives/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '../primitives/dialog';

/** Opens from `trigger`, or from `open` when the parent controls it. */
export function SideDrawer({
  trigger,
  open,
  onOpenChange,
  eyebrow,
  title,
  description,
  actions,
  closeLabel,
  children,
  footer,
}: {
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  eyebrow: string;
  title: string;
  description: string;
  actions?: ReactNode;
  closeLabel: string;
  children: ReactNode;
  /** Actions for the whole drawer, in a bar along its bottom edge. */
  footer?: ReactNode;
}) {
  // Without a trigger, Radix has nothing to refocus, so return focus to the opener.
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
      <DialogContent
        drawer
        onCloseAutoFocus={(event) => {
          if (trigger || !opener.current?.isConnected) return;
          event.preventDefault();
          opener.current.focus();
        }}
        onOpenAutoFocus={() => {
          if (trigger) return;
          opener.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
        }}
        showCloseButton={false}
        className="web-drawer top-0 right-0 left-auto flex h-dvh flex-col translate-x-0 translate-y-0 overflow-hidden rounded-none border-l border-border bg-surface p-0 shadow-popover"
      >
        <header className="flex items-start justify-between gap-4 border-b border-border px-5 py-4.75">
          <div className="grid gap-1">
            <span className="font-mono text-micro tracking-wider text-text-secondary">
              {eyebrow}
            </span>
            <DialogTitle className="text-[17px] text-text">{title}</DialogTitle>
            <DialogDescription className="text-ui text-text-secondary">
              {description}
            </DialogDescription>
          </div>
          <div className="flex shrink-0 gap-1">
            {actions}
            <DialogClose asChild>
              <Button aria-label={closeLabel} size="icon-sm" variant="ghost">
                <X aria-hidden="true" size={16} />
              </Button>
            </DialogClose>
          </div>
        </header>
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-y-auto p-5">
          {children}
        </div>
        {footer ? (
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3">
            {footer}
          </footer>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
