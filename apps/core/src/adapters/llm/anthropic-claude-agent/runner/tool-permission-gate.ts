import type { CanUseTool, HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { denyMemoryBoundaryToolUse } from '../../../../shared/memory-boundary.js';
import { requestPermissionApproval } from '../../../../runner/permission-ipc-client.js';
import type {
  AgentRunnerInput,
  AgentRunnerToolAttemptOutput,
  PermissionDecision,
  RunnerCapabilitiesForPermission,
} from './types.js';
import { findModelByRunnerModel } from '../../../../shared/model-catalog.js';
import { validateAgentToolInput } from './agent-model-selection.js';
import {
  permissionUpdateAllowedToolRules,
  persistentPermissionUpdates,
} from '../../../../shared/permission-tool-rules.js';
import { instructionSetupAction } from '../../../../shared/job-setup-action.js';
import {
  permissionRequestToolName,
  readRunnerSkillActionCapabilities,
  scheduledPermissionSuggestionPlan,
} from './permission-suggestions.js';
import { decideSdkSandboxNetworkAccess } from './sdk-sandbox-network-gate.js';
import { applyBashTrustEnvWithProvenance } from './bash-trust-env.js';
import { log } from './logging.js';
import { writeOutput } from './output.js';
import { RUNTIME_EVENT_TYPES } from '../../../../domain/events/runtime-event-types.js';
import {
  emitGateDenialActivity,
  emitToolActivity,
  formatPermissionAllowedMessage,
  permissionAllowedActivityPayload,
} from './tool-permission-events.js';
import { waitOnlyBashMonitoringDenial } from './wait-only-bash-guard.js';
import { forceBackgroundNativeAgentInput } from './native-agent-tool-input.js';
import { autonomousDenialSetupAction } from './autonomous-permission-recovery.js';
import { formatPermissionDeniedMessage } from '../../../../shared/permission-decision-message.js';
type ApprovalInput = Parameters<typeof requestPermissionApproval>[0];
const RAW_REQ = /^(Agent|AskUserQuestion|TodoWrite)$/;
const REMOVED_NATIVE_SUBAGENT_TOOL =
  /^Task(Create|Get|List|Output|Stop|Update)?$/;

interface CreateCanUseToolCallbackInput {
  agentInput: AgentRunnerInput;
  sdkEnv: Record<string, string | undefined>;
  workspaceFolder: string;
  memoryBlock: string;
  configuredModel?: string;
  capabilities: RunnerCapabilitiesForPermission;
  primeToolAttempts: AgentRunnerToolAttemptOutput[];
  getNewSessionId: () => string | undefined;
  emitInteractionBoundary: () => void;
  recordToolActivity: (toolName: string) => void;
  recordPermissionApprovalContext?: (
    toolUseID: string,
    additionalContext: string,
  ) => void;
}

export function createPermissionApprovalContextChannel() {
  const pending = new Map<string, string>();
  const postToolUse: HookCallback = async (hookInput, toolUseID) => {
    if (
      hookInput.hook_event_name !== 'PostToolUse' &&
      hookInput.hook_event_name !== 'PostToolUseFailure'
    ) {
      return { continue: true };
    }
    const key = hookInput.tool_use_id || toolUseID;
    const additionalContext = key ? pending.get(key) : undefined;
    if (key) pending.delete(key);
    return additionalContext
      ? {
          continue: true,
          hookSpecificOutput: {
            hookEventName: hookInput.hook_event_name,
            additionalContext,
          },
        }
      : { continue: true };
  };
  return {
    record: (toolUseID: string, context: string) =>
      pending.set(toolUseID, context),
    postToolUse,
  };
}

export function createCanUseToolCallback(
  input: CreateCanUseToolCallbackInput,
): CanUseTool {
  // Locked agents are denied without a prompt; a boundary posts held-back text.
  const locked = process.env.GANTRY_AGENT_ACCESS_PRESET === 'locked';
  const emitPromptBoundary = () => locked || input.emitInteractionBoundary();
  const currentModel = findModelByRunnerModel(input.configuredModel);
  const skillActionCapabilities = readRunnerSkillActionCapabilities();
  const lockedAccessPreset = input.capabilities.permissionMode === 'deny';
  // Locked-preset and fixed-image agents run without the capability request
  // tools; recovery guidance must say "provision before the run" instead of
  // instructing a hidden request tool.
  const capabilityRequestToolsHidden =
    lockedAccessPreset || input.agentInput.hideAuthorityTools === true;
  return async (toolName, rawToolInput, permissionOpts) => {
    input.recordToolActivity(toolName);
    emitToolActivity(
      input.agentInput,
      input.getNewSessionId,
      'sdk_tool_request',
      toolName,
      {
        invocationId: permissionOpts.toolUseID,
      },
    );
    const toolInput = forceBackgroundNativeAgentInput(toolName, rawToolInput);
    if (REMOVED_NATIVE_SUBAGENT_TOOL.test(toolName)) {
      const message =
        'Native SDK Task subagent tools are not supported. Use Gantry delegate_task when mounted. If it is missing, ask the owner to grant AgentDelegation, use the full access preset, and enable delegation tools, then start a fresh run.';
      emitGateDenialActivity({
        agentInput: input.agentInput,
        getNewSessionId: input.getNewSessionId,
        toolName,
        invocationId: permissionOpts.toolUseID,
        reason: message,
        decision: 'removed_native_subagent_tool',
        action: instructionSetupAction(message),
      });
      return {
        behavior: 'deny' as const,
        message,
        interrupt: input.agentInput.isScheduledJob === true,
      };
    }
    const waitOnlyDenial = waitOnlyBashMonitoringDenial(toolName, toolInput);
    if (waitOnlyDenial) {
      log(`Permission denied by wait-only Bash guard: ${waitOnlyDenial}`);
      emitToolActivity(
        input.agentInput,
        input.getNewSessionId,
        'deny',
        toolName,
        {
          ok: false,
          reason: waitOnlyDenial,
          decision: 'wait_only_bash_guard',
          invocationId: permissionOpts.toolUseID,
        },
      );
      return {
        behavior: 'deny' as const,
        message: waitOnlyDenial,
        interrupt: false,
      };
    }
    if (input.agentInput.runMode === 'prime') {
      const deniedReason =
        'Prime mode records requested tool access without executing tools.';
      const publicToolName = permissionRequestToolName(toolName);
      const attempt: AgentRunnerToolAttemptOutput = {
        runMode: 'prime',
        requestedToolName: RAW_REQ.test(toolName) ? publicToolName : toolName,
        toolName: publicToolName,
        title: permissionOpts.title,
        displayName:
          publicToolName === toolName
            ? permissionOpts.displayName
            : publicToolName,
        description: permissionOpts.description,
        decisionReason: permissionOpts.decisionReason,
        blockedPath: permissionOpts.blockedPath,
        toolUseID: permissionOpts.toolUseID,
        agentID: permissionOpts.agentID,
        toolInput,
        suggestions: scheduledPermissionSuggestionPlan(
          toolName,
          permissionOpts.suggestions,
          {
            blockedPath: permissionOpts.blockedPath,
            toolInput,
            semanticCapabilityDefinitions: skillActionCapabilities,
          },
        ).suggestions,
        deniedReason,
      };
      input.primeToolAttempts.push(attempt);
      writeOutput({
        status: 'success',
        result: null,
        newSessionId: input.getNewSessionId(),
        primeToolAttempts: [attempt],
        runtimeEvents: [
          {
            appId: input.agentInput.appId,
            agentId: input.agentInput.agentId,
            runId: input.agentInput.runId,
            jobId: input.agentInput.jobId,
            conversationId: input.agentInput.chatJid,
            threadId: input.agentInput.threadId,
            eventType: RUNTIME_EVENT_TYPES.PERMISSION_REQUESTED,
            actor: 'runner',
            responseMode: 'none',
            payload: attempt,
          },
        ],
      });
      return {
        behavior: 'deny' as const,
        message: deniedReason,
        interrupt: false,
      };
    }
    const trustedInput = applyBashTrustEnvWithProvenance(
      toolName,
      toolInput,
      input.agentInput.toolNetworkEnv ?? {},
    );
    const trustInput = () => trustedInput.toolInput;
    const requestPermissionApprovalWithTrustProvenance = (
      approvalInput: ApprovalInput,
    ) =>
      requestPermissionApproval({
        ...approvalInput,
        toolInput: trustedInput.toolInput,
        ...(trustedInput.hostInjectedCommandPrefix
          ? {
              hostInjectedCommandPrefix: trustedInput.hostInjectedCommandPrefix,
            }
          : {}),
      });
    const sandboxNetworkAccessDecision = await decideSdkSandboxNetworkAccess({
      toolName,
      toolInput,
      denylist: input.agentInput.egressDenylist ?? [],
    });
    if (sandboxNetworkAccessDecision?.behavior === 'deny') {
      return sandboxNetworkAccessDecision;
    }

    if (toolName === 'Agent') {
      const modelDenial = validateAgentToolInput(toolInput, currentModel);
      if (modelDenial) {
        log(`Permission denied by model catalog guard: ${modelDenial}`);
        emitToolActivity(
          input.agentInput,
          input.getNewSessionId,
          'deny',
          toolName,
          {
            ok: false,
            reason: modelDenial,
            decision: 'model_catalog_guard',
            invocationId: permissionOpts.toolUseID,
          },
        );
        return {
          behavior: 'deny' as const,
          message: modelDenial,
          interrupt: false,
        };
      }
    }
    const memoryGuardDenial = denyMemoryBoundaryToolUse(
      toolName,
      toolInput,
      permissionOpts,
      input.memoryBlock,
    );
    if (memoryGuardDenial) {
      log(`Permission denied by memory boundary guard: ${memoryGuardDenial}`);
      emitGateDenialActivity({
        agentInput: input.agentInput,
        getNewSessionId: input.getNewSessionId,
        toolName,
        invocationId: permissionOpts.toolUseID,
        reason: memoryGuardDenial,
        decision: 'memory_boundary_guard',
        action: instructionSetupAction(memoryGuardDenial),
      });
      return {
        behavior: 'deny' as const,
        message: memoryGuardDenial,
        interrupt: input.agentInput.isScheduledJob === true,
      };
    }
    if (input.agentInput.isScheduledJob) {
      if (permissionOpts.signal.aborted) {
        return {
          behavior: 'deny' as const,
          message: 'Permission request aborted',
          interrupt: true,
        };
      }
      const publicToolName = permissionRequestToolName(toolName);
      const permissionPlan = scheduledPermissionSuggestionPlan(
        toolName,
        permissionOpts.suggestions,
        {
          blockedPath: permissionOpts.blockedPath,
          toolInput,
          semanticCapabilityDefinitions: skillActionCapabilities,
        },
      );
      const suggestions = permissionPlan.suggestions;
      log(`Autonomous run requesting permission for tool ${toolName}`);
      emitPromptBoundary();
      emitToolActivity(
        input.agentInput,
        input.getNewSessionId,
        'permission_wait',
        toolName,
        {
          ok: false,
          reason: permissionOpts.decisionReason,
          invocationId: permissionOpts.toolUseID,
        },
      );
      const decision = await requestPermissionApprovalWithTrustProvenance({
        appId: input.agentInput.appId,
        agentId: input.agentInput.agentId,
        targetJid: input.agentInput.chatJid,
        toolName: publicToolName,
        title: permissionOpts.title,
        displayName:
          publicToolName === toolName
            ? permissionOpts.displayName
            : publicToolName,
        description: permissionOpts.description,
        decisionReason: permissionOpts.decisionReason,
        blockedPath: permissionOpts.blockedPath,
        toolInput,
        invocationId: permissionOpts.toolUseID,
        toolUseID: permissionOpts.toolUseID,
        agentID: permissionOpts.agentID,
        suggestions,
        semanticCapabilityDefinitions:
          permissionPlan.semanticCapabilityDefinitions,
        decisionOptions: permissionUpdateAllowedToolRules(suggestions).length
          ? ['allow_once', 'allow_persistent_rule', 'cancel']
          : ['allow_once', 'cancel'],
        threadId: input.agentInput.threadId,
        signal: permissionOpts.signal,
        agentFolder: input.workspaceFolder,
      } as unknown as ApprovalInput);
      if (decision.approved) {
        const persistentUpdates = persistentPermissionUpdates(decision);
        emitToolActivity(
          input.agentInput,
          input.getNewSessionId,
          'permission_allowed',
          toolName,
          {
            ...permissionAllowedActivityPayload(decision),
            invocationId: permissionOpts.toolUseID,
          },
        );
        logPermissionApproval(toolName, decision, 'Autonomous run permission');
        recordPermissionApprovalContext(
          input,
          permissionOpts.toolUseID,
          decision,
        );
        return {
          behavior: 'allow' as const,
          updatedInput: trustInput(),
          ...(persistentUpdates && persistentUpdates.length > 0
            ? { updatedPermissions: persistentUpdates as never }
            : {}),
          ...(decision.decisionClassification
            ? {
                decisionClassification:
                  decision.decisionClassification as never,
              }
            : {}),
        };
      }
      const reason = decision.reason || 'Denied by operator';
      const message = `Permission denied: ${reason}`;
      log(`Autonomous run denied tool ${toolName}: ${message}`);
      emitGateDenialActivity({
        agentInput: input.agentInput,
        getNewSessionId: input.getNewSessionId,
        toolName,
        invocationId: permissionOpts.toolUseID,
        reason,
        denialKind: 'permission_denied',
        action: autonomousDenialSetupAction({
          toolName,
          toolInput,
          capabilityRequestToolsHidden,
          instruction: reason,
        }),
      });
      return {
        behavior: 'deny' as const,
        message,
        interrupt: true,
        ...(decision.decisionClassification
          ? { decisionClassification: decision.decisionClassification as never }
          : {}),
      };
    }

    if (permissionOpts.signal.aborted) {
      return {
        behavior: 'deny' as const,
        message: 'Permission request aborted',
      };
    }
    const publicToolName = permissionRequestToolName(toolName);
    emitPromptBoundary();
    emitToolActivity(
      input.agentInput,
      input.getNewSessionId,
      'permission_wait',
      toolName,
      {
        ok: false,
        reason: permissionOpts.decisionReason,
        invocationId: permissionOpts.toolUseID,
      },
    );
    const permissionPlan = scheduledPermissionSuggestionPlan(
      toolName,
      permissionOpts.suggestions,
      {
        blockedPath: permissionOpts.blockedPath,
        toolInput,
        semanticCapabilityDefinitions: skillActionCapabilities,
      },
    );
    const suggestions = permissionPlan.suggestions;
    const decision = await requestPermissionApprovalWithTrustProvenance({
      appId: input.agentInput.appId,
      agentId: input.agentInput.agentId,
      targetJid: input.agentInput.chatJid,
      toolName: publicToolName,
      title: permissionOpts.title,
      displayName:
        publicToolName === toolName
          ? permissionOpts.displayName
          : publicToolName,
      description: permissionOpts.description,
      decisionReason: permissionOpts.decisionReason,
      blockedPath: permissionOpts.blockedPath,
      toolInput,
      invocationId: permissionOpts.toolUseID,
      toolUseID: permissionOpts.toolUseID,
      agentID: permissionOpts.agentID,
      suggestions,
      semanticCapabilityDefinitions:
        permissionPlan.semanticCapabilityDefinitions,
      threadId: input.agentInput.threadId,
      signal: permissionOpts.signal,
      agentFolder: input.workspaceFolder,
    } as unknown as ApprovalInput);
    if (decision.approved) {
      const persistentUpdates = persistentPermissionUpdates(decision);
      emitToolActivity(
        input.agentInput,
        input.getNewSessionId,
        'permission_allowed',
        toolName,
        {
          ...permissionAllowedActivityPayload(decision),
          invocationId: permissionOpts.toolUseID,
        },
      );
      logPermissionApproval(toolName, decision, 'Permission');
      recordPermissionApprovalContext(
        input,
        permissionOpts.toolUseID,
        decision,
      );
      return {
        behavior: 'allow' as const,
        updatedInput: trustInput(),
        ...(persistentUpdates && persistentUpdates.length > 0
          ? { updatedPermissions: persistentUpdates as never }
          : {}),
        ...(decision.decisionClassification
          ? {
              decisionClassification: decision.decisionClassification as never,
            }
          : {}),
      };
    }
    const reason = decision.reason || 'Denied by operator';
    log(`Permission denied for tool ${toolName}: ${reason}`);
    emitToolActivity(
      input.agentInput,
      input.getNewSessionId,
      'permission_denied',
      toolName,
      {
        ok: false,
        reason,
        invocationId: permissionOpts.toolUseID,
      },
    );
    return {
      behavior: 'deny' as const,
      message: formatPermissionDeniedMessage(decision, reason),
      interrupt: false,
      ...(decision.decisionClassification
        ? { decisionClassification: decision.decisionClassification as never }
        : {}),
    };
  };
}

function logPermissionApproval(
  toolName: string,
  decision: PermissionDecision,
  prefix: string,
): void {
  const provenanceMessage = formatPermissionAllowedMessage(decision);
  log(
    provenanceMessage
      ? `${prefix} for tool ${toolName}: ${provenanceMessage}`
      : `${prefix} approved for tool ${toolName}`,
  );
}

function recordPermissionApprovalContext(
  input: CreateCanUseToolCallbackInput,
  toolUseID: string | undefined,
  decision: PermissionDecision,
): void {
  const additionalContext = formatPermissionAllowedMessage(decision);
  if (!toolUseID || !additionalContext) return;
  input.recordPermissionApprovalContext?.(toolUseID, additionalContext);
}
