import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useRef, useState } from 'react';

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
import { invalidateAgentAccessViews } from '../../agents/agents-queries';
import { mcpServerQuery } from '../operations-queries';
import {
  mcpAttachmentLimit,
  mcpEligibleAgentsKey,
  McpEligibleAgentsPicker,
} from './mcp-eligible-agents-picker';

type AttachFeedback =
  | { kind: 'check'; message: string; failure: string }
  | { kind: 'retry'; message: string };

export function McpAgentAttachmentsDialog({
  children,
  onAttached,
  onCloseAutoFocus,
  onOpenChange,
  open,
  serverId,
}: {
  children?: ReactNode;
  onAttached: (count: number) => Promise<void>;
  onCloseAutoFocus?: (event: Event) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  serverId: string;
}) {
  const client = useQueryClient();
  const opener = useRef<HTMLElement | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<AttachFeedback>();
  const needsCheck = feedback?.kind === 'check';

  function close() {
    setSelected(new Set());
    setFeedback(undefined);
    onOpenChange(false);
  }

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else if (next.size < mcpAttachmentLimit) next.add(id);
      return next;
    });
  }

  async function refreshEmployees(ids: string[]) {
    await Promise.all([
      client.invalidateQueries({ queryKey: mcpEligibleAgentsKey(serverId) }),
      ...ids.map((id) => invalidateAgentAccessViews(client, id)),
    ]);
  }

  async function attached(count: number) {
    notify.success(`Added to ${count} employee${count === 1 ? '' : 's'}`);
    await onAttached(count);
    close();
  }

  async function checkAttachments(ids: string[], failure: string) {
    let remaining: string[];
    try {
      await client.cancelQueries({ queryKey: mcpServerQuery.queryKey });
      const inventory = await client.fetchQuery({
        ...mcpServerQuery,
        staleTime: 0,
        retry: false,
        networkMode: 'always',
      });
      const server = inventory.servers.find(({ id }) => id === serverId);
      if (!server) throw new Error('MCP server could not be loaded.');
      const present = new Set(server.bindings.map(({ agentId }) => agentId));
      remaining = ids.filter((id) => !present.has(id));
      await refreshEmployees(ids.filter((id) => present.has(id)));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setFeedback({
        kind: 'check',
        failure,
        message:
          'Attachment status could not be checked. Check your connection, then check attachments again.',
      });
      return;
    }
    if (remaining.length) {
      setSelected(new Set(remaining));
      setFeedback({ kind: 'retry', message: failure });
      return;
    }
    await attached(ids.length);
  }

  async function attach() {
    if (saving || selected.size === 0) return;
    setSaving(true);
    const ids = [...selected];
    try {
      if (needsCheck) {
        await checkAttachments(ids, feedback.failure);
        return;
      }
      setFeedback(undefined);
      let failure =
        'Some AI employees could not be attached. Select Retry to attach the remaining employees.';
      let count: number | undefined;
      let gone = false;
      try {
        const response = await browserFetch(
          `/ui/api/mcp-servers/${encodeURIComponent(serverId)}/agents`,
          {
            method: 'PUT',
            headers: {
              'content-type': 'application/json',
              ...browserCsrfHeader(),
            },
            body: JSON.stringify({ agentIds: ids }),
          },
          // A lost reply is rechecked below, so no "Can't reach Gantry" toast.
          { reportNetworkFailure: false },
        );
        const result = (await response.json()) as {
          attached?: number;
          error?: { message?: unknown };
        } | null;
        if (response.ok) {
          count = result?.attached;
        } else if (
          typeof result?.error?.message === 'string' &&
          result.error.message
        ) {
          failure = result.error.message;
          // The server was deleted: a recheck would close this page.
          gone = response.status === 404;
        }
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        // The sign-in note or toast already told the user; nothing to recheck.
        if (isReportedRequestError(error)) return;
      }
      if (gone) {
        setFeedback({ kind: 'retry', message: failure });
        return;
      }
      if (typeof count !== 'number') {
        await checkAttachments(ids, failure);
        return;
      }
      await refreshEmployees(ids);
      await attached(count);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !saving) close();
      }}
    >
      <DialogContent
        size="picker"
        className="h-dvh grid-rows-[auto_minmax(8rem,1fr)_auto] gap-0 p-0"
        onOpenAutoFocus={() => {
          opener.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
        }}
        onCloseAutoFocus={
          onCloseAutoFocus ??
          ((event) => {
            if (!opener.current?.isConnected) return;
            event.preventDefault();
            opener.current.focus();
          })
        }
      >
        <header className="grid gap-1 border-b border-border px-5 py-4 pr-12">
          <DialogTitle className="text-section">
            Attach AI employees
          </DialogTitle>
          <DialogDescription className="text-meta text-text-secondary">
            Choose the AI employees that can use this MCP source.
          </DialogDescription>
        </header>
        <div className="flex flex-col overflow-y-auto p-5">
          {children}
          {open ? (
            <McpEligibleAgentsPicker
              disabled={saving || needsCheck}
              onToggle={toggle}
              selected={selected}
              serverId={serverId}
            />
          ) : null}
        </div>
        <DialogFooter layout="full">
          {feedback ? (
            <p className="m-0 text-meta text-danger" role="alert">
              {feedback.message}
            </p>
          ) : null}
          <div>
            <DialogClose asChild>
              <Button disabled={saving} variant="secondary">
                Cancel
              </Button>
            </DialogClose>
            <Button
              disabled={saving || selected.size === 0}
              onClick={() => void attach()}
            >
              {saving
                ? 'Saving…'
                : needsCheck
                  ? 'Check attachments'
                  : feedback?.kind === 'retry'
                    ? 'Retry'
                    : `Attach ${selected.size} AI employee${selected.size === 1 ? '' : 's'}`}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
