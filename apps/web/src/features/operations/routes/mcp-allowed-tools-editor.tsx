import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';

import { SearchField } from '../../../ui/compositions/search-field';
import { Button } from '../../../ui/primitives/button';
import { Checkbox } from '../../../ui/primitives/checkbox';
import {
  Field,
  FieldDescription,
  FieldLabel,
} from '../../../ui/primitives/field';
import { Textarea } from '../../../ui/primitives/textarea';
import { invalidateAgentAccessViews } from '../../agents/agents-queries';
import {
  type McpServer,
  type McpToolDiscovery,
  mcpServerQuery,
  mcpServerToolsQuery,
  saveMcpServerAllowedTools,
} from '../operations-queries';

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

/** A searchable checkbox list of a tool server's tools. */
export function McpToolChecklist({
  disabled,
  onChange,
  selected,
  tools,
}: {
  disabled?: boolean;
  onChange: (selected: string[]) => void;
  selected: readonly string[];
  tools: McpToolDiscovery['tools'];
}) {
  const searchId = useId();
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const visible = tools.filter(
    (tool) =>
      !query ||
      `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(query),
  );
  return (
    <div className="grid gap-2">
      <SearchField
        id={searchId}
        label="Search tools"
        onChange={setSearch}
        placeholder="Search tools"
        value={search}
      />
      {visible.length ? (
        <ul className="m-0 grid max-h-72 list-none overflow-y-auto rounded-lg border border-border p-0">
          {visible.map((tool) => (
            <li
              className="border-b border-border last:border-b-0"
              key={tool.name}
            >
              <label className="grid cursor-pointer grid-cols-[16px_minmax(0,1fr)] items-start gap-3 px-3 py-2.5 hover:bg-surface-muted">
                <Checkbox
                  checked={selected.includes(tool.name)}
                  className="mt-0.5"
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    onChange(
                      checked
                        ? [...selected, tool.name]
                        : selected.filter((name) => name !== tool.name),
                    )
                  }
                />
                <span className="grid min-w-0 gap-0.5">
                  <span className="font-mono text-meta wrap-anywhere text-text">
                    {tool.name}
                  </span>
                  {tool.description ? (
                    <span className="line-clamp-2 text-meta text-text-secondary">
                      {tool.description}
                    </span>
                  ) : null}
                </span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 rounded-lg bg-surface-muted p-3 text-meta text-text-secondary">
          No tools match this search.
        </p>
      )}
    </div>
  );
}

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
  return (
    <section aria-labelledby="mcp-allowed-tools" className="grid gap-2">
      <div className="flex items-center justify-between gap-3">
        <h3
          className="m-0 text-meta font-medium text-text"
          id="mcp-allowed-tools"
        >
          Allowed tools
        </h3>
        {canEdit && !editing ? (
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
  const typedId = useId();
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
      saveMcpServerAllowedTools(server.id, [
        ...new Set([
          ...selected,
          ...typedValue
            .split(/[\s,]+/)
            .map((name) => name.trim())
            .filter(Boolean),
        ]),
      ]),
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
        />
      ) : discovery.data?.status === 'listed' ? (
        <p className="m-0 text-meta text-text-secondary">
          The server lists no tools.
        </p>
      ) : null}
      {discovery.data?.truncated ? (
        <p className="m-0 text-meta text-text-secondary">
          The server has more tools than Gantry can show. Type any others below.
        </p>
      ) : null}
      <Field className="gap-1.5">
        <FieldLabel
          className="text-meta font-medium text-text"
          htmlFor={typedId}
        >
          Type tool names
        </FieldLabel>
        <Textarea
          aria-describedby={`${typedId}-hint`}
          className="min-h-16 font-mono text-meta"
          disabled={save.isPending}
          id={typedId}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="For example: get_record, list_*"
          value={typedValue}
        />
        <FieldDescription
          className="text-meta text-text-muted"
          id={`${typedId}-hint`}
        >
          {reason ?? 'Optional.'} Separate names with commas or new lines. End a
          name with * to allow every tool that starts with it.
        </FieldDescription>
      </Field>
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
