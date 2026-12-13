import {
  isValidSemanticCapabilityId,
  semanticCapabilityRule,
} from '../shared/semantic-capability-ids.js';
import { canonicalGantryToolRuleName } from '../shared/gantry-tool-facades.js';
import {
  completeShellActions,
  inspectShellAction,
} from '../domain/permission-deterministic-rails.js';
import { isPlainObject } from '../shared/object.js';
import {
  redactCredentials,
  SENSITIVE_KEY_PATTERN,
} from '../shared/sensitive-material.js';

const TOOL_INPUT_MAX_DEPTH = 2;
// request_access nests its tool list at target.tools[n], one level deeper than
// the default. Its input only describes a request that a human reviews in a
// separate card, so it may be inspected one level deeper instead of being
// treated as truncated (which forced a privileged hard-floor prompt).
const REQUEST_ACCESS_TOOL_INPUT_MAX_DEPTH = 3;

export function toolInputMaxDepthForTool(toolName: string): number {
  return /^(?:mcp__gantry__)?request_access$/.test(toolName)
    ? REQUEST_ACCESS_TOOL_INPUT_MAX_DEPTH
    : TOOL_INPUT_MAX_DEPTH;
}
const TOOL_INPUT_MAX_KEYS = 40;
const TOOL_INPUT_MAX_ARRAY_ENTRIES = 20;
const TOOL_INPUT_MAX_STRING_LENGTH = 500;

export const SENSITIVE_TOOL_INPUT_KEY_PATTERN = SENSITIVE_KEY_PATTERN;

export function redactSensitiveToolInputString(value: string): string {
  return redactCredentials(value, '[REDACTED]');
}

interface SanitizationState {
  alteredPaths: Set<string>;
  redactedPaths: Set<string>;
  // Content-REMOVAL paths (length/depth/entry/key truncation) — distinct from
  // redaction, which replaces a value in place. A path can be both redacted and
  // truncated, so this must be tracked independently, not derived by subtraction.
  truncatedPaths: Set<string>;
  maxStringLength: number;
  maxDepth: number;
}

function childPath(path: string, key: string | number): string {
  return path ? `${path}.${key}` : String(key);
}

function sanitizeValue(
  value: unknown,
  depth: number,
  path: string,
  state: SanitizationState,
): unknown {
  if (depth > state.maxDepth) {
    state.alteredPaths.add(path);
    state.truncatedPaths.add(path);
    return '[TRUNCATED_DEPTH]';
  }
  if (typeof value === 'string') {
    const redacted = redactSensitiveToolInputString(value);
    if (redacted !== value) {
      state.alteredPaths.add(path);
      state.redactedPaths.add(path);
    }
    if (redacted.length <= state.maxStringLength) return redacted;
    state.alteredPaths.add(path);
    state.truncatedPaths.add(path);
    return `${redacted.slice(0, state.maxStringLength)}...[truncated]`;
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    const kept = value
      .slice(0, TOOL_INPUT_MAX_ARRAY_ENTRIES)
      .map((entry, index) =>
        sanitizeValue(entry, depth + 1, childPath(path, index), state),
      );
    for (
      let index = TOOL_INPUT_MAX_ARRAY_ENTRIES;
      index < value.length;
      index += 1
    ) {
      state.alteredPaths.add(childPath(path, index));
      state.truncatedPaths.add(childPath(path, index));
    }
    return kept;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value);
    for (const key of keys.slice(0, TOOL_INPUT_MAX_KEYS)) {
      const entry = value[key];
      const entryPath = childPath(path, key);
      if (SENSITIVE_TOOL_INPUT_KEY_PATTERN.test(key)) {
        state.alteredPaths.add(entryPath);
        state.redactedPaths.add(entryPath);
        out[key] = '[REDACTED]';
        continue;
      }
      out[key] = sanitizeValue(entry, depth + 1, entryPath, state);
    }
    if (keys.length > TOOL_INPUT_MAX_KEYS) {
      out.__omitted_keys = 'more';
      for (const key of keys.slice(TOOL_INPUT_MAX_KEYS)) {
        state.alteredPaths.add(childPath(path, key));
        state.truncatedPaths.add(childPath(path, key));
      }
    }
    return out;
  }
  state.alteredPaths.add(path);
  return String(value);
}

export function sanitizeIpcToolInputForTool(
  toolName: string,
  value: unknown,
  maxStringLength = TOOL_INPUT_MAX_STRING_LENGTH,
): ReturnType<typeof sanitizeIpcToolInput> {
  const maxDepth = toolInputMaxDepthForTool(toolName);
  return sanitizeIpcToolInput(value, maxStringLength, maxDepth);
}

