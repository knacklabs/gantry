import { type ReactNode, useRef, useState } from 'react';

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../../ui/primitives/alert-dialog';
import { ConfirmDialog } from '../../../ui/compositions/confirm-dialog';
import { notify } from '../../../ui/compositions/notify';
import { Badge } from '../../../ui/primitives/badge';
import { Button } from '../../../ui/primitives/button';
import { TabsContent } from '../../../ui/primitives/tabs';
import { type McpServer } from '../operations-queries';
import { McpAllowedToolsSection } from './mcp-allowed-tools-editor';

export function McpServerOverview({
  canManage,
  error,
  feedback,
  onClearError,
  onDeleted,
  onReplace,
  onRequest,
  server,
}: {
  canManage: boolean;
  error?: string;
  feedback: ReactNode;
  onClearError: () => void;
  onDeleted: () => void;
  onReplace: () => void;
  onRequest: (
    path: string,
    method: 'POST' | 'DELETE',
  ) => Promise<string | false | undefined>;
  server: McpServer;
}) {
  const [confirmation, setConfirmation] = useState<'disable' | 'reconnect'>();
  const [pending, setPending] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const statusAction = useRef<HTMLButtonElement>(null);
  const name = server.displayName ?? server.name;
  const active = server.status === 'active';
  const actionLabel = active ? 'Disable server' : 'Revalidate & reconnect';
  const disabling = confirmation === 'disable';

  async function manage(action: 'test' | 'disable' | 'reconnect') {
    setPending(true);
    try {
      const result = await onRequest(
        `/ui/api/mcp-servers/${encodeURIComponent(server.id)}/${action}`,
        'POST',
      );
      if (result === false) return;
      setConfirmation(undefined);
      if (action === 'reconnect') {
        notify.success(`${name} reconnected`, {
          description: 'You can attach AI employees again.',
        });
      } else {
        notify.success(
          action === 'disable'
            ? `${name} disabled`
            : result || 'Validation completed',
        );
      }
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    setPending(true);
    try {
      const result = await onRequest(
        `/ui/api/mcp-servers/${encodeURIComponent(server.id)}`,
        'DELETE',
      );
      if (result === false) return;
      setDeleteOpen(false);
      onDeleted();
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <TabsContent className="grid gap-4 p-5 pt-8" value="overview">
        <dl className="m-0 grid gap-3 sm:grid-cols-2">
          <Detail label="Transport" value={transportLabel(server)} />
          <Detail label="Risk" value={server.riskClass} />
          <Detail
            label="Endpoint"
            value={server.endpoint ?? server.args?.join(' ') ?? 'Not exposed'}
          />
          <Detail
            label="Network destinations"
            value={server.networkHosts.join(', ') || 'None declared'}
          />
        </dl>
        <McpAllowedToolsSection canEdit={canManage && active} server={server} />
        {server.credentialRefs.length ? (
          <Definition
            label="Credential mappings"
            value={server.credentialRefs
              .map((ref) => `${ref.name} → ${ref.target}:${ref.key}`)
              .join(', ')}
          />
        ) : null}
        {confirmation || deleteOpen ? null : feedback}
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            {active ? (
              <Button
                className="pointer-coarse:min-h-11"
                disabled={pending}
                onClick={() => void manage('test')}
                size="sm"
                variant="secondary"
              >
                {pending && !confirmation
                  ? 'Validating…'
                  : 'Validate configuration'}
              </Button>
            ) : null}
            <Button
              className="pointer-coarse:min-h-11"
              disabled={pending}
              onClick={onReplace}
              size="sm"
              variant="secondary"
            >
              Replace configuration
            </Button>
            <Button
              className="pointer-coarse:min-h-11"
              disabled={pending}
              onClick={() => {
                onClearError();
                setConfirmation(active ? 'disable' : 'reconnect');
              }}
              ref={statusAction}
              size="sm"
              variant="secondary"
            >
              {actionLabel}
            </Button>
            <Button
              className="pointer-coarse:min-h-11"
              disabled={pending}
              onClick={() => {
                onClearError();
                setDeleteOpen(true);
              }}
              size="sm"
              variant="destructive"
            >
              Delete server
            </Button>
          </div>
        ) : null}
      </TabsContent>
      <AlertDialog
        onOpenChange={(next) => {
          if (!next && !pending) setConfirmation(undefined);
        }}
        open={Boolean(confirmation)}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            statusAction.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {disabling ? 'Disable MCP server?' : 'Revalidate and reconnect?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {disabling
                ? 'This stops AI employees from using this source in future runs. Reconnect it to attach AI employees again.'
                : `Gantry will recheck the saved configuration for ${name}. Reconnect it, then attach the AI employees who need it again.`}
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
              onClick={() => confirmation && void manage(confirmation)}
              variant={disabling ? 'destructive' : 'default'}
            >
              {disabling
                ? pending
                  ? 'Disabling…'
                  : 'Disable server'
                : pending
                  ? 'Reconnecting…'
                  : 'Reconnect source'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <ConfirmDialog
        confirmLabel={pending ? 'Deleting…' : 'Delete server'}
        description={`${losingEmployees(server)} This cannot be undone.`}
        error={deleteOpen ? error : undefined}
        eyebrow="Tool server"
        onConfirm={() => void remove()}
        onOpenChange={(next) => {
          if (!pending) setDeleteOpen(next);
        }}
        open={deleteOpen}
        pending={pending}
        size="default"
        title={`Delete ${name}?`}
        variant="destructive"
      />
    </>
  );
}

/** "Donna and Ravi will lose these tools." */
function losingEmployees(server: McpServer) {
  const names = server.bindings.map((binding) => binding.name);
  if (names.length === 0) return 'No employees use this server.';
  return `${new Intl.ListFormat('en').format(names)} will lose these tools.`;
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-meta font-medium text-text-secondary">{label}</dt>
      <dd className="m-0 text-ui wrap-anywhere text-text">{value}</dd>
    </div>
  );
}

function Definition({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="mt-0 mb-1 text-meta font-medium text-text">{label}</p>
      <p className="m-0 text-meta wrap-anywhere text-text-secondary">{value}</p>
    </div>
  );
}

export function transportLabel(server: McpServer) {
  return server.transport === 'stdio_template'
    ? `Local process${server.templateId ? ` · ${server.templateId}` : ''}`
    : server.transport.toUpperCase();
}

export function McpServerStatus({ status }: { status: McpServer['status'] }) {
  return status === 'active' ? (
    <Badge className="text-text" variant="success">
      <span
        aria-hidden="true"
        className="size-1.5 rounded-full bg-status-success"
      />
      Active
    </Badge>
  ) : (
    <Badge variant="neutral">Disabled</Badge>
  );
}
