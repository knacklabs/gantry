import { useId, useState } from 'react';

import { SearchField } from '../../../ui/compositions/search-field';
import { Button } from '../../../ui/primitives/button';
import { Checkbox } from '../../../ui/primitives/checkbox';
import {
  Field,
  FieldDescription,
  FieldLabel,
} from '../../../ui/primitives/field';
import { Textarea } from '../../../ui/primitives/textarea';
import { isSelectableToolName } from '../mcp-tool-selection';
import type { McpToolDiscovery } from '../operations-queries';

const SEARCH_FROM = 11;

/**
 * A tool server's listed tools as checkboxes. The parent owns the selection,
 * so the connect dialog can check every tool and the server page can check
 * the saved ones.
 */
export function McpToolChecklist({
  disabled,
  onChange,
  selected,
  tools,
  truncated,
}: {
  disabled?: boolean;
  onChange: (selected: string[]) => void;
  selected: readonly string[];
  tools: McpToolDiscovery['tools'];
  truncated: boolean;
}) {
  const id = useId();
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const visible = tools.filter(
    (tool) =>
      !query ||
      `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(query),
  );
  const selectable = tools
    .map((tool) => tool.name)
    .filter(isSelectableToolName);
  return (
    <div className="grid gap-2">
      {tools.length >= SEARCH_FROM ? (
        <SearchField
          id={`${id}-search`}
          label="Search tools"
          onChange={setSearch}
          placeholder="Search tools"
          value={search}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 text-meta text-text-secondary tabular-nums">
          {selected.length} of {selectable.length} tools checked
        </p>
        <div className="flex gap-1">
          <Button
            className="pointer-coarse:min-h-11"
            disabled={disabled}
            onClick={() => onChange(selectable)}
            size="sm"
            type="button"
            variant="ghost"
          >
            Check all
          </Button>
          <Button
            className="pointer-coarse:min-h-11"
            disabled={disabled}
            onClick={() => onChange([])}
            size="sm"
            type="button"
            variant="ghost"
          >
            Clear
          </Button>
        </div>
      </div>
      {visible.length ? (
        <ul className="m-0 grid max-h-72 list-none overflow-y-auto rounded-lg border border-border p-0">
          {visible.map((tool, index) => {
            const rowId = `${id}-tool-${index}`;
            const allowed = isSelectableToolName(tool.name);
            const described = [
              tool.description ? `${rowId}-description` : '',
              allowed ? '' : `${rowId}-note`,
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <li
                className="border-b border-border last:border-b-0"
                key={tool.name}
              >
                <label
                  className="grid cursor-pointer grid-cols-[16px_minmax(0,1fr)] items-start gap-3 px-3 py-2.5 hover:bg-surface-muted has-disabled:cursor-not-allowed"
                  htmlFor={rowId}
                >
                  <Checkbox
                    aria-describedby={described || undefined}
                    aria-labelledby={`${rowId}-name`}
                    checked={allowed && selected.includes(tool.name)}
                    className="mt-0.5"
                    disabled={disabled || !allowed}
                    id={rowId}
                    onCheckedChange={(checked) =>
                      onChange(
                        checked
                          ? [...selected, tool.name]
                          : selected.filter((name) => name !== tool.name),
                      )
                    }
                  />
                  <span className="grid min-w-0 gap-0.5">
                    <span
                      className="font-mono text-meta wrap-anywhere text-text"
                      id={`${rowId}-name`}
                    >
                      {tool.name}
                    </span>
                    {tool.description ? (
                      <span
                        className="line-clamp-2 text-meta text-text-secondary"
                        id={`${rowId}-description`}
                      >
                        {tool.description}
                      </span>
                    ) : null}
                    {allowed ? null : (
                      <span
                        className="text-meta text-text-secondary"
                        id={`${rowId}-note`}
                      >
                        Gantry cannot allow this name because it has characters
                        tool names cannot use.
                      </span>
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="m-0 rounded-lg bg-surface-muted p-3 text-meta text-text-secondary">
          No tools match this search.
        </p>
      )}
      {truncated ? (
        <p className="m-0 text-meta text-text-secondary">
          This server lists more tools than Gantry can show. Type any others you
          need.
        </p>
      ) : null}
    </div>
  );
}

/** Free-text tool names, for tools the server cannot list. */
export function McpTypedToolNames({
  disabled,
  onChange,
  value,
}: {
  disabled?: boolean;
  onChange: (value: string) => void;
  value: string;
}) {
  const id = useId();
  return (
    <Field className="gap-1.5">
      <FieldLabel className="text-meta font-medium text-text" htmlFor={id}>
        Type tool names
      </FieldLabel>
      <Textarea
        aria-describedby={`${id}-hint`}
        className="min-h-16 font-mono text-meta"
        disabled={disabled}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        placeholder="For example: get_record, list_*"
        value={value}
      />
      <FieldDescription className="text-meta text-text-muted" id={`${id}-hint`}>
        Optional. Separate names with commas or new lines. End a name with * to
        allow every tool that starts with it.
      </FieldDescription>
    </Field>
  );
}
