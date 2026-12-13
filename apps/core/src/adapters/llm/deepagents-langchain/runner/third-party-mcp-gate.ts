import { canonicalGantryToolRuleName } from '../../../../shared/gantry-tool-facades.js';
import { tool } from '@langchain/core/tools';
import type { StructuredToolInterface } from '@langchain/core/tools';

import {
  evaluateNeutralToolPreChecks,
  type NeutralToolGateContext,
} from '../../../../runner/tool-gate-core.js';
import {
  requestPermissionApprovalViaIpc,
  type PermissionIpcRuntimeEnv,
} from '../../../../runner/permission-ipc-client.js';
import { autonomousToolRecoveryAction } from '../../../../shared/tool-execution-policy-service.js';
import { autonomousToolAuthorityAddition } from '../../../../shared/tool-execution-policy-service.js';
import type { JobSetupAction } from '../../../../domain/job-types.js';
import {
  approveGrantSetupAction,
  instructionSetupAction,
} from '../../../../shared/job-setup-action.js';
import { runnableToolInvocationId } from './tool-invocation-id.js';

// Gantry and external MCP tools share the host decision. The runner keeps
// local prechecks and forwards the original call only after approval.
export interface ThirdPartyMcpGateConfig {
  workspaceFolder: string;
  memoryBlock: string;
  configuredAllowedTools: readonly string[];
  gateContext: NeutralToolGateContext;
  permissionEnv: PermissionIpcRuntimeEnv;
  capabilityRequestToolsHidden: boolean;
  onPermissionDenied?: (input: DeepAgentsPermissionDenial) => never;
  signal?: AbortSignal;
}

export interface DeepAgentsPermissionDenial {
  invocationId?: string;
  toolName: string;
  reason: string;
  action: JobSetupAction;
  denialKind: 'permission_denied' | 'rule_denied';
  provenanceSeam: 'gate' | 'declarative';
}

// Durable authority is derived from the typed tool request and access preset,
// rather than reconstructed from raw gate/IPC prose. This is authoritative for
// every denial that reaches here:
//   - The hard, non-grantable policy boundaries (protected-capability, memory,
//     settings-owned yolo denylist) are caught by evaluateNeutralToolPreChecks in
//     the wrapper BEFORE this helper. On a scheduled run those are routed through
//     the terminal onPermissionDenied handler via preCheckDenialResult() with
//     an instruction action, so they terminate the run too
//     rather than letting the model silently pick another tool.
//   - Locked-preset / fixed-image agents set capabilityRequestToolsHidden, which
//     makes autonomousGrantRecovery emit a non-request_access instruction →
//     instruction-only — so those boundaries are honored too.
//   - What remains (browser / scoped RunCommand / durable Gantry tool with a
//     typed authority addition) is approvable: a durable human-approved
//     rule overcomes an autonomous "would-ask" denial on the next run.
export function deepAgentsDenial(
  config: Pick<ThirdPartyMcpGateConfig, 'capabilityRequestToolsHidden'>,
  toolName: string,
  policyRequest: { toolName: string; toolInput: unknown },
  reason: string,
  invocationId?: string,
): DeepAgentsPermissionDenial {
  const recoveryAction = autonomousToolRecoveryAction({
    ...policyRequest,
    capabilityRequestToolsHidden: config.capabilityRequestToolsHidden,
  });
  return {
    ...(invocationId ? { invocationId } : {}),
    toolName,
    reason,
    action: (() => {
      const grant = autonomousToolAuthorityAddition({
        ...policyRequest,
        capabilityRequestToolsHidden: config.capabilityRequestToolsHidden,
      });
      return grant
        ? approveGrantSetupAction(grant)
        : instructionSetupAction(recoveryAction);
    })(),
    denialKind: 'permission_denied',
    provenanceSeam: 'gate',
  };
}

// Resolve a neutral pre-check failure (protected-capability, memory-boundary,
// settings yolo denylist). These are hard boundaries a durable grant cannot
// overcome, so on a scheduled run (onPermissionDenied present) they terminate the
// turn as an instruction action rather than reaching the model as an
// ordinary tool message it could ignore and work around; interactive runs keep
// the ordinary tool-error result.
export function preCheckDenialResult(
  config: Pick<ThirdPartyMcpGateConfig, 'onPermissionDenied'>,
  toolName: string,
  preChecks: { reason: string },
  invocationId?: string,
): unknown {
  if (config.onPermissionDenied) {
    return config.onPermissionDenied({
      toolName,
      ...(invocationId ? { invocationId } : {}),
      reason: preChecks.reason,
      action: instructionSetupAction(preChecks.reason),
      denialKind: 'rule_denied',
      provenanceSeam: 'gate',
    });
  }
  return gatedToolErrorResult(preChecks.reason);
}

