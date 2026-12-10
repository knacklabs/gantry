import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';

import {
  browserCsrfHeader,
  browserFetch,
} from '../../../lib/auth/browser-auth';
import { Panel } from '../../../ui/compositions/panel';
import {
  AlertDialog,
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
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import { mcpServerQuery, type McpServer } from '../operations-queries';
import type { McpTab } from '../operations-search';
import { McpAgentAttachmentsDialog } from './mcp-agent-attachments-dialog';
import { McpServerOverview, McpServerStatus } from './mcp-server-overview';

type BrowserResponse = { error?: { message?: string }; message?: string };

export function McpServerDetail({
  canManage,
  onCloseAutoFocus,
  onOpenChange,
  onReplace,
  onTabChange,
  open,
  server,
  tab,
}: {
  canManage: boolean;
  onCloseAutoFocus: (event: Event) => void;
  onOpenChange: (open: boolean) => void;
  onReplace: () => void;
  onTabChange: (tab: McpTab) => void;
  open: boolean;
  server: McpServer;
  tab: McpTab;
}) {
  const client = useQueryClient();
  const [attachOpen, setAttachOpen] = useState(false);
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
    const result = await request(
      `/ui/api/mcp-servers/${encodeURIComponent(server.id)}/agents/${encodeURIComponent(id)}`,
      'DELETE',
    );
    if (result !== false) {
      setDetachTarget(undefined);
      setNotice('MCP source detached.');
    }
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
        className="flex max-h-[calc(100dvh-32px)] w-[calc(100%_-_2rem)] max-w-[760px] flex-col gap-0 overflow-y-auto p-0 sm:max-w-[760px]"
        onCloseAutoFocus={onCloseAutoFocus}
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
            onNotice={setNotice}
            onReplace={onReplace}
            onRequest={request}
            server={server}
          />
          <TabsContent className="grid gap-4 p-5" value="agents">
            {feedback}
            <Panel
              title="Attached AI employees"
              description="Connected sources make MCP tools visible. They do not grant authority to act."
              action={
                canManage && server.status === 'active' ? (
                  <Button onClick={() => setAttachOpen(true)} size="sm">
                    Attach AI employees
                  </Button>
                ) : null
              }
            >
              <div className="grid">
                <ul className="m-0 grid max-h-64 list-none divide-y divide-border overflow-y-auto p-0">
                  {server.bindings.map(({ agentId: id, name }) => (
                    <li
                      className="flex items-center justify-between gap-3 p-4"
                      key={id}
                    >
                      <div>
                        <p className="m-0 font-medium">{name}</p>
                        <p className="m-0 text-xs text-text-secondary">
                          Source attached
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Link
                          className="text-xs font-medium text-text underline-offset-4 hover:underline"
                          params={{ agentId: id }}
                          search={{ tab: 'access' }}
                          to="/agents/$agentId"
                        >
                          Open AI employee
                        </Link>
                        {canManage ? (
                          <Button
                            onClick={() => setDetachTarget({ id, name })}
                            size="sm"
                            variant="ghost"
                          >
                            Detach
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                  {server.bindings.length === 0 ? (
                    <li className="p-4 text-sm text-text-secondary">
                      No AI employees are attached to this MCP server.
                    </li>
                  ) : null}
                </ul>
              </div>
            </Panel>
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
              onOpenChange={(open) => !open && setDetachTarget(undefined)}
              open={Boolean(detachTarget)}
            >
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Detach {server.displayName ?? server.name} from{' '}
                    {detachTarget?.name}?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes the source from future runs. Existing
                    capability policy is unchanged.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <Button
                    onClick={() => setDetachTarget(undefined)}
                    variant="secondary"
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={() => detachTarget && void detach(detachTarget.id)}
                    variant="destructive"
                  >
                    Detach source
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
