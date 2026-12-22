import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowRight, PlugZap, SearchX, WifiOff } from 'lucide-react';
import { useRef, useState } from 'react';

import { PageContainer } from '../../../ui/compositions/page-container';
import {
  PageHeader,
  PageHeaderActions,
} from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { SelectField } from '../../../ui/compositions/select-field';
import { ConsoleSearch } from '../../../ui/compositions/console-search';
import { Button, buttonVariants } from '../../../ui/primitives/button';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '../../../ui/primitives/card';
import { mcpServerQuery, type McpServer } from '../operations-queries';
import { McpConnectionReceipt } from './mcp-connection-receipt';
import { ConnectMcpServerDialog } from './mcp-connect-server-dialog';
import { McpServerDetail } from './mcp-server-detail';
import { McpServerStatus, transportLabel } from './mcp-server-overview';

export function McpServersRoute() {
  const search = useSearch({ from: '/mcp-servers' });
  const navigate = useNavigate({ from: '/mcp-servers' });
  const query = useQuery(mcpServerQuery);
  const connectTrigger = useRef<HTMLButtonElement>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [replacement, setReplacement] = useState<McpServer>();
  const [receipt, setReceipt] = useState<{
    message: string;
    replacement?: McpServer;
  }>();

  const servers = query.data?.servers ?? [];
  const canManage = query.data?.role === 'administrator';
  const { q = '', status = 'all', tab = 'overview' } = search;
  const term = q.trim().toLowerCase();
  const visibleServers = servers.filter(
    (server) =>
      (status === 'all' || server.status === status) &&
      `${server.name} ${server.displayName ?? ''} ${server.transport} ${transportLabel(server)}`
        .toLowerCase()
        .includes(term),
  );
  const selected = servers.find((server) => server.id === search.server);

  return (
    <PageContainer>
      <PageHeader
        action={
          <PageHeaderActions>
            <SelectField
              size="compact"
              label="Status"
              onValueChange={(status) =>
                void navigate({
                  replace: true,
                  search: (previous) => ({ ...previous, status }),
                })
              }
              options={[
                { value: 'all', label: 'All servers' },
                { value: 'active', label: 'Active' },
                { value: 'disabled', label: 'Disabled' },
              ]}
              value={status}
            />
            {canManage ? (
              <Button
                className="pointer-coarse:min-h-11"
                onClick={() => setConnectOpen(true)}
                ref={connectTrigger}
              >
                Connect MCP server
              </Button>
            ) : null}
          </PageHeaderActions>
        }
        title="MCP servers"
        description="Outside tools your employees can connect to."
      />
      {receipt ? (
        <McpConnectionReceipt
          key={receipt.message}
          message={receipt.message}
          replacement={servers.find(
            (server) => server.id === receipt.replacement?.id,
          )}
          onDisabled={() =>
            setReceipt({
              message:
                'Old source disabled. The replacement remains connected.',
            })
          }
        />
      ) : null}

      <ConsoleSearch
        id="mcp-search"
        label="Search servers"
        onChange={(q) => {
          void navigate({
            replace: true,
            search: (previous) => ({ ...previous, q }),
          });
        }}
        placeholder="Name or transport"
        value={q}
      />

      {!query.data ? (
        query.fetchStatus === 'paused' ? (
          <PageState
            description="Go online to load your MCP servers."
            icon={<WifiOff />}
            kind="offline"
            title="You are offline"
          />
        ) : query.isError ? (
          <PageState
            action={<Button onClick={() => void query.refetch()}>Retry</Button>}
            description="Check your connection and try again."
            icon={<PlugZap />}
            kind="error"
            title="MCP servers could not be loaded"
          />
        ) : (
          <PageState
            description="Reading the connected MCP server inventory."
            icon={<PlugZap />}
            kind="loading"
            title="Loading MCP servers"
          />
        )
      ) : visibleServers.length ? (
        <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4 p-0">
          {visibleServers.map((server) => (
            <McpServerCard key={server.id} server={server} />
          ))}
        </ul>
      ) : (
        <PageState
          description={
            servers.length
              ? 'Try a different name, transport, or status filter.'
              : 'Connected MCP servers will appear here.'
          }
          icon={servers.length ? <SearchX /> : <PlugZap />}
          kind="empty"
          title={
            servers.length
              ? 'No MCP servers match these filters'
              : 'No MCP servers connected'
          }
        />
      )}

      {selected ? (
        <McpServerDetail
          canManage={canManage}
          key={selected.id}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!connectOpen) {
              (
                document.getElementById(`mcp-manage-${selected.id}`) ??
                document.getElementById('mcp-search')
              )?.focus();
            }
          }}
          onOpenChange={(open) => {
            if (!open) {
              void navigate({
                search: (previous) => ({
                  ...previous,
                  server: undefined,
                  tab: undefined,
                }),
              });
            }
          }}
          onDeleted={(name) => {
            setReceipt({ message: `${name} deleted.` });
            void navigate({
              search: (previous) => ({
                ...previous,
                server: undefined,
                tab: undefined,
              }),
            });
          }}
          onReplace={() => {
            setReplacement(selected);
            setConnectOpen(true);
          }}
          onTabChange={(tab) =>
            void navigate({
              resetScroll: false,
              search: (previous) => ({ ...previous, tab }),
            })
          }
          open={!connectOpen}
          server={selected}
          tab={tab}
        />
      ) : null}
      <ConnectMcpServerDialog
        key={`connect-${connectOpen ? (replacement?.id ?? 'new') : 'closed'}`}
        open={connectOpen}
        replacement={replacement}
        onConnected={(server) => {
          setConnectOpen(false);
          setReplacement(undefined);
          setReceipt({
            message: replacement
              ? `Replacement connected. ${replacement.displayName ?? replacement.name} remains ${replacement.status} and keeps its attachments.`
              : `${server.displayName ?? server.name} connected.`,
            replacement,
          });
          void navigate({ search: {} });
        }}
        onOpenChange={(open) => {
          setConnectOpen(open);
          if (!open) {
            setReplacement(undefined);
            if (!replacement)
              window.requestAnimationFrame(() =>
                connectTrigger.current?.focus(),
              );
          }
        }}
      />
    </PageContainer>
  );
}

