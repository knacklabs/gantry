import permissionCredentialPathPattern from './permission-credential-path-pattern.json' with { type: 'json' };
import { decisionForMode } from './permission-decision.js';
import {
  RailSignal,
  type RailSignal as RailSignalValue,
} from './permission-lane.js';
import type {
  PermissionApprovalDecision,
  PermissionApprovalRequest,
  PermissionRiskCategory,
  PermissionRiskLevel,
} from './types.js';
import {
  evaluateAutoPermissionReadOnlyGate,
  type McpReadBinding,
} from '../shared/auto-permission-read-only-gate.js';
import {
  bashExecutableName,
  parseBashCommand,
  parseBashCommandForHardBoundaryAnalysis,
  type BashCommandLeaf,
} from '../shared/bash-command-parser.js';
import { outOfTrustedRootReason } from '../shared/permission-trusted-paths.js';
import { allProtectedPathMentions } from '../shared/tool-execution-protected-paths.js';

export interface PermissionDeterministicRailsInput {
  request: PermissionApprovalRequest;
  approvedCapabilityIds?: readonly string[];
  workspaceRoot?: string;
  trustedRoots?: readonly string[];
  reviewedMcpReadBindings?: readonly McpReadBinding[];
}

export type PermissionDeterministicRailDecision =
  | {
      railOutcome: 'ask';
      reason: string;
      railSignal: RailSignalValue;
      hardFloor?: true;
    }
  | (PermissionApprovalDecision & {
      railOutcome: 'allow' | 'deny';
    });

export interface PermissionDeterministicRailRisk {
  level: PermissionRiskLevel;
  category: PermissionRiskCategory;
}

const SHELL_TOOLS = new Set(['Bash', 'RunCommand']);
const GANTRY_INPUT_INDEPENDENT_BIRTHRIGHT_TOOLS = new Set([
  'ask_user_question',
  'render_status',
  'render_facts',
  'render_list',
  'render_table',
  'render_form',
  'render_media',
  'render_progress',
  'task_get',
  'task_list',
  'scheduler_list_jobs',
  'scheduler_list_runs',
  'scheduler_list_events',
  'scheduler_list_models',
  'scheduler_get_job',
  'scheduler_get_dead_letter',
  'scheduler_list_notification_targets',
  'scheduler_wait_for_events',
  'memory_search',
  'memory_review_pending',
  'brain_search',
  'brain_query',
  'continuity_summary',
  'mcp_list_tools',
  'mcp_search_tools',
  'mcp_describe_tool',
  'agent_profile_read',
]);
const GANTRY_INPUT_GATED_BIRTHRIGHT_TOOLS = new Set([
  'attachment_open',
  'send_message',
  'todo_update',
  'memory_save',
  'brain_write',
  'procedure_save',
  'task_cancel',
  'task_message',
  // Human-gated recovery proposals (0052 as amended by 0123, Ravi 2026-08-12:
  // system tools never need approval). These tools only create review
  // metadata — every effect requires an authenticated human decision — so
  // gating them deadlocks recovery: the CAPFIX-1 amendment card could never
  // be raised by the autonomous runs that need it. Input-gated: complete,
  // inspectable inputs pass; redacted/truncated inputs still fail closed.
  // They remain EXCLUDED from durable exact-tool grants (admin-mcp-tools).
  'request_access',
  'request_skill_install',
  'request_skill_proposal',
  'request_skill_dependency_install',
  'request_mcp_server',
]);
const GANTRY_INPUT_GATED_BIRTHRIGHT_FACTS: ReadonlyMap<
  string,
  (request: PermissionApprovalRequest) => boolean
> = new Map([
  [
    'attachment_open',
    (request) => request.attachmentOpenIds?.wellFormed === true,
  ],
]);
const DESTRUCTIVE_EXECUTABLE =
  /^(?:dd|mkfs(?:\..+)?|rm|rmdir|shred|truncate|unlink)$/;
const PRIVILEGED_EXECUTABLE =
  /^(?:chmod|chown|chgrp|doas|launchctl|pkexec|su|sudo|systemctl)$/;
