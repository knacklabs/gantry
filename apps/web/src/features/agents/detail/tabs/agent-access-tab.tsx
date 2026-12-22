import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Badge } from '../../../../ui/primitives/badge';
import { Button } from '../../../../ui/primitives/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../../../ui/primitives/dialog';
import {
  agentCapabilitiesQuery,
  agentSourcesQuery,
  agentWorkflowMapQuery,
  type AgentDirectoryItem,
} from '../../agents-queries';
import { AgentSetupManager } from '../../components/agent-setup-manager';
import { AgentDetailReadState } from '../agent-detail-read-state';
import { InfoCard } from '../agent-detail-shared';

export function AgentAccessTab({ agent }: { agent: AgentDirectoryItem }) {
  const [editor, setEditor] = useState<'sources' | 'capabilities' | null>(null);
  const queryClient = useQueryClient();
  const sources = useQuery(agentSourcesQuery(agent.id));
  const capabilities = useQuery(agentCapabilitiesQuery(agent.id));
  const sourceItems = sources.data?.sources.sources;
  const sourceRows = sourceItems
    ? [
        ...sourceItems.skills.map((item) => ({
          id: `skill:${item.id}`,
          label: item.name ?? item.id,
          kind: 'Skill',
          status: item.status ?? 'disabled',
        })),
        ...sourceItems.mcpServers.map((item) => ({
          id: `mcp:${item.id}`,
          label: item.name ?? item.id,
          kind: 'MCP server',
          status: item.status ?? 'disabled',
        })),
      ]
    : [];
  const allowed = capabilities.data?.capabilities.capabilities ?? [];
  return (
    <div className="grid gap-4 p-4 lg:grid-cols-2">
      <section className="rounded-lg border border-border bg-surface p-4">
        <h2 className="m-0 text-base font-medium">Connected</h2>
        <p className="mt-1 mb-4 text-sm text-text-secondary">
          Reviewed sources make tools visible. They do not grant authority by
          themselves.
        </p>
        {!sources.data ? (
          <AgentDetailReadState label="connected sources" query={sources} />
        ) : sourceRows.length ? (
          <ul className="m-0 max-h-52 list-none divide-y divide-border overflow-y-auto p-0">
            {sourceRows.map((source) => (
              <li
                className="flex min-h-10 items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                key={source.id}
              >
                <div className="min-w-0">
                  <p className="m-0 truncate text-sm font-medium">
                    {source.label}
                  </p>
                  <p className="m-0 text-xs text-text-secondary">
                    {source.kind}
                  </p>
                </div>
                <Badge
                  className="h-6 text-[10px]"
                  variant={
                    source.status === 'disabled' ? 'attention' : 'success'
                  }
                >
                  {source.status === 'installed'
                    ? 'Installed'
                    : source.status === 'active'
                      ? 'Active'
                      : 'Disabled'}
                </Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-sm text-text-secondary">
            No sources connected.
          </p>
        )}
        <Button
          className="mt-4"
          disabled={agent.status !== 'active'}
          variant="secondary"
          onClick={() => setEditor('sources')}
        >
          Edit sources
        </Button>
      </section>
      <InfoCard
        title="Capabilities"
        description="Tool capabilities this AI employee is allowed to use."
      >
        {capabilities.data ? (
          <SummaryList
            empty="No capabilities allowed."
            items={allowed.map(
              (item) =>
                capabilities.data.catalog.capabilities?.find(
                  (entry) =>
                    entry.id === item.id && entry.version === item.version,
                )?.label ?? item.id,
            )}
          />
        ) : (
          <AgentDetailReadState label="capabilities" query={capabilities} />
        )}
        <Button
          className="mt-4"
          disabled={agent.status !== 'active'}
          variant="secondary"
          onClick={() => setEditor('capabilities')}
        >
          Edit capabilities
        </Button>
      </InfoCard>
      <AgentAccessEditorDialog
        agent={agent}
        kind={editor}
        onOpenChange={(open) => !open && setEditor(null)}
        onSaved={async () => {
          await Promise.all([
            sources.refetch(),
            capabilities.refetch(),
            queryClient.invalidateQueries({
              queryKey: agentWorkflowMapQuery(agent.id).queryKey,
            }),
          ]);
          setEditor(null);
        }}
      />
    </div>
  );
}

function AgentAccessEditorDialog({
  agent,
  kind,
  onOpenChange,
  onSaved,
}: {
  agent: AgentDirectoryItem;
  kind: 'sources' | 'capabilities' | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const [saving, setSaving] = useState(false);
  const isSources = kind === 'sources';
  const formId = `agent-${kind ?? 'sources'}-edit-form`;
  const title = isSources ? 'Connect existing sources' : 'Allow capabilities';
  const description = isSources
    ? 'Optional · select reviewed skills and MCP servers. Sources expose inventory; they do not grant actions.'
    : 'Optional · choose durable actions for this AI employee. Risky use may still ask for approval.';
  return (
    <Dialog open={kind !== null} onOpenChange={onOpenChange}>
      <DialogContent
        size="editor"
        onOpenAutoFocus={() => {
          opener.current = document.activeElement as HTMLElement;
        }}
        onCloseAutoFocus={() => opener.current?.focus()}
        showCloseButton={false}
        className="grid-rows-[auto_minmax(5rem,1fr)_auto] gap-0 p-0"
      >
        <header className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="grid gap-1">
            <DialogTitle className="text-lg font-medium">{title}</DialogTitle>
            <DialogDescription className="text-xs text-text-secondary">
              {description}
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button
              aria-label="Close access editor"
              size="icon-sm"
              variant="ghost"
            >
              <X size={16} aria-hidden="true" />
            </Button>
          </DialogClose>
        </header>
        <div className="min-h-0 overflow-y-auto p-5">
          {kind ? (
            <AgentSetupManager
              agentId={agent.id}
              agentName={agent.name}
              formId={formId}
              kind={kind}
              onSaved={() => void onSaved()}
              onSavingChange={setSaving}
            />
          ) : null}
        </div>
        <DialogFooter layout="full">
          <p className="m-0 text-xs text-text-secondary">
            {isSources
              ? 'Sources become available on the next run.'
              : 'Saved capabilities are durable AI employee authority.'}
          </p>
          <div>
            <DialogClose asChild>
              <Button disabled={saving} variant="secondary">
                Cancel
              </Button>
            </DialogClose>
            <Button disabled={saving} form={formId} type="submit">
              {saving
                ? 'Saving…'
                : `Save ${isSources ? 'sources' : 'capabilities'}`}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SummaryList({ empty, items }: { empty: string; items: string[] }) {
  return items.length ? (
    <ul className="m-0 grid max-h-40 list-none gap-2 overflow-auto p-0">
      {items.map((item) => (
        <li
          className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          key={item}
        >
          {item}
        </li>
      ))}
    </ul>
  ) : (
    <p className="m-0 text-sm text-text-secondary">{empty}</p>
  );
}