export function wrapThirdPartyMcpToolsWithGate(
  tools: StructuredToolInterface[],
  serverName: string,
  config: ThirdPartyMcpGateConfig,
): StructuredToolInterface[] {
  return tools.map((underlying) => wrapOne(underlying, serverName, config));
}

function wrapOne(
  underlying: StructuredToolInterface,
  serverName: string,
  config: ThirdPartyMcpGateConfig,
): StructuredToolInterface {
  const gatedFunc = async (
    input: unknown,
    runnableConfig?: unknown,
    originalInput: unknown = input,
  ): Promise<unknown> => {
    config.signal?.throwIfAborted();
    const invocationId = runnableToolInvocationId(runnableConfig);
    const namespaced = canonicalThirdPartyMcpToolName(
      serverName,
      underlying.name,
    );

    const toolName =
      canonicalGantryToolRuleName(namespaced) === 'AgentDelegation'
        ? 'AgentDelegation'
        : namespaced;
    const preChecks = evaluateNeutralToolPreChecks({
      toolName,
      toolInput: input,
      memoryBlock: config.memoryBlock,
      // The model sees the raw MCP name, while the gate uses the canonical
      // mcp__server__tool name. Keep the explicit MCP signal as defense in depth.
      isThirdPartyMcpTool: serverName !== 'gantry',
      yoloMode: config.gateContext.yoloMode,
    });
    if (preChecks) {
      return preCheckDenialResult(config, toolName, preChecks, invocationId);
    }

    const approval = await requestPermissionApprovalViaIpc(
      config.permissionEnv,
      {
        appId: config.permissionEnv.appId,
        agentId: config.permissionEnv.agentId || undefined,
        agentFolder: config.workspaceFolder,
        targetJid: config.permissionEnv.chatJid || undefined,
        toolName,
        toolInput: input,
        ...(invocationId ? { invocationId } : {}),
        threadId: config.gateContext.threadId,
        ...(config.signal ? { signal: config.signal } : {}),
      },
    );
    if (approval.approved) {
      config.signal?.throwIfAborted();
      return invokeUnderlying(underlying, originalInput, runnableConfig);
    }
    const reason = approval.reason || 'Denied by operator';
    if (config.onPermissionDenied) {
      return config.onPermissionDenied(
        deepAgentsDenial(
          config,
          toolName,
          { toolName, toolInput: input },
          reason,
          invocationId,
        ),
      );
    }
    return denyMessage(`Permission denied: ${reason}`);
  };

  // Preserve the MCP adapter's ToolMessage, artifact and timeout handling.
  // The delegation facade uses the original transport after its own gate.
  if (serverName === 'gantry') {
    const gated: StructuredToolInterface = Object.create(underlying);
    gated.invoke = ((input: unknown, options?: unknown) => {
      if (
        input &&
        typeof input === 'object' &&
        'type' in input &&
        input.type === 'tool_call' &&
        'args' in input
      ) {
        return gatedFunc(
          input.args,
          { ...(options as object), toolCall: input },
          input,
        );
      }
      return gatedFunc(input, options);
    }) as StructuredToolInterface['invoke'];
    return gated;
  }
  return tool(gatedFunc, {
    name: underlying.name,
    description: underlying.description,
    schema: underlying.schema as never,
  }) as unknown as StructuredToolInterface;
}

async function invokeUnderlying(
  underlying: StructuredToolInterface,
  input: unknown,
  config?: unknown,
): Promise<unknown> {
  return underlying.invoke(input as never, config as never);
}

export function canonicalThirdPartyMcpToolName(
  serverName: string,
  toolName: string,
): string {
  return `mcp__${serverName}__${toolName}`;
}

export function gatedToolErrorResult(
  message: string,
  category: 'business' | 'permission' | 'validation' = 'permission',
): {
  content: Array<{ type: 'text'; text: string }>;
  isError: true;
  error: {
    category: 'business' | 'permission' | 'validation';
    isRetryable: false;
    message: string;
  };
} {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
    error: { category, isRetryable: false, message },
  };
}

function denyMessage(reason: string) {
  return gatedToolErrorResult(reason);
}