const CREDENTIAL_PATH = new RegExp(
  permissionCredentialPathPattern.pattern,
  'i',
);

export function evaluatePermissionDeterministicRails(
  input: PermissionDeterministicRailsInput,
): PermissionDeterministicRailDecision | undefined {
  const { request } = input;
  const gantryTool = /^mcp__gantry__(.+)$/.exec(request.toolName);
  // INVARIANT (decision 0045): A/B tools are intentionally payload-independent.
  // They only display to, or read state for, the trusted user, who sees the real
  // execution input; engine redaction/truncation conceals nothing from that
  // audience. Gating them would reintroduce the ask_user_question deadlock.
  if (
    gantryTool !== null &&
    GANTRY_INPUT_INDEPENDENT_BIRTHRIGHT_TOOLS.has(gantryTool[1]!)
  ) {
    return allow(request, 'Agent self-surface birthright.', 'birthright');
  }
  const isInputGatedBirthrightTool =
    gantryTool !== null &&
    GANTRY_INPUT_GATED_BIRTHRIGHT_TOOLS.has(gantryTool[1]!);
  const inputGatedFact = gantryTool
    ? GANTRY_INPUT_GATED_BIRTHRIGHT_FACTS.get(gantryTool[1]!)
    : undefined;
  if (inputGatedFact) {
    return inputGatedFact(request)
      ? allow(request, 'Agent self-surface birthright.', 'birthright')
      : hardFloorAsk(
          'Displayed tool input is sanitized or redacted.',
          RailSignal.SecretPath,
        );
  }
  const complete =
    SHELL_TOOLS.has(request.toolName) && request.classifierToolInput
      ? completeShellActions.get(request.classifierToolInput)
      : undefined;
  if (
    complete &&
    !complete.strictLeaves &&
    request.toolInput &&
    !hasCommandPath(
      (request as { toolInputRedactedPaths?: string[] }).toolInputRedactedPaths,
    )
  ) {
    return complete.decision;
  }
  if (inputIsIncomplete(request)) {
    return hardFloorAsk(
      'Exact tool input is missing, redacted, or truncated.',
      RailSignal.Privileged,
    );
  }
  if (isInputGatedBirthrightTool && !hasRiskRelevantSanitization(request)) {
    return allow(request, 'Agent self-surface birthright.', 'birthright');
  }
  if (isInputGatedBirthrightTool) {
    return hardFloorAsk(
      'Displayed tool input is sanitized or redacted.',
      RailSignal.SecretPath,
    );
  }
  // Evaluate the 16K classifier view, not the 500-char display copy, so the
  // command we inspect matches the truncation signal inputIsIncomplete guards.
  const toolInput = request.classifierToolInput ?? request.toolInput;
  if (!toolInput)
    return ask('Exact tool input is missing.', RailSignal.Privileged);

  const readOnly = evaluateAutoPermissionReadOnlyGate({
    canonicalToolName: request.toolName,
    toolInput,
    approvedCapabilityIds: [...(input.approvedCapabilityIds ?? [])],
    workspaceRoot: input.workspaceRoot,
    reviewedMcpReadBindings: input.reviewedMcpReadBindings,
  });
  if (!SHELL_TOOLS.has(request.toolName)) {
    return readOnly.allowed ? allow(request, readOnly.reason) : undefined;
  }

  const { decision, strictLeaves } = complete ?? inspectShellAction(toolInput);
  if (decision || !strictLeaves) return decision;
  if (!readOnly.allowed) {
    const outside = outOfTrustedRootReason(
      strictLeaves,
      input.workspaceRoot,
      input.trustedRoots ?? [],
    );
    if (outside) {
      return (input.trustedRoots?.length ?? 0) > 0
        ? hardFloorAsk(outside, RailSignal.OutOfTrustedRoot)
        : ask(outside, RailSignal.OutOfTrustedRoot);
    }
  }
  return readOnly.allowed ? allow(request, readOnly.reason) : undefined;
}

