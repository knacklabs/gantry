import type { CoreSendMessageDeps } from '../../application/core-tools/send-message.js';
import type {
  SendNotificationInput,
  SendNotificationResult,
} from '../../application/core-tools/send-notification.js';
import type {
  CoreTaskLifecycleBackend,
  CoreTaskLifecycleResult,
} from '../../application/core-tools/task-lifecycle.js';
import type { CallableAgentToolManifestEntry } from '../../application/core-tools/callable-agent-tools.js';
import type { DurableInteractionOperations } from '../../application/interactions/durable-interaction-handler.js';
import type { RuntimeEventPublishInput } from '../../domain/events/events.js';
import type {
  PermissionApprovalDecision,
  PermissionApprovalRequest,
  PermissionApprovalResult,
  UserQuestionRequest,
} from '../../domain/types.js';
import type {
  ToolExecutionClassifier,
  ToolExecutionPolicyService,
  ToolPolicyDecision,
} from '../../shared/tool-execution-policy-service.js';
import type { YoloModeSettings } from '../../shared/yolo-mode-policy.js';
import type { CorePermissionGate } from './core-tool-permission-coordinator.js';
import type { CoreToolInputSchema, CoreToolSchemas } from './schemas.js';

export interface McpCompatibleToolError {
  category: 'transient' | 'validation' | 'business' | 'permission';
  isRetryable: boolean;
  message: string;
}

export interface McpCompatibleToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
  error?: McpCompatibleToolError;
}

export interface CoreToolHandlerContext {
  signal?: AbortSignal;
  invocationId?: string;
}

export interface CoreToolDefinition {
  name: string;
  description: string;
  inputSchema: CoreToolInputSchema<Record<string, unknown>>;
  handler: (
    input: Record<string, unknown>,
    context?: CoreToolHandlerContext,
  ) => Promise<McpCompatibleToolResult>;
}

type CoreToolRule =
  | {
      tool: string;
      action: 'block';
      reason: string;
      when?: { arg: string; matches: string };
    }
  | {
      tool: string;
      action: 'require_prior';
      prior: string;
      reason: string;
    };

interface CoreToolSuccessLedger {
  recordSuccess(toolName: string): void;
  hasSuccess(toolName: string): boolean;
}

export interface CoreToolRunContext {
  sourceAgentFolder: string;
  conversationId: string;
  appId?: string;
  agentId?: string;
  providerAccountId?: string;
  threadId?: string;
  runId?: string;
  jobId?: string;
  runLeaseToken?: string;
  runLeaseFencingVersion?: number;
  isScheduledJob?: boolean;
  memoryDefaultScope?: 'user' | 'group';
  memoryUserId?: string;
  memoryBlock?: string;
  /** The run's prompt, for a permission prompt's "why". */
  turnPrompt?: string;
  allowedToolRules?: readonly string[];
  autonomousAllowedToolRules?: readonly string[];
  toolRules?: readonly CoreToolRule[];
  toolSuccessLedger?: CoreToolSuccessLedger;
  yoloMode?: YoloModeSettings;
  permissionMode: import('../../shared/permission-mode.js').PermissionMode;
  accessPreset?: 'full' | 'locked';
  fixedImageRestricted?: boolean;
}

export interface CoreToolRegistryDeps extends CoreSendMessageDeps {
  context: CoreToolRunContext;
  sendNotification?: (
    input: SendNotificationInput,
  ) => Promise<SendNotificationResult>;
  requestUserAnswer: (request: UserQuestionRequest) => Promise<{
    requestId: string;
    answers: Record<string, string | string[]>;
    answeredBy?: string;
  }>;
  requestPermissionApproval?: (
    request: PermissionApprovalRequest,
  ) => Promise<PermissionApprovalResult>;
  permissionGate: CorePermissionGate;
  publishRuntimeEvent?: (event: RuntimeEventPublishInput) => Promise<void>;
  emitAgentOutput?: (output: {
    status: 'success';
    result: null;
    interactionBoundary: 'user_interaction';
  }) => Promise<void> | void;
  taskLifecycleBackend?: CoreTaskLifecycleBackend;
  callableAgentManifest?: readonly CallableAgentToolManifestEntry[];
  dispatchCallableAgent?: (
    entry: CallableAgentToolManifestEntry,
    args: Record<string, unknown>,
  ) => Promise<CoreTaskLifecycleResult>;
  onPermissionDecision?: (
    request: PermissionApprovalRequest,
    decision: PermissionApprovalDecision,
  ) => Promise<void> | void;
  onPermissionPromptStarted?: (
    request: PermissionApprovalRequest,
  ) => Promise<void> | void;
  onPermissionPromptFinished?: (
    request: PermissionApprovalRequest,
  ) => Promise<void> | void;
  durability?: DurableInteractionOperations;
  requestId?: (prefix: string) => string;
  /** Rechecked immediately before every tool invocation. */
  executionAdmission?: () => Promise<string | undefined>;
  evaluateToolPreChecks(input: {
    toolName: string;
    toolInput: unknown;
    memoryBlock: string;
    yoloMode?: YoloModeSettings;
    toolRules?: readonly CoreToolRule[];
    successLedger?: CoreToolSuccessLedger;
  }): {
    reason: string;
    error?: McpCompatibleToolError;
  } | null;
  evaluateToolPolicy(input: {
    classifier: ToolExecutionClassifier;
    policy: ToolExecutionPolicyService;
    toolName: string;
    toolInput: unknown;
    context: {
      conversationId: string;
      threadId?: string;
      jobId?: string;
      isScheduledJob?: boolean;
      yoloMode?: YoloModeSettings;
    };
    allowedToolRules: readonly string[];
    autonomousAllowedToolRules?: readonly string[];
  }): ToolPolicyDecision;
  formatMemorySearchResponse(response: {
    provider?: string;
    data?: unknown;
  }): string;
  formatMemoryWriteResponse(
    action: string,
    response: { provider?: string; data?: unknown },
  ): string;
  schemas: CoreToolSchemas;
}