function McpServerCard({ server }: { server: McpServer }) {
  const name = server.displayName ?? server.name;
  return (
    <li className="min-w-0">
      <Card className="h-full gap-2 rounded-panel bg-surface/65 dark:bg-surface-muted/90">
        <CardHeader className="flex flex-wrap items-center gap-2">
          <CardTitle className="min-w-0 text-ui wrap-anywhere">
            {name}
          </CardTitle>
          <McpServerStatus status={server.status} />
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-2">
          <dl className="m-0 grid gap-1 text-ui text-text-secondary">
            <div className="flex justify-between gap-2">
              <dt>Transport</dt>
              <dd className="m-0 text-right wrap-anywhere">
                {transportLabel(server)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Endpoint</dt>
              <dd className="m-0 text-right wrap-anywhere">
                {server.endpoint ?? server.args?.join(' ') ?? 'Not exposed'}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Risk</dt>
              <dd className="m-0 text-right capitalize">{server.riskClass}</dd>
            </div>
          </dl>
          <div className="mt-auto flex items-center justify-between gap-3">
            <span className="text-meta text-text-secondary">
              {server.createdSource === 'admin'
                ? 'Admin configured'
                : 'Requested by an AI employee'}
            </span>
            <Link
              aria-label={`Manage ${name}`}
              className={buttonVariants({
                className: 'px-1 pointer-coarse:min-h-11',
                size: 'sm',
                variant: 'link',
              })}
              from="/mcp-servers"
              id={`mcp-manage-${server.id}`}
              search={(previous) => ({
                ...previous,
                server: server.id,
                tab: 'overview',
              })}
              to="/mcp-servers"
            >
              Manage <ArrowRight aria-hidden="true" />
            </Link>
          </div>
        </CardContent>
      </Card>
    </li>
  );
}