// Only the host can associate a shortened view with its complete analysis.
// The raw command never becomes part of the display or durable request.
type ShellAnalysis = {
  decision?: PermissionDeterministicRailDecision;
  strictLeaves?: BashCommandLeaf[];
  summary?: string[];
};
export const completeShellActions = new WeakMap<object, ShellAnalysis>();

export function inspectShellAction(
  toolInput: Record<string, unknown>,
): ShellAnalysis {
  const command = commandText(toolInput);
  const malformed = () => ({
    decision: hardFloorAsk(
      'The command is missing or malformed. Check the command and try again.',
      RailSignal.Privileged,
    ),
  });
  if (!command || command.includes('\0')) return malformed();
  const strict = parseBashCommand(command);
  const parsed = strict.ok
    ? strict
    : parseBashCommandForHardBoundaryAnalysis(command);
  if (
    !parsed.ok &&
    /unmatched|dangling|not terminated|target missing|no executable/.test(
      parsed.reason,
    )
  )
    return malformed();
  // Relaxed and best-effort tokens can identify hazards, never prove safety.
  const rawLeaves = parsed.ok ? parsed.leaves : unmodeledLeaves(command);
  const leaves = rawLeaves.flatMap(withDelegatedCommands);
  if (leaves.some(isInterpreterString))
    return {
      decision: hardFloorAsk(
        'An interpreter string requires approval.',
        RailSignal.Privileged,
      ),
    };
  const protectedPath =
    containsProtectedPath(toolInput, command, leaves) ||
    leaves.some(
      ({ argv }) =>
        argv.length === 1 &&
        /^(env|printenv)$/.test(bashExecutableName(argv[0] ?? '')),
    );
  const download = downloadsAndRuns(leaves);
  const destructive = leaves.filter(isDestructiveLeaf);
  if (
    download ||
    destructive.length ||
    /\b(?:DROP\s+TABLE|TRUNCATE\s+TABLE|DELETE\s+FROM|ALTER\s+TABLE)\s+\w/i.test(
      command,
    )
  ) {
    const bounded =
      !protectedPath &&
      !download &&
      leaves.length === 1 &&
      destructive.length === 1 &&
      bashExecutableName(leaves[0]!.argv[0]!) === 'rm' &&
      leaves[0]!.argv.length === 2 &&
      !/^[-]|[*?]/.test(leaves[0]!.argv[1]!) &&
      !leaves[0]!.redirects.length;
    const reason = 'Destructive command requires approval.';
    return {
      decision: bounded
        ? ask(reason, RailSignal.Destructive)
        : hardFloorAsk(
            reason,
            protectedPath ? RailSignal.SecretPath : RailSignal.Destructive,
          ),
    };
  }
  if (protectedPath)
    return {
      decision: hardFloorAsk(
        'Command references a credential, secret, or protected path.',
        RailSignal.SecretPath,
      ),
    };
  if (leaves.some(isPrivilegedLeaf))
    return {
      decision: hardFloorAsk(
        'Privileged command requires approval.',
        RailSignal.Privileged,
      ),
    };
  if (leaves.some(uploadsLocalFile))
    return {
      decision: hardFloorAsk(
        'Network command uploads local file content.',
        RailSignal.Egress,
      ),
    };
  const summary = [
    ...new Set(
      rawLeaves.flatMap(({ argv, redirects }) => [
        ...argv.filter(
          (word, index) =>
            index === 0 || word.length <= 4096 || word.includes('/'),
        ),
        ...redirects.flatMap(({ target, heredoc }) => [
          target,
          ...(heredoc?.split(/\s+/).filter((word) => word.includes('/')) ?? []),
        ]),
      ]),
    ),
  ];
  const simple =
    strict.ok &&
    strict.leaves.length === 1 &&
    !strict.piped &&
    !strict.leaves[0]!.redirects.some((r) => r.heredoc !== undefined);
  return { summary, ...(simple ? { strictLeaves: strict.leaves } : {}) };
}

