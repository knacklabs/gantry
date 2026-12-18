import type {
  HookInput,
  SyncHookJSONOutput,
} from '@anthropic-ai/claude-agent-sdk';
import { evaluateProtectedCapabilityToolUse as evaluateCanonicalProtectedCapabilityToolUse } from '../../../../shared/tool-execution-policy-service.js';
import { denyMemoryBoundaryToolUse } from '../../../../shared/memory-boundary.js';
import { applyBashTrustEnv } from './bash-trust-env.js';

export interface ProtectedCapabilityDecision {
  reason: string;
  recoveryAction?: string;
}

export function evaluateProtectedCapabilityToolUse(
  toolName: string,
  input: unknown,
): ProtectedCapabilityDecision | null {
  return evaluateCanonicalProtectedCapabilityToolUse(toolName, input);
}

export async function protectedCapabilityPreToolUseHook(
  input: HookInput,
): Promise<SyncHookJSONOutput> {
  return safetyPreToolUseHook(input, '');
}

export function createSafetyPreToolUseHook(
  memoryBlock: string,
  toolNetworkEnv: Record<string, string | undefined> = {},
): (input: HookInput) => Promise<SyncHookJSONOutput> {
  return (input) => safetyPreToolUseHook(input, memoryBlock, toolNetworkEnv);
}

async function safetyPreToolUseHook(
  input: HookInput,
  memoryBlock: string,
  toolNetworkEnv: Record<string, string | undefined> = {},
): Promise<SyncHookJSONOutput> {
  if (input.hook_event_name !== 'PreToolUse') {
    return { continue: true };
  }

  const memoryDenial = denyMemoryBoundaryToolUse(
    input.tool_name,
    input.tool_input,
    {},
    memoryBlock,
  );
  if (memoryDenial) {
    return denyPreToolUse(memoryDenial);
  }

  return allowPreToolUseWithTrustEnv(
    input.tool_name,
    input.tool_input,
    toolNetworkEnv,
  );
}

function allowPreToolUseWithTrustEnv(
  toolName: string,
  toolInput: unknown,
  toolNetworkEnv: Record<string, string | undefined>,
): SyncHookJSONOutput {
  if (!toolInput || typeof toolInput !== 'object') {
    return { continue: true };
  }
  const updatedInput = applyBashTrustEnv(
    toolName,
    toolInput as Record<string, unknown>,
    toolNetworkEnv,
  );
  if (updatedInput === toolInput) {
    return { continue: true };
  }
  return {
    continue: true,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput,
    },
  };
}

function denyPreToolUse(reason: string): SyncHookJSONOutput {
  return {
    continue: false,
    decision: 'block',
    reason,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
}
