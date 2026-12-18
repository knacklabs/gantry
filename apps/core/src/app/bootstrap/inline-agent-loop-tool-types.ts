import type { ThirdPartyMcpToolActivity } from './inline-agent-loop-mcp-activity.js';
import type {
  SendNotificationInput,
  SendNotificationResult,
} from '../../application/core-tools/send-notification.js';
import type { RuntimeAgentSessionRepository } from '../../domain/repositories/ops-repo.js';
import type { AsyncTaskRepository } from '../../domain/ports/async-tasks.js';
import type { RunAgentOptions } from '../../runtime/agent-spawn-types.js';
import type { ChannelWiring } from './channel-wiring-types.js';
import type { RuntimeApp } from './runtime-app.js';
import type { CoreSendMessageDeps } from '../../application/core-tools/send-message.js';
import type { CoreTaskLifecycleBackend } from '../../application/core-tools/task-lifecycle.js';
import type { RecordPermissionDecisionInput } from '../../application/permissions/permission-management-service.js';
import type { RuntimeEventPublishInput } from '../../domain/events/events.js';
import type { PermissionPromotionRepository } from '../../domain/ports/permission-promotion.js';
import type { PermissionDecisionMemoryRepository } from '../../domain/ports/permission-decision-memory.js';
import type {
  AgentRepository,
  McpServerRepository,
  ToolCatalogRepository,
} from '../../domain/ports/repositories.js';
import type {
  PermissionApprovalRequest,
  PermissionApprovalResult,
  UserQuestionRequest,
  UserQuestionResponse,
} from '../../domain/types.js';
import type { InlineAgentLoopLaneInput } from '../../runtime/agent-inline.js';
import type { PermissionClassifierPromptConsultInput } from '../../runtime/permission-classifier.js';
import type {
  createCoreToolRegistry,
  CoreToolRegistryDeps,
} from '../../runtime/core-tools/registry.js';
import type { createCoreToolSchemas } from '../../runtime/core-tools/schemas.js';
import type { YoloModeSettings } from '../../shared/yolo-mode-policy.js';
import type { InlineConfiguredAgents } from './inline-callable-agent-tools.js';

export interface InlineCoreToolHostDeps extends CoreSendMessageDeps {
  warn(context: Record<string, unknown>, message: string): void;
  notificationForTurn(
    lane: InlineAgentLoopLaneInput,
  ): InlineNotification | undefined;
  requestUserAnswer(
    request: UserQuestionRequest,
  ): Promise<UserQuestionResponse>;
  requestPermissionApproval: (
    request: PermissionApprovalRequest,
  ) => Promise<PermissionApprovalResult>;
  publishRuntimeEvent?: (event: RuntimeEventPublishInput) => Promise<void>;
  classifierConsult?: PermissionClassifierPromptConsultInput['classifierConsult'];
  getAgentAccessPreset(folder: string): 'full' | 'locked';
  getConversationRoutes(): Record<
    string,
    import('../../domain/types.js').ConversationRoute
  >;
  getPermissionRuntimeSettings(): {
    agents?: InlineConfiguredAgents;
    permissions: {
      autoMode: { model?: string };
      yoloMode: YoloModeSettings;
    };
    memory: { llm: { models: { extractor: string } } };
  };
  getMcpServerRepository(): McpServerRepository | undefined;
  getAgentRepository(): AgentRepository | undefined;
  getPermissionPromotionRepository(): PermissionPromotionRepository | undefined;
  getPermissionDecisionMemoryRepository?: () =>
    | PermissionDecisionMemoryRepository
    | undefined;
  recordDecision(
    input: Omit<RecordPermissionDecisionInput, 'permissionRepository'>,
  ): Promise<void>;
  createTaskLifecycleBackend(
    laneInput: InlineAgentLoopLaneInput,
    authorityToolName?: 'AgentDelegation',
  ): CoreTaskLifecycleBackend | undefined;
}

export type InlineCoreToolSupport = Pick<
  CoreToolRegistryDeps,
  | 'evaluateToolPreChecks'
  | 'evaluateToolPolicy'
  | 'formatMemorySearchResponse'
  | 'formatMemoryWriteResponse'
> & { schemaFactory: Parameters<typeof createCoreToolSchemas>[0] };

export type InlineNotification = (
  input: SendNotificationInput,
) => Promise<SendNotificationResult>;

export interface InlineAgentLoopToolWiringInput {
  app: Pick<
    RuntimeApp,
    | 'executionAdapter'
    | 'executionAdapters'
    | 'runnerSandboxProvider'
    | 'getCredentialBroker'
    | 'getConversationRoutes'
    | 'resolveExecutionProviderId'
  >;
  channelWiring: ChannelWiring;
  interactionsEnabled: boolean;
  getAgentAccessPreset(folder: string): 'full' | 'locked';
  getPermissionRuntimeSettings(): {
    agents?: InlineConfiguredAgents;
    permissions: {
      autoMode: { model?: string };
      yoloMode: YoloModeSettings;
    };
    memory: { llm: { models: { extractor: string } } };
  };
  getToolRepository?: () => ToolCatalogRepository | undefined;
  getAgentRepository?: () => AgentRepository | undefined;
  getFileArtifactStore?: CoreSendMessageDeps['getFileArtifactStore'];
  getMcpServerRepository?: () => McpServerRepository | undefined;
  // prettier-ignore
  getPermissionPromotionRepository?: () => PermissionPromotionRepository | undefined;
  getPermissionDecisionMemoryRepository?: InlineCoreToolHostDeps['getPermissionDecisionMemoryRepository'];
  getAsyncTaskRepository?: () => AsyncTaskRepository | undefined;
  // prettier-ignore
  opsRepository?: Pick<RuntimeAgentSessionRepository, 'getAgentTurnContext' | 'createSessionAgentRun' | 'completeSessionAgentRun'>;
  getSkillRepository?: () => RunAgentOptions['skillRepository'];
  getSkillArtifactStore?: () => RunAgentOptions['skillArtifactStore'];
  // prettier-ignore
  getCapabilitySecretRepository?: () => RunAgentOptions['capabilitySecretRepository'] | undefined;
  // prettier-ignore
  getMcpDnsValidationCache?: () => RunAgentOptions['mcpDnsValidationCache'] | undefined;
  mcpHostnameLookup?: RunAgentOptions['mcpHostnameLookup'];
  executionAdapter?: RunAgentOptions['executionAdapter'];
  executionAdapters?: RunAgentOptions['executionAdapters'];
  publishRuntimeEvent?: (
    event: RuntimeEventPublishInput,
  ) => Promise<unknown> | unknown;
  classifierConsult?: PermissionClassifierPromptConsultInput['classifierConsult'];
  recordDecision: InlineCoreToolHostDeps['recordDecision'];
  warn(context: Record<string, unknown>, message: string): void;
}

export type InlineCoreTools = ReturnType<typeof createCoreToolRegistry> & {
  authorizeThirdPartyMcpTool(
    name: string,
    input: unknown,
    context?: { signal?: AbortSignal; invocationId?: string },
  ): Promise<{ allowed: boolean; reason?: string }>;
  recordThirdPartyMcpToolActivity(
    input: ThirdPartyMcpToolActivity,
  ): Promise<void>;
};
