import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';

import { Button } from '../../../ui/primitives/button';
import { invalidateAgentAccessViews } from '../../agents/agents-queries';
import { allowedToolPatternsFor } from '../mcp-tool-selection';
import {
  type McpServer,
  type McpToolDiscovery,
  mcpServerQuery,
  mcpServerToolsQuery,
  saveMcpServerAllowedTools,
} from '../operations-queries';
import { McpToolChecklist, McpTypedToolNames } from './mcp-tool-checklist';

const NO_LIST_REASON: Record<
  Exclude<McpToolDiscovery['status'], 'listed'>,
  string
> = {
  needs_login:
    'This server needs a login. Attach an AI employee that has the login to see its tools, or type the tool names.',
  local_process:
    'Gantry cannot start a local-process server to list its tools. Type the tool names.',
  unreachable:
    'Gantry could not reach this server to list its tools. Check that it is running, or type the tool names.',
};

/** The "Allowed tools" section on a tool server's Overview tab. */
export function McpAllowedToolsSection({
  canEdit,
  server,
}: {
  canEdit: boolean;
  server: McpServer;
}) {
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string>();
  const active = server.status === 'active';
  return (
    <section aria-labelledby="mcp-allowed-tools" className="grid gap-2">
      <div className="flex items-center justify-between gap-3">
        <h3
          className="m-0 text-meta font-medium text-text"
          id="mcp-allowed-tools"
        >
          Allowed tools
        </h3>
        {canEdit && active && !editing ? (
          <Button
            className="pointer-coarse:min-h-11"
            onClick={() => {
              setNotice(undefined);
              setEditing(true);
            }}
            size="sm"
            variant="secondary"
          >
            Edit
          </Button>
        ) : null}
      </div>
      {editing ? (
        <McpAllowedToolsEditor
          onDone={(saved) => {
            setEditing(false);
            if (saved)
              setNotice(
                'Allowed tools saved. Attached AI employees can use them on their next run.',
              );
          }}
          server={server}
        />
      ) : server.allowedToolPatterns.length ? (
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {server.allowedToolPatterns.map((name) => (
            <li
              className="rounded-md border border-border bg-surface-muted px-2 py-0.5 font-mono text-meta text-text"
              key={name}
            >
              {name}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-meta text-text-secondary">
          No tools allowed yet. Choose tools so employees can use this server.
        </p>
      )}
      {canEdit && !active ? (
        <p className="m-0 text-meta text-text-secondary">
          Turn the server back on to change its tools.
        </p>
      ) : null}
      {notice ? (
        <p className="m-0 text-meta text-text" role="status">
          {notice}
        </p>
      ) : null}
    </section>
  );
}

function McpAllowedToolsEditor({
  onDone,
  server,
}: {
  onDone: (saved: boolean) => void;
  server: McpServer;
}) {
  const client = useQueryClient();
  const discovery = useQuery(mcpServerToolsQuery(server.id));
  const listed =
    discovery.data?.status === 'listed' ? discovery.data.tools : [];
  const listedNames = new Set(listed.map((tool) => tool.name));
  const [checked, setChecked] = useState<string[]>();
  const [typed, setTyped] = useState<string>();
  // Saved names the list shows become ticks; the rest stay typed.
  const selected =
    checked ??
    server.allowedToolPatterns.filter((name) => listedNames.has(name));
  const typedValue =
    typed ??
    // Without a tool list every saved name stays typed, so Save keeps them.
    server.allowedToolPatterns
      .filter((name) => !listedNames.has(name))
      .join('\n');
  const save = useMutation({
    mutationFn: () =>
      saveMcpServerAllowedTools(
        server.id,
        allowedToolPatternsFor({ checked: selected, typed: typedValue }),
      ),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: mcpServerQuery.queryKey }),
        ...server.bindings.map(({ agentId }) =>
          invalidateAgentAccessViews(client, agentId),
        ),
      ]);
      onDone(true);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate();
  }

  if (discovery.isPending)
    return (
      <p className="m-0 text-meta text-text-secondary" role="status">
        Asking the server for its tools…
      </p>
    );
  const reason = discovery.isError
    ? discovery.error.message
    : discovery.data.status === 'listed'
      ? undefined
      : NO_LIST_REASON[discovery.data.status];
  return (
    <form className="grid gap-3" onSubmit={submit}>
      {listed.length ? (
        <McpToolChecklist
          disabled={save.isPending}
          onChange={setChecked}
          selected={selected}
          tools={listed}
          truncated={discovery.data?.truncated ?? false}
        />
      ) : discovery.data?.status === 'listed' ? (
        <p className="m-0 text-meta text-text-secondary">
          The server lists no tools.
        </p>
      ) : null}
      {reason ? (
        <p className="m-0 text-meta text-text-secondary">{reason}</p>
      ) : null}
      <McpTypedToolNames
        disabled={save.isPending}
        onChange={setTyped}
        value={typedValue}
      />
      {save.isError ? (
        <p className="m-0 text-meta text-danger" role="alert">
          {save.error.message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          className="pointer-coarse:min-h-11"
          disabled={save.isPending}
          size="sm"
          type="submit"
        >
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button
          className="pointer-coarse:min-h-11"
          disabled={save.isPending}
          onClick={() => onDone(false)}
          size="sm"
          type="button"
          variant="secondary"
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