export function sanitizeIpcToolInput(
  value: unknown,
  maxStringLength = TOOL_INPUT_MAX_STRING_LENGTH,
  maxDepth = TOOL_INPUT_MAX_DEPTH,
): {
  toolInput?: Record<string, unknown>;
  altered: boolean;
  alteredPaths: string[];
  redactedPaths: string[];
  truncatedPaths: string[];
} {
  if (!isPlainObject(value)) {
    const alteredPaths = value === undefined ? [] : ['$'];
    return {
      altered: alteredPaths.length > 0,
      alteredPaths,
      redactedPaths: [],
      truncatedPaths: alteredPaths,
    };
  }
  const state: SanitizationState = {
    alteredPaths: new Set(),
    redactedPaths: new Set(),
    truncatedPaths: new Set(),
    maxStringLength,
    maxDepth,
  };
  const toolInput = sanitizeValue(value, 0, '', state) as Record<
    string,
    unknown
  >;
  const alteredPaths = [...state.alteredPaths];
  const redactedPaths = [...state.redactedPaths];
  return {
    toolInput,
    altered: alteredPaths.length > 0,
    alteredPaths,
    redactedPaths,
    // Only genuine content-removal paths — a redact-only path is NOT truncated,
    // and a path that is both redacted and truncated still counts as truncated.
    truncatedPaths: [...state.truncatedPaths],
  };
}

export const PERMISSION_CLASSIFIER_MAX_STRING_LENGTH = 16_000;
export function permissionInputViews(
  toolName: string,
  decisionToolInput: unknown,
) {
  const shell =
    (toolName === 'Bash' || toolName === 'RunCommand') &&
    isPlainObject(decisionToolInput)
      ? decisionToolInput
      : undefined;
  const command = shell?.command ?? shell?.cmd;
  // Check the original command before shortening either view.
  const full =
    shell &&
    typeof command === 'string' &&
    command.length > TOOL_INPUT_MAX_STRING_LENGTH
      ? inspectShellAction(shell)
      : undefined;
  const {
    toolInput,
    altered: toolInputSanitized,
    alteredPaths: toolInputSanitizedPaths,
  } = sanitizeIpcToolInputForTool(toolName, decisionToolInput);
  const {
    toolInput: classifierToolInput,
    redactedPaths: toolInputRedactedPaths,
    truncatedPaths: toolInputTruncatedPaths,
  } = sanitizeIpcToolInputForTool(
    toolName,
    decisionToolInput,
    PERMISSION_CLASSIFIER_MAX_STRING_LENGTH,
  );

  if (
    full &&
    classifierToolInput &&
    !toolInputRedactedPaths.some((path) => path === 'command' || path === 'cmd')
  ) {
    // A shortened classifier view cannot prove read-only access. A display-only
    // cut still leaves the complete command available for normal path checks.
    completeShellActions.set(
      classifierToolInput,
      JSON.stringify(command).length > PERMISSION_CLASSIFIER_MAX_STRING_LENGTH
        ? { decision: full.decision, summary: full.summary }
        : full,
    );
  }
  return {
    ...(toolInput ? { toolInput } : {}),
    ...(toolInputSanitized ? { toolInputSanitized: true } : {}),
    ...(toolInputSanitizedPaths.length > 0 ? { toolInputSanitizedPaths } : {}),
    ...(classifierToolInput ? { classifierToolInput } : {}),
    ...(toolInputRedactedPaths.length > 0 ? { toolInputRedactedPaths } : {}),
    ...(toolInputTruncatedPaths.length > 0 ? { toolInputTruncatedPaths } : {}),
  };
}

// Resolve before shortening either view. The proxy itself must never become
// the subject of a grant, a classifier verdict or an invocation binding.
export function permissionTarget(name: string, args: unknown) {
  const canonical = canonicalGantryToolRuleName(name);
  if (canonical === 'mcp_call_tool') {
    if (
      !isPlainObject(args) ||
      typeof args.serverName !== 'string' ||
      !args.serverName.trim() ||
      args.serverName.includes('__') ||
      args.serverName.trim().toLowerCase() === 'gantry' ||
      typeof args.toolName !== 'string' ||
      !args.toolName.trim() ||
      (args.arguments !== undefined && !isPlainObject(args.arguments))
    ) {
      throw new Error(
        'Specify a connected MCP server, a tool and its arguments.',
      );
    }
    return {
      name: `mcp__${args.serverName}__${args.toolName}`,
      args: args.arguments ?? {},
    };
  }
  if (canonical === 'capability_run') {
    if (
      !isPlainObject(args) ||
      typeof args.capabilityId !== 'string' ||
      !isValidSemanticCapabilityId(args.capabilityId)
    ) {
      throw new Error('Specify a valid capability ID.');
    }
    return { name: semanticCapabilityRule(args.capabilityId), args };
  }
  return undefined;
}
