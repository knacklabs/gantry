import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import {
  browserCsrfHeader,
  browserFetch,
} from '../../../lib/auth/browser-auth';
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
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import { mcpServerQuery, type McpServer } from '../operations-queries';

export function McpConnectionReceipt({
  message,
  replacement,
  onDisabled,
}: {
  message: string;
  replacement?: McpServer;
  onDisabled: () => void;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const receipt = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => receipt.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, []);

  async function disableOldSource() {
    if (!replacement) return;
    setPending(true);
    setError(undefined);
    try {
      const response = await browserFetch(
        `/ui/api/mcp-servers/${encodeURIComponent(replacement.id)}/disable`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...browserCsrfHeader(),
          },
          body: '{}',
        },
      );
      if (!response.ok) throw new Error('Disable failed');
      await Promise.all([
        client.invalidateQueries({ queryKey: mcpServerQuery.queryKey }),
        client.invalidateQueries({ queryKey: navigationSummaryQuery.queryKey }),
      ]);
      setOpen(false);
      onDisabled();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setError(
        'The old source could not be disabled. Check your connection and try again.',
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-status-success-soft p-4">
      <p
        className="m-0 text-sm text-text"
        ref={receipt}
        role="status"
        tabIndex={-1}
      >
        {message}
      </p>
      {replacement?.status === 'active' ? (
        <Button
          onClick={() => setOpen(true)}
          ref={trigger}
          size="sm"
          variant="secondary"
        >
          Disable old source
        </Button>
      ) : null}
      <AlertDialog
        onOpenChange={(next) => {
          if (!pending) setOpen(next);
        }}
        open={open}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (trigger.current ?? receipt.current)?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Disable old MCP source?</AlertDialogTitle>
            <AlertDialogDescription>
              This stops AI employees from using{' '}
              {replacement?.displayName ?? replacement?.name} in future runs.
              The replacement stays connected.
            </AlertDialogDescription>
          </AlertDialogHeader>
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
              disabled={pending}
              onClick={() => void disableOldSource()}
              variant="destructive"
            >
              {pending ? 'Disabling…' : 'Disable old source'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
