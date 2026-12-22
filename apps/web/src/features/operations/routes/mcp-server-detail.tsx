import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { PackageCheck } from 'lucide-react';
import { useRef, useState } from 'react';

import {
  browserCsrfHeader,
  browserFetch,
} from '../../../lib/auth/browser-auth';
import { PageState } from '../../../ui/compositions/page-state';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../../ui/primitives/dialog';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../../../ui/primitives/tabs';
import { invalidateAgentAccessViews } from '../../agents/agents-queries';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import { mcpServerQuery, type McpServer } from '../operations-queries';
import type { McpTab } from '../operations-search';
import { McpAgentAttachmentsDialog } from './mcp-agent-attachments-dialog';
import { mcpEligibleAgentsKey } from './mcp-eligible-agents-picker';
import { McpServerOverview, McpServerStatus } from './mcp-server-overview';

type BrowserResponse = { error?: { message?: string }; message?: string };

export function McpServerDetail({
  canManage,
  onCloseAutoFocus,
  onDeleted,
  onOpenChange,
  onDuplicate,
  onTabChange,
  open,
  server,
  tab,
}: {
  canManage: boolean;
  onCloseAutoFocus: (event: Event) => void;
  onDeleted: (name: string) => void;
  onOpenChange: (open: boolean) => void;
  onDuplicate: () => void;
  onTabChange: (tab: McpTab) => void;
  open: boolean;
  server: McpServer;
  tab: McpTab;
}) {
  const client = useQueryClient();
  const agentsTab = useRef<HTMLButtonElement>(null);
  const detachButton = useRef<HTMLButtonElement>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [detaching, setDetaching] = useState(false);
  const [detachTarget, setDetachTarget] = useState<{
    id: string;
    name: string;
  }>();
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: mcpServerQuery.queryKey }),
      client.invalidateQueries({ queryKey: navigationSummaryQuery.queryKey }),
    ]);

  async function request(path: string, method: 'POST' | 'DELETE') {
    setError(undefined);
    setNotice(undefined);
    try {
      const response = await browserFetch(path, {
        method,
        headers: {
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
          ...browserCsrfHeader(),
        },
        ...(method === 'POST' ? { body: '{}' } : {}),
      });
      const data = (await response
        .json()
        .catch(() => null)) as BrowserResponse | null;
      if (!response.ok) {
        setError(
          data?.message ??
            data?.error?.message ??
            'The change could not be saved. Try again.',
        );
        return false;
      }
      await refresh();
      return data?.message;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setError(
        'The request could not reach Gantry. Check your connection and try again.',
      );
      return false;
    }
  }

  async function detach(id: string) {
    if (detaching) return;
    setDetaching(true);
    try {
      const result = await request(
        `/ui/api/mcp-servers/${encodeURIComponent(server.id)}/agents/${encodeURIComponent(id)}`,
        'DELETE',
      );
      if (result !== false) {
        await Promise.all([
          invalidateAgentAccessViews(client, id),
          client.invalidateQueries({
            queryKey: mcpEligibleAgentsKey(server.id),
          }),
        ]);
        setDetachTarget(undefined);
        setNotice('MCP source detached.');
      }
    } finally {
      setDetaching(false);
    }
  }

  function cancelDetach() {
    if (detaching) return;
    setDetachTarget(undefined);
    setError(undefined);
  }

  const name = server.displayName ?? server.name;
  const feedback = (
    <>
      {notice ? (
        <p className="m-0 text-sm text-text" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="m-0 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        size="detail"
        className="gap-0 p-0"
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          if (detachTarget) {
            event.preventDefault();
            cancelDetach();
          }
        }}
        onInteractOutside={(event) => {
          if (attachOpen || detachTarget) event.preventDefault();
        }}
      >
        <div className="grid gap-1 border-b border-border px-5 py-4 pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="text-ui wrap-anywhere">{name}</DialogTitle>
            <McpServerStatus status={server.status} />
          </div>
          <DialogDescription className="wrap-anywhere text-ui text-text-secondary">
            {server.description || 'No description provided.'}
          </DialogDescription>
        </div>
        <Tabs
          className="min-w-0 flex-col gap-0"
          onValueChange={(value) => onTabChange(value as McpTab)}
          value={tab}
        >
          <TabsList
            aria-label="MCP server details"
            className="h-auto max-w-full gap-1 border-b border-border px-3 py-2"
            variant="line"
          >
            <TabsTrigger
              className="min-h-10 px-2 text-ui text-text-secondary transition-colors data-[state=active]:border-b-text data-[state=active]:text-text pointer-coarse:min-h-11"
              value="overview"
            >
              Overview
            </TabsTrigger>
            <TabsTrigger
              className="min-h-10 px-2 text-ui text-text-secondary transition-colors data-[state=active]:border-b-text data-[state=active]:text-text pointer-coarse:min-h-11"
              ref={agentsTab}
              value="agents"
            >
              AI employees
              <span className="font-mono text-micro text-text-secondary">
                {server.bindings.length}
              </span>
            </TabsTrigger>
          </TabsList>
          <McpServerOverview
            canManage={canManage}
            feedback={feedback}
            error={error}
            onClearError={() => setError(undefined)}
            onDeleted={() => {
              for (const binding of server.bindings) {
                void invalidateAgentAccessViews(client, binding.agentId);
              }
              onDeleted(name);
            }}
            onNotice={setNotice}
            onDuplicate={onDuplicate}
            onRequest={request}
            server={server}
          />
          <TabsContent className="grid gap-4 p-5" value="agents">
            {detachTarget ? null : feedback}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="m-0 text-meta text-text-secondary">
                Attached AI employees can use permitted tools from this source.
              </p>
              {canManage && server.status === 'active' ? (
                <Button onClick={() => setAttachOpen(true)} size="sm">
                  Attach AI employees
                </Button>
              ) : null}
            </div>
            {server.bindings.length === 0 ? (
              <PageState
                description="No AI employees are attached to this MCP server."
                icon={<PackageCheck aria-hidden="true" />}
                kind="empty"
                title="No attached AI employees"
              />
            ) : (
              <ul className="m-0 grid max-h-64 list-none gap-2 overflow-y-auto p-0">
                {server.bindings.map(({ agentId: id, name }) => (
                  <li
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-muted px-3 py-2"
                    key={id}
                  >
                    <p className="m-0 min-w-0 wrap-anywhere text-ui font-medium">
                      {name}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        className="rounded-sm text-meta text-text underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                        params={{ agentId: id }}
                        search={{ tab: 'access' }}
                        to="/agents/$agentId"
                      >
                        Open AI employee access
                      </Link>
                      {canManage ? (
                        <Button
                          onClick={(event) => {
                            detachButton.current = event.currentTarget;
                            setError(undefined);
                            setDetachTarget({ id, name });
                          }}
                          size="sm"
                          variant="ghost"
                        >
                          Detach
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <McpAgentAttachmentsDialog
              open={attachOpen}
              onOpenChange={setAttachOpen}
              serverId={server.id}
              onAttached={async (count) => {
                await refresh();
                setNotice(
                  `MCP source attached to ${count} AI employee${count === 1 ? '' : 's'}. It becomes available on each AI employee’s next run.`,
                );
              }}
            />
            <AlertDialog
              onOpenChange={(open) => !open && cancelDetach()}
              open={Boolean(detachTarget)}
            >
              <AlertDialogContent
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  const target = detachButton.current?.isConnected
                    ? detachButton.current
                    : agentsTab.current;
                  target?.focus();
                }}
              >
                <AlertDialogHeader>
                  <AlertDialogTitle className="wrap-anywhere">
                    Detach {name} from {detachTarget?.name}?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes the source from future runs. Existing
                    capability policy is unchanged.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                {error ? (
                  <p className="m-0 text-meta text-danger" role="alert">
                    {error}
                  </p>
                ) : null}
                <AlertDialogFooter>
                  <AlertDialogCancel asChild>
                    <Button disabled={detaching} variant="secondary">
                      Cancel
                    </Button>
                  </AlertDialogCancel>
                  <Button
                    disabled={detaching}
                    onClick={() => detachTarget && void detach(detachTarget.id)}
                    variant="destructive"
                  >
                    {detaching ? 'Detaching…' : 'Detach source'}
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
