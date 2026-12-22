import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useRef, useState } from 'react';

import {
  browserCsrfHeader,
  browserFetch,
} from '../../../lib/auth/browser-auth';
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
  | { kind: 'retry' | 'confirmed'; message: string };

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

  async function checkAttachments(ids: string[], failure: string) {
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
      const attached = new Set(server.bindings.map(({ agentId }) => agentId));
      const remaining = ids.filter((id) => !attached.has(id));
      await refreshEmployees(ids.filter((id) => attached.has(id)));
      setSelected(new Set(remaining));
      setFeedback(
        remaining.length
          ? { kind: 'retry', message: failure }
          : {
              kind: 'confirmed',
              message: 'The selected AI employees are attached.',
            },
      );
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setFeedback({
        kind: 'check',
        failure,
        message:
          'Attachment status could not be checked. Check your connection, then check attachments again.',
      });
    }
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
      await onAttached(count);
      close();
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
              onToggle={(id) => {
                if (feedback?.kind === 'confirmed') setFeedback(undefined);
                toggle(id);
              }}
              selected={selected}
              serverId={serverId}
            />
          ) : null}
        </div>
        <DialogFooter layout="full">
          {feedback ? (
            <p
              className={
                feedback.kind === 'confirmed'
                  ? 'm-0 text-meta text-text'
                  : 'm-0 text-meta text-danger'
              }
              role={feedback.kind === 'confirmed' ? 'status' : 'alert'}
            >
              {feedback.message}
            </p>
          ) : null}
          <div>
            <DialogClose asChild>
              <Button disabled={saving} variant="secondary">
                {feedback?.kind === 'confirmed' ? 'Close' : 'Cancel'}
              </Button>
            </DialogClose>
            {feedback?.kind !== 'confirmed' ? (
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
            ) : null}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
