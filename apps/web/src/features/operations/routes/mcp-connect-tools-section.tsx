import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { Button } from '../../../ui/primitives/button';
import { Spinner } from '../../../ui/primitives/spinner';
import {
  allowedToolPatternsFor,
  isSelectableToolName,
} from '../mcp-tool-selection';
import {
  type McpToolDiscovery,
  type McpToolPreviewInput,
  mcpToolPreviewQuery,
} from '../operations-queries';
import { McpToolChecklist, McpTypedToolNames } from './mcp-tool-checklist';

const LIST_DELAY_MS = 500;

const NO_LIST_REASON: Record<
  Exclude<McpToolDiscovery['status'], 'listed'> | 'empty',
  string
> = {
  local_process:
    "Gantry cannot list a local-process server's tools before it runs. Type the tool names.",
  needs_login:
    'This server needs a login, so Gantry cannot list its tools before it is connected. Type the tool names, or connect now and choose them on the server page after you attach an employee.',
  unreachable:
    'Gantry could not reach this server to list its tools. Check the address, or type the tool names.',
  empty: 'This server lists no tools. Type tool names if you know them.',
};

type ToolsView =
  | { kind: 'no-address' }
  | { kind: 'listing' }
  | { kind: 'listed'; result: McpToolDiscovery }
  | { kind: 'fallback'; reason: string; retry?: () => void };

function listableUrl(value: string): string | undefined {
  const text = value.trim();
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  return url.protocol === 'http:' || url.protocol === 'https:'
    ? url.toString()
    : undefined;
}

function resultView(result: McpToolDiscovery, retry: () => void): ToolsView {
  if (result.status !== 'listed')
    return {
      kind: 'fallback',
      reason: NO_LIST_REASON[result.status],
      ...(result.status === 'unreachable' ? { retry } : {}),
    };
  return result.tools.length
    ? { kind: 'listed', result }
    : { kind: 'fallback', reason: NO_LIST_REASON.empty };
}

/**
 * The connect dialog's tool choice: lists the server's tools once the address
 * stops changing, checks every listed tool, and falls back to typed names.
 */
export function useConnectToolChoice({
  credentialRefs,
  initialTyped,
  kind,
  open,
  transport,
  url,
}: {
  credentialRefs: McpToolPreviewInput['credentialRefs'];
  initialTyped: string;
  kind: 'remote' | 'local';
  open: boolean;
  transport: McpToolPreviewInput['transport'];
  url: string;
}) {
  const address = kind === 'remote' ? listableUrl(url) : undefined;
  const input: McpToolPreviewInput = {
    transport,
    url: address ?? '',
    credentialRefs: credentialRefs.filter((ref) => ref.name && ref.key),
  };
  // Lists only once the address and logins stop changing.
  const inputKey = JSON.stringify(input);
  const [settledKey, setSettledKey] = useState(inputKey);
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(inputKey), LIST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [inputKey]);
  const settled = inputKey === settledKey;
  const query = useQuery({
    ...mcpToolPreviewQuery(input),
    enabled: open && Boolean(address) && settled,
  });
  const [picked, setPicked] = useState<{
    result: McpToolDiscovery;
    names: string[];
  }>();
  const [typed, setTyped] = useState(initialTyped);

  const view: ToolsView =
    kind === 'local'
      ? { kind: 'fallback', reason: NO_LIST_REASON.local_process }
      : !address
        ? { kind: 'no-address' }
        : !settled || query.isFetching
          ? { kind: 'listing' }
          : query.isError
            ? { kind: 'fallback', reason: query.error.message }
            : query.data
              ? resultView(query.data, () => void query.refetch())
              : { kind: 'listing' };
  const listed = view.kind === 'listed' ? view.result : undefined;
  const selected = !listed
    ? []
    : picked?.result === listed
      ? picked.names
      : listed.tools.map((tool) => tool.name).filter(isSelectableToolName);
  const showTyped = view.kind === 'fallback' || Boolean(listed?.truncated);

  return {
    view,
    listing: view.kind === 'listing',
    selected,
    setSelected: (names: string[]) =>
      listed && setPicked({ result: listed, names }),
    showTyped,
    typed,
    setTyped,
    allowedToolPatterns: () =>
      allowedToolPatternsFor({
        checked: selected,
        typed: showTyped ? typed : '',
      }),
  };
}

/** The "Tools" part of the connect and Replace dialog. */
export function McpConnectToolsSection({
  choice,
  disabled,
}: {
  choice: ReturnType<typeof useConnectToolChoice>;
  disabled: boolean;
}) {
  const { view } = choice;
  return (
    <fieldset className="m-0 grid min-w-0 gap-2 border-0 p-0">
      <legend className="mb-1.5 p-0 text-xs font-medium text-text">
        Tools
      </legend>
      <div aria-live="polite" className="grid gap-2">
        {view.kind === 'no-address' ? (
          <p className="m-0 text-xs leading-5 text-text-muted">
            Gantry lists the server&apos;s tools after you enter its address.
          </p>
        ) : null}
        {view.kind === 'listing' ? (
          <p className="m-0 flex items-center gap-2 text-meta text-text-secondary">
            <Spinner aria-hidden="true" role="presentation" />
            Listing tools…
          </p>
        ) : null}
        {view.kind === 'fallback' ? (
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="m-0 min-w-0 flex-1 text-meta text-text-secondary">
              {view.reason}
            </p>
            {view.retry ? (
              <Button
                className="pointer-coarse:min-h-11"
                disabled={disabled}
                onClick={view.retry}
                size="sm"
                type="button"
                variant="secondary"
              >
                Try again
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {view.kind === 'listed' ? (
        <McpToolChecklist
          disabled={disabled}
          onChange={choice.setSelected}
          selected={choice.selected}
          tools={view.result.tools}
          truncated={view.result.truncated}
        />
      ) : null}
      {choice.showTyped ? (
        <McpTypedToolNames
          disabled={disabled}
          onChange={choice.setTyped}
          value={choice.typed}
        />
      ) : null}
    </fieldset>
  );
}