function unmodeledLeaves(command: string): BashCommandLeaf[] {
  let pipedFromPrevious = false;
  const parts = command.split(
    /((?<!\\);|&&?|\|\|?|\n|[()\x60]|\{(?!\})|(?<!\{)\})/,
  );
  return parts.flatMap((commandText, index) => {
    if (index % 2) {
      if (commandText !== '\n') pipedFromPrevious = commandText === '|';
      return [];
    }
    const argv = (commandText.match(/"[^"]*"|'[^']*'|[^\s<>]+/g) ?? []).map(
      (arg) => arg.replace(/["'\\]/g, ''),
    );
    const redirects = Array.from(
      commandText.matchAll(/(\d*>>?)\s*([^\s<>]+)/g),
      ([, operator, target]) => ({
        operator: operator!,
        target: target!,
        destructive: target !== '/dev/null',
      }),
    );
    if (!argv.length) return [];
    const leaf = { argv, commandText, redirects, pipedFromPrevious };
    pipedFromPrevious = false;
    return [leaf];
  });
}

function takesOperand(program: string, flag: string): boolean {
  if (/^python[\d.]*$/.test(program))
    return /^(?:-[bBdEhiIOPqRsStuvVx]*[WX]|--check-hash-based-pycs)$/.test(
      flag,
    );
  if (/^(?:bash|dash|sh|zsh|ksh)$/.test(program))
    return flag === '--rcfile' || flag === '--init-file';
  if (/^(?:node|nodejs|bun)$/.test(program))
    return /^(?:-r|-C|--require|--import|--(?:experimental-)?loader|--conditions|--env-file|--inspect-port|--input-type)$/.test(
      flag,
    );
  switch (program) {
    case 'ruby':
    case 'perl':
      return /^-(?:I|r)$/.test(flag);
    case 'xargs':
      return /^(?:-[aBdEIJLnPRsS]|--arg-file|--delimiter|--max-(?:args|lines|procs|chars)|--process-slot-var)$/.test(
        flag,
      );
    case 'env':
      return /^(?:-[uC]|--unset|--chdir|--argv0)$/.test(flag);
    case 'nice':
      return flag === '-n' || flag === '--adjustment';
    case 'timeout':
      return /^(?:-[ks]|--kill-after|--signal)$/.test(flag);
    case 'time':
      return /^(?:-[fo]|--format|--output)$/.test(flag);
    case 'exec':
      return flag === '-a';
    default:
      return false;
  }
}

function withDelegatedCommands(leaf: BashCommandLeaf): BashCommandLeaf[] {
  const { argv } = leaf;
  const result = [leaf];
  let index = 0;
  while (index < argv.length) {
    const program = bashExecutableName(argv[index]!);
    if (program === 'find') {
      if (index > 0) result.push({ ...leaf, argv: argv.slice(index) });
      for (let i = index + 1; i < argv.length; i++) {
        if (!/^-(exec|ok)(dir)?$/.test(argv[i]!)) continue;
        const start = ++i;
        while (i < argv.length && argv[i] !== ';' && argv[i] !== '+') i++;
        if (i > start)
          result.push(
            ...withDelegatedCommands({ ...leaf, argv: argv.slice(start, i) }),
          );
      }
      return result;
    } else if (
      /^(env|xargs|command|exec|nohup|nice|timeout|time|builtin|if|then|do|while|!)$/.test(
        program,
      ) ||
      /^\w+=/.test(program)
    ) {
      index++;
      while (index < argv.length && argv[index]!.startsWith('-')) {
        const flag = argv[index++]!;
        if (flag === '--') break;
        if (takesOperand(program, flag)) index++;
      }
      if (program === 'timeout') index++;
      if (program === 'env')
        while (index < argv.length && /^\w+=/.test(argv[index]!)) index++;
    } else break;
  }
  if (index > 0 && index < argv.length)
    result.push({ ...leaf, argv: argv.slice(index) });
  return result;
}

function downloadsAndRuns(leaves: BashCommandLeaf[]): boolean {
  const outputs = new Set<string>();
  let downloaded = false;
  for (const { argv, pipedFromPrevious } of leaves) {
    if (!pipedFromPrevious) downloaded = false;
    const name = bashExecutableName(argv[0]!);
    if (name === 'curl' || name === 'wget') {
      downloaded = true;
      const flag = argv.findIndex((arg) =>
        /^(?:-o|-O|--output|--output-document)$/.test(arg),
      );
      if (flag >= 0 && argv[flag + 1])
        outputs.add(bashExecutableName(argv[flag + 1]!));
      for (const arg of argv) {
        const attached = /^(?:--output(?:-document)?=|-[oO])(.+)$/.exec(arg);
        if (attached) outputs.add(bashExecutableName(attached[1]!));
      }
      if (
        name === 'wget' ||
        argv.includes('-O') ||
        argv.includes('--remote-name')
      ) {
        for (const arg of argv)
          if (/^https?:/.test(arg)) outputs.add(bashExecutableName(arg));
      }
    } else if (
      outputs.has(name) ||
      (/^(?:bash|dash|ksh|sh|zsh|python[\d.]*|node|nodejs|perl|ruby|lua|bun|deno)$/.test(
        name,
      ) &&
        (downloaded ||
          argv.some((arg) => outputs.has(bashExecutableName(arg)))))
    )
      return true;
  }
  return false;
}

export function permissionRiskForDeterministicRailDecision(
  decision: PermissionDeterministicRailDecision | undefined,
): PermissionDeterministicRailRisk | undefined {
  if (decision?.railOutcome !== 'ask') return undefined;
  switch (decision.railSignal) {
    case RailSignal.Destructive:
      return decision.hardFloor
        ? { level: 'high', category: 'destructive' }
        : { level: 'medium', category: 'destructive' };
    case RailSignal.Egress:
      return { level: 'medium', category: 'network' };
    case RailSignal.Privileged:
    case RailSignal.UnsupportedMetaExecutor:
      return { level: 'high', category: 'privileged' };
    case RailSignal.SecretPath:
      return { level: 'high', category: 'secret' };
    case RailSignal.OutOfTrustedRoot:
      return { level: 'medium', category: 'filesystem' };
  }
}

/**
 * Incomplete ⇒ the risk-relevant input is genuinely unavailable, so we must
 * ask. Without a classifier view, display sanitization is relevant only when
 * its altered paths implicate the effect-bearing input: command/cmd for shell
 * tools, or any field for non-shell tools. With a classifier view, its existing
 * redaction/truncation metadata remains authoritative.
 *
 */
function inputIsIncomplete(request: PermissionApprovalRequest): boolean {
  const ipc = request as PermissionApprovalRequest & {
    toolInputRedactedPaths?: string[];
    toolInputTruncatedPaths?: string[];
  };
  if (!request.toolInput) return true;
  if (!request.classifierToolInput) {
    return SHELL_TOOLS.has(request.toolName)
      ? hasCommandPath(request.toolInputSanitizedPaths)
      : (request.toolInputSanitizedPaths?.length ?? 0) > 0;
  }
  if ((ipc.toolInputTruncatedPaths?.length ?? 0) > 0) return true;
  if (!SHELL_TOOLS.has(request.toolName)) {
    // Mirror the effect-key no-cache invariant: any hidden non-shell field may
    // be effect-bearing, so it must not reach a deterministic auto-allow.
    return (ipc.toolInputRedactedPaths?.length ?? 0) > 0;
  }
  return hasCommandPath(ipc.toolInputRedactedPaths);
}

function hasCommandPath(paths: readonly string[] | undefined): boolean {
  return paths?.some((path) => path === 'command' || path === 'cmd') ?? false;
}

function hasRiskRelevantSanitization(
  request: PermissionApprovalRequest,
): boolean {
  const ipc = request as PermissionApprovalRequest & {
    toolInputRedactedPaths?: string[];
  };
  return (
    request.toolInputSanitized === true ||
    (request.toolInputSanitizedPaths?.length ?? 0) > 0 ||
    (ipc.toolInputRedactedPaths?.length ?? 0) > 0
  );
}

function isInterpreterString(leaf: BashCommandLeaf): boolean {
  const executable = bashExecutableName(leaf.argv[0] ?? '');
  if (executable === 'eval') return leaf.argv.length > 1;
  const shell = /^(?:bash|dash|sh|zsh|ksh)$/.test(executable);
  const python = /^python(?:\d+(?:\.\d+)*)?$/.test(executable);
  if (
    !shell &&
    !python &&
    !/^(node|nodejs|perl|ruby|bun|deno|lua)$/.test(executable)
  )
    return false;
  for (let i = 1; i < leaf.argv.length; i++) {
    const arg = leaf.argv[i]!;
    if (shell && /^[-+][a-zA-Z]+$/.test(arg)) {
      // Each o or O consumes a separate word, even inside a cluster.
      if (arg.startsWith('-') && arg.includes('c')) return true;
      i += arg.match(/[oO]/g)?.length ?? 0;
      continue;
    }
    if (takesOperand(executable, arg)) {
      i++;
      continue;
    }
    if (!arg.startsWith('-') || arg === '--') break;
    if (
      shell || python
        ? /^-[a-zA-Z]*c|^--command(?:=|$)/.test(arg)
        : /^-[eE]|^--eval(?:=|$)/.test(arg)
    )
      return true;
  }
  return false;
}

function isDestructiveLeaf(leaf: BashCommandLeaf): boolean {
  const executable = bashExecutableName(leaf.argv[0] ?? '');
  if (
    DESTRUCTIVE_EXECUTABLE.test(executable) ||
    leaf.redirects.some(({ destructive }) => destructive)
  ) {
    return true;
  }
  if (executable === 'find' && leaf.argv.includes('-delete')) return true;
  if (executable !== 'git') return false;
  const args = leaf.argv.slice(1);
  return (
    /\b(?:clean|reset|restore)\b/.test(args.join(' ')) ||
    args.includes('-D') ||
    (args.includes('checkout') && args.includes('--')) ||
    (args.some((arg) =>
      /^(?:push|branch|checkout|switch|tag|worktree)$/.test(arg),
    ) &&
      args.some((arg) => /^(?:-f|--force(?:-with-lease)?)$/.test(arg)))
  );
}

function uploadsLocalFile({ argv }: BashCommandLeaf): boolean {
  const program = bashExecutableName(argv[0] ?? '');
  const args = argv.slice(1).join(' ');
  if (program === 'wget') return /--(?:post|body)-file(?:=|\s)+\S+/.test(args);
  return (
    program === 'curl' &&
    /(?:-d|--data(?:-binary|-urlencode)?)(?:=|\s)*@|(?:-F|--form)(?:=|\s)*[^\s]*=[@<]|(?:-T|--upload-file)(?:=|\s)*\S+/.test(
      args,
    )
  );
}

function containsProtectedPath(
  toolInput: Record<string, unknown>,
  command: string,
  leaves: readonly BashCommandLeaf[],
): boolean {
  if (allProtectedPathMentions(command).length > 0) return true;
  return [
    ...stringValues(toolInput),
    ...leaves.flatMap((leaf) => [
      ...leaf.argv,
      ...leaf.redirects.map(({ target }) => target),
    ]),
  ].some((value) => CREDENTIAL_PATH.test(value.replaceAll('\\', '/')));
}

function isPrivilegedLeaf(leaf: BashCommandLeaf): boolean {
  return PRIVILEGED_EXECUTABLE.test(bashExecutableName(leaf.argv[0] ?? ''));
}

function commandText(input: Record<string, unknown>): string | undefined {
  const value = input.command ?? input.cmd;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function stringValues(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringValues);
  if (!value || typeof value !== 'object') return [];
  return Object.values(value).flatMap(stringValues);
}

function ask(
  reason: string,
  railSignal: RailSignalValue,
): PermissionDeterministicRailDecision {
  return { railOutcome: 'ask', reason, railSignal };
}

function hardFloorAsk(
  reason: string,
  railSignal: RailSignalValue,
): PermissionDeterministicRailDecision {
  return { railOutcome: 'ask', reason, railSignal, hardFloor: true };
}

function allow(
  request: PermissionApprovalRequest,
  reason: string,
  decidedBy = 'deterministic_read_only',
): PermissionDeterministicRailDecision {
  return {
    ...decisionForMode(request, 'allow_once', decidedBy, 'machine'),
    railOutcome: 'allow',
    reason,
  };
}
