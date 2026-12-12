import { randomUUID } from 'node:crypto';
import {
  hasSendNotificationRules,
  notificationLiveTurnRequired,
} from '../../application/core-tools/send-notification.js';
import type { AgentId } from '../../domain/agent/agent.js';
import type { AppId } from '../../domain/app/app.js';
import { resolveConversationRoute } from './runtime-app-routes.js';
import {
  dispatchCallableAgentTool,
  type CallableAgentToolManifestEntry,
} from '../../application/core-tools/callable-agent-tools.js';
import { runDurablePermissionInteraction } from '../../application/interactions/durable-interaction-handler.js';
import { permissionTurnIntent } from '../../application/interactions/pending-interaction-permission-envelope.js';
import { executionAdmissionForAgent } from '../../application/agents/agent-execution-admission.js';
import { reviewedMcpReadBindingsForRuntimeAccess } from '../../application/agents/agent-tool-runtime-rules.js';
import { synthesizeHostPermissionSuggestions } from '../../application/permissions/permission-suggestion-synthesis.js';
import { RUNTIME_EVENT_TYPES } from '../../domain/events/runtime-event-types.js';
import type {
  PermissionApprovalRequest,
  UserQuestionRequest,
} from '../../domain/types.js';
import type { InlineAgentLoopLaneInput } from '../../runtime/agent-inline.js';
import { resolveWorkspaceFolderPath } from '../../platform/workspace-folder.js';
import { memoryAgentIdForWorkspaceFolder } from '../../memory/app-memory-boundaries.js';
import {
  PERMISSION_CLASSIFIER_MAX_STRING_LENGTH as CLASSIFIER_MAX,
  consultPermissionClassifierBeforePrompt,
  permissionPromotionHintCount,
  recordHumanPermissionPromotionSignal,
  type PermissionClassifierRuntimeConfig,
} from '../../runtime/permission-classifier.js';
import {
  loadAgentAccessSnapshot,
  resolveTurnSemanticCapabilitiesFromSnapshot,
  resolveTurnSelectedMcpServerIdsFromSnapshot,
  resolveTurnSelectedSkillContextFromSnapshot,
  resolveTurnToolPolicyFromSnapshot,
} from '../../runtime/group-run-context.js';
import { createCoreToolRegistry } from '../../runtime/core-tools/registry.js';
import { createCoreToolSchemas } from '../../runtime/core-tools/schemas.js';
import {
  permissionDecisionEventType,
  permissionDecisionName,
  permissionTelemetryContext,
} from '../../runtime/ipc-permission-telemetry.js';
import {
  sanitizeIpcToolInput,
  toolInputMaxDepthForTool,
} from '../../runtime/ipc-tool-input-sanitization.js';
import {
  coordinatePermissionDecision,
  findPermissionRoute,
  missingPermissionRouteReason,
} from '../../runtime/permission-decision-coordinator.js';
import type { CorePermissionGate } from '../../runtime/core-tools/core-tool-permission-coordinator.js';
import {
  ToolExecutionClassifier,
  ToolExecutionPolicyService,
} from '../../shared/tool-execution-policy-service.js';
import type { ChannelWiring } from './channel-wiring-types.js';
import { resolveInlineCallableAgentManifest } from './inline-callable-agent-tools.js';
import { createInlineMcpActivityRecorder } from './inline-agent-loop-mcp-activity.js';
import { publishInlinePermissionEvent } from './inline-agent-loop-permission-events.js';
import { createInlineAgentTaskLifecycle } from './inline-agent-task-lifecycle.js';
import type {
  InlineAgentLoopToolWiringInput,
  InlineCoreToolHostDeps,
  InlineCoreToolSupport,
  InlineCoreTools,
  InlineNotification,
} from './inline-agent-loop-tool-types.js';
import * as remember from './inline-permission-memory.js';
import { createInlineToolSuccessLedger } from './inline-tool-success-ledger.js';

let inlineCoreToolHostDeps: InlineCoreToolHostDeps | undefined;

export async function createInlineCoreToolsForRun(
  laneInput: InlineAgentLoopLaneInput,
  support: InlineCoreToolSupport,
): Promise<ReturnType<typeof createInlineCoreTools>> {
  const deps = inlineCoreToolHostDeps;
  if (!deps) throw new Error('Inline core tool host is not configured.');
  return createInlineCoreTools(
    laneInput,
    support,
    await resolveInlineCallableAgentManifest(
      laneInput,
      deps.getAgentRepository(),
      deps.getPermissionRuntimeSettings().agents,
      deps.getConversationRoutes(),
      deps.getAgentAccessPreset(laneInput.group.folder) !== 'locked' &&
        deps.createTaskLifecycleBackend(laneInput) != null,
      deps.warn,
    ),
  );
}

export function createInlineCoreTools(
  laneInput: InlineAgentLoopLaneInput,
  support: InlineCoreToolSupport,
  callableAgentManifest: readonly CallableAgentToolManifestEntry[] = [],
): InlineCoreTools {
  const deps = inlineCoreToolHostDeps;
  if (!deps) throw new Error('Inline core tool host is not configured.');
  const run = laneInput.input;
  const activeRunId = laneInput.correlationRunId ?? run.runId;
  const permissionSettings = deps.getPermissionRuntimeSettings();
  const autoModeModel = permissionSettings.permissions.autoMode.model;
  const permissionRuntimeConfig: PermissionClassifierRuntimeConfig = {
    ...(autoModeModel ? { autoModeModel } : {}),
    memoryExtractorModel: permissionSettings.memory.llm.models.extractor,
  };
  const approvedCapabilityIds =
    permissionSettings.agents?.[laneInput.group.folder]?.capabilities?.map(
      ({ id }) => id,
    ) ?? [];
  const reviewedMcpReadBindings = reviewedMcpReadBindingsForRuntimeAccess({
    runtimeAccess: run.runtimeAccess,
    semanticCapabilities: run.semanticCapabilities,
  });
  const yoloMode = run.yoloMode ?? permissionSettings.permissions.yoloMode;
  const toolSuccessLedger = run.toolRules?.length
    ? createInlineToolSuccessLedger()
    : undefined;
  const taskLifecycleBackend = deps.createTaskLifecycleBackend(laneInput);
  const executionAdmission = () =>
    executionAdmissionForAgent({
      agentId:
        run.agentId ?? memoryAgentIdForWorkspaceFolder(laneInput.group.folder),
      getAgentRepository: deps.getAgentRepository,
    });
  const projectedCallableAgents =
    taskLifecycleBackend &&
    run.parentTaskId == null &&
    run.toolPolicyRules?.includes('AgentDelegation') &&
    run.hideAuthorityTools !== true &&
    deps.getAgentAccessPreset(laneInput.group.folder) !== 'locked'
      ? callableAgentManifest
      : [];
  const callableAgentTaskLifecycleBackend = projectedCallableAgents.length
    ? deps.createTaskLifecycleBackend(laneInput, 'AgentDelegation')
    : undefined;
  // The host gate's route check and safety judge, shared by remote MCP calls
  // and core tools so both lanes get the same answer as the IPC path.
  const consultInlineClassifier = (
    request: PermissionApprovalRequest,
    toolInput: unknown,
    signal?: AbortSignal,
  ) => {
    const classifierInput = sanitizeIpcToolInput(
      toolInput,
      CLASSIFIER_MAX,
      toolInputMaxDepthForTool(request.toolName),
    );
    const promotionRepository = deps.getPermissionPromotionRepository();
    return consultPermissionClassifierBeforePrompt({
      permissionMode: run.permissionMode,
      requestFamily: 'tool',
      appId: run.appId,
      agentId: run.agentId,
      agentFolder: laneInput.group.folder,
      runId: activeRunId,
      jobId: run.jobId,
      conversationId: run.chatJid,
      threadId: run.threadId,
      correlationId: request.requestId,
      actor: { kind: 'system', source: 'permission' },
      intentSource: 'operator_message',
      turnIntentSummary: run.prompt,
      canonicalToolName: request.toolName,
      toolInput: classifierInput.toolInput,
      toolInputRedactedPaths: classifierInput.redactedPaths,
      toolInputTruncatedPaths: classifierInput.truncatedPaths,
      policyDecisionReason:
        request.decisionReason ?? 'Human approval is required.',
      approvedCapabilityIds,
      workspaceRoot: resolveWorkspaceFolderPath(laneInput.group.folder),
      reviewedMcpReadBindings,
      yoloMode: permissionSettings.permissions.yoloMode,
      suggestions: request.suggestions,
      ...(promotionRepository
        ? { promotion: { repository: promotionRepository } }
        : {}),
      classifierConfig: permissionRuntimeConfig,
      signal,
      publishRuntimeEvent: deps.publishRuntimeEvent,
      classifierConsult: deps.classifierConsult,
    });
  };
  const permissionGate: CorePermissionGate = {
    routeRefusal: (toolName) =>
      findPermissionRoute({
        routes: deps.getConversationRoutes(),
        targetJid: run.chatJid,
        agentId:
          run.agentId ??
          memoryAgentIdForWorkspaceFolder(laneInput.group.folder),
        threadId: run.threadId ?? undefined,
        providerAccountId: laneInput.group.providerAccountId,
      })
        ? undefined
        : missingPermissionRouteReason(toolName),
    ...(run.permissionMode !== 'ask'
      ? {
          consultClassifier: (request: PermissionApprovalRequest) =>
            consultInlineClassifier(request, request.toolInput),
        }
      : {}),
  };
  const registry = createCoreToolRegistry({
    context: {
      sourceAgentFolder: laneInput.group.folder,
      conversationId: run.chatJid,
      appId: run.appId,
      agentId:
        run.agentId ?? memoryAgentIdForWorkspaceFolder(laneInput.group.folder),
      providerAccountId: laneInput.group.providerAccountId,
      threadId: run.threadId,
      runId: activeRunId,
      jobId: run.jobId,
      runLeaseToken: run.runLeaseToken,
      runLeaseFencingVersion: run.runLeaseFencingVersion,
      isScheduledJob: run.isScheduledJob,
      memoryDefaultScope: run.memoryDefaultScope,
      memoryUserId: run.memoryUserId,
      memoryBlock: run.memoryContextBlock,
      turnPrompt: run.prompt,
      allowedToolRules: run.toolPolicyRules,
      ...(toolSuccessLedger
        ? { toolRules: run.toolRules, toolSuccessLedger }
        : {}),
      yoloMode,
      permissionMode: run.permissionMode,
      accessPreset: deps.getAgentAccessPreset(laneInput.group.folder),
      fixedImageRestricted: run.hideAuthorityTools === true,
    },
    sendMessage: deps.sendMessage,
    sendNotification: deps.notificationForTurn(laneInput),
    ...(deps.getFileArtifactStore
      ? { getFileArtifactStore: deps.getFileArtifactStore }
      : {}),
    requestUserAnswer: deps.requestUserAnswer,
    requestPermissionApproval: deps.requestPermissionApproval,
    permissionGate,
    publishRuntimeEvent: deps.publishRuntimeEvent,
    emitAgentOutput: laneInput.emitOutput,
    onPermissionPromptStarted: (request) =>
      laneInput.jobActivity.beginPermissionRequest(
        request.requestId,
        request.toolName,
      ),
    onPermissionPromptFinished: (request) =>
      laneInput.jobActivity.finishPermissionRequest(request.requestId),
    taskLifecycleBackend,
    executionAdmission,
    ...(callableAgentTaskLifecycleBackend && projectedCallableAgents.length
      ? {
          callableAgentManifest: projectedCallableAgents,
          dispatchCallableAgent: (
            entry: CallableAgentToolManifestEntry,
            args: Record<string, unknown>,
          ) =>
            dispatchCallableAgentTool({
              args,
              entry,
              backend: callableAgentTaskLifecycleBackend,
              narration: {
                sourceAgentFolder: laneInput.group.folder,
                deps,
                isScheduledJob: run.isScheduledJob === true,
              },
              revalidate: async (expected) =>
                (
                  await resolveInlineCallableAgentManifest(
                    laneInput,
                    deps.getAgentRepository(),
                    deps.getPermissionRuntimeSettings().agents,
                    deps.getConversationRoutes(),
                    true,
                    deps.warn,
                  )
                ).some(
                  (current) =>
                    current.toolName === expected.toolName &&
                    current.targetAgentId === expected.targetAgentId,
                ),
            }),
        }
      : {}),
    evaluateToolPreChecks: support.evaluateToolPreChecks,
    evaluateToolPolicy: support.evaluateToolPolicy,
    formatMemorySearchResponse: support.formatMemorySearchResponse,
    formatMemoryWriteResponse: support.formatMemoryWriteResponse,
    schemas: createCoreToolSchemas(support.schemaFactory),
  });
  const classifier = new ToolExecutionClassifier();
  const policy = new ToolExecutionPolicyService();
  const repository = deps.getMcpServerRepository();
  const recordThirdPartyMcpToolActivity =
    repository && run.appId
      ? createInlineMcpActivityRecorder({
          repository,
          appId: run.appId,
          agentId: run.agentId,
          runId: activeRunId,
          mcpServers: laneInput.mcpServers,
          publishRuntimeEvent: deps.publishRuntimeEvent,
          onSuccess: (toolName) => toolSuccessLedger?.recordSuccess(toolName),
        })
      : async () => {
          throw new Error('Inline MCP audit repository is unavailable.');
        };
  return {
    ...registry,
    authorizeThirdPartyMcpTool: async (name, toolInput, context) => {
      context?.signal?.throwIfAborted();
      const admissionFailure = await executionAdmission();
      if (admissionFailure) return { allowed: false, reason: admissionFailure };
      const toolRuleDenial = toolSuccessLedger
        ? support.evaluateToolPreChecks({
            toolName: name,
            toolInput,
            memoryBlock: run.memoryContextBlock ?? '',
            yoloMode,
            toolRules: run.toolRules,
            successLedger: toolSuccessLedger,
          })
        : null;
      if (toolRuleDenial) {
        const error = toolRuleDenial.error ?? {
          category: 'permission' as const,
          isRetryable: false as const,
          message: toolRuleDenial.reason,
        };
        const [, serverName = '', toolName = name] = name.split('__');
        await recordThirdPartyMcpToolActivity({
          serverName,
          toolName,
          toolInput,
          outcome: 'failure',
          latencyMs: 0,
          resultClass:
            error.category === 'validation' ? 'invalid_request' : 'denied',
          structuredError: error,
        });
        return {
          allowed: false,
          reason: JSON.stringify(error),
        };
      }
      const precheck = support.evaluateToolPreChecks({
        toolName: name,
        toolInput,
        memoryBlock: run.memoryContextBlock ?? '',
        yoloMode,
      });
      const decision = support.evaluateToolPolicy({
        classifier,
        policy,
        toolName: name,
        toolInput,
        context: {
          conversationId: run.chatJid,
          threadId: run.threadId,
          jobId: run.jobId,
          isScheduledJob: run.isScheduledJob,
          yoloMode,
        },
        allowedToolRules: [
          ...(run.toolPolicyRules ?? []),
          ...laneInput.mcpServers.flatMap(
            ({ autoApproveToolNames }) => autoApproveToolNames,
          ),
        ],
      });
      const permissionRequestId = `permission-${randomUUID()}`;
      const suggestions = synthesizeHostPermissionSuggestions(name, toolInput);
      const displayToolInput = sanitizeIpcToolInput(
        toolInput,
        undefined,
        toolInputMaxDepthForTool(name),
      );
      // The same full view the IPC request carries, so the rails and the
      // judge see the whole action rather than the trimmed display copy.
      const classifierView = sanitizeIpcToolInput(
        toolInput,
        CLASSIFIER_MAX,
        toolInputMaxDepthForTool(name),
      );
      const request: PermissionApprovalRequest & {
        toolInputRedactedPaths?: string[];
        toolInputTruncatedPaths?: string[];
      } = {
        requestId: permissionRequestId,
        requestFamily: 'tool',
        sourceAgentFolder: laneInput.group.folder,
        appId: run.appId,
        agentId: run.agentId,
        providerAccountId: laneInput.group.providerAccountId,
        jobId: run.jobId,
        runId: activeRunId,
        runLeaseToken: run.runLeaseToken,
        runLeaseFencingVersion: run.runLeaseFencingVersion,
        targetJid: run.chatJid,
        threadId: run.threadId,
        ...(!run.isScheduledJob && run.memoryUserId
          ? { senderId: run.memoryUserId, personId: run.memoryUserId }
          : {}),
        toolName: name,
        displayName: name,
        description: 'Call a selected remote MCP tool.',
        ...permissionTurnIntent(run.prompt),
        decisionReason: decision.reason,
        closestRule: decision.closestRule,
        toolInput: toolInput as Record<string, unknown>,
        toolInputSanitized: displayToolInput.altered,
        toolInputSanitizedPaths: displayToolInput.alteredPaths,
        classifierToolInput: classifierView.toolInput,
        ...(classifierView.redactedPaths.length > 0
          ? { toolInputRedactedPaths: classifierView.redactedPaths }
          : {}),
        ...(classifierView.truncatedPaths.length > 0
          ? { toolInputTruncatedPaths: classifierView.truncatedPaths }
          : {}),
        suggestions,
      };
      const promotionRepository = deps.getPermissionPromotionRepository();
      const coordinatedDecision = await coordinatePermissionDecision({
        request,
        routeRefusal: () => permissionGate.routeRefusal(name),
        hardDenyReason: precheck?.reason,
        accessPreset: deps.getAgentAccessPreset(laneInput.group.folder),
        fixedImageRestricted: run.hideAuthorityTools === true,
        reviewedRuleDecision: decision,
        // prettier-ignore
        ...remember.inlinePermissionMemoryInputs({ run, laneInput, request, deps }),
        // prettier-ignore
        humanDecisionProjection: remember.inlineScheduledProjection({ run, deps }),
        skipClassifierVerdictCache: true,
        ...(run.permissionMode !== 'ask'
          ? {
              consultClassifier: () =>
                consultInlineClassifier(request, toolInput, context?.signal),
            }
          : {}),
        tail: async (permissionTailContext) => {
          const classifierDecision = permissionTailContext.classifierDecision;
          const promotionHintCount = classifierDecision?.denylistHit
            ? undefined
            : (classifierDecision?.promotionHintCount ??
              (await permissionPromotionHintCount({
                promotion: promotionRepository
                  ? { repository: promotionRepository }
                  : undefined,
                appId: run.appId,
                agentFolder: laneInput.group.folder,
                canonicalToolName: name,
                toolInput,
                suggestions: request.suggestions,
              })));
          request.promotionHintCount = promotionHintCount;
          request.decisionOptions ??= request.suggestions
            ? promotionHintCount
              ? ['allow_persistent_rule', 'allow_once', 'cancel']
              : ['allow_once', 'allow_persistent_rule', 'cancel']
            : ['allow_once', 'cancel'];
          // prettier-ignore
          const interaction = await runDurablePermissionInteraction({
            request,
            sourceAgentFolder: laneInput.group.folder,
            // prettier-ignore
            rememberContext: await remember.inlinePermissionRememberContext({ run, laneInput, request, deps, canonicalRoot: permissionTailContext.canonicalRoot }),
            beforePrompt: async () => {
              laneInput.jobActivity.beginPermissionRequest(
                request.requestId,
                request.toolName,
              );
              await laneInput.emitOutput({
                status: 'success',
                result: null,
                interactionBoundary: 'user_interaction',
              });
              await publishInlinePermissionEvent(
                deps,
                request,
                RUNTIME_EVENT_TYPES.PERMISSION_REQUESTED,
                permissionTelemetryContext(request, {
                  sourceAgentFolder: laneInput.group.folder,
                  decision: 'requested',
                }),
              );
            },
            prompt: deps.requestPermissionApproval,
            afterDecision: async (permissionDecision) => {
              await publishInlinePermissionEvent(
                deps,
                request,
                permissionDecisionEventType(permissionDecision),
                permissionTelemetryContext(request, {
                  sourceAgentFolder: laneInput.group.folder,
                  decision: permissionDecisionName(permissionDecision),
                  decisionMode: permissionDecision.mode,
                  decidedBy: permissionDecision.decidedBy,
                }),
              );
              if (permissionDecision.approved) {
                await publishInlinePermissionEvent(
                  deps,
                  request,
                  RUNTIME_EVENT_TYPES.PERMISSION_RESUMED,
                  permissionTelemetryContext(request, {
                    sourceAgentFolder: laneInput.group.folder,
                    decision: 'resumed',
                    decisionMode: permissionDecision.mode,
                  }),
                );
              }
              await publishInlinePermissionEvent(
                deps,
                request,
                RUNTIME_EVENT_TYPES.PERMISSION_FINAL_OUTCOME,
                permissionTelemetryContext(request, {
                  sourceAgentFolder: laneInput.group.folder,
                  decision: permissionDecisionName(permissionDecision),
                  approved: permissionDecision.approved,
                  decisionMode: permissionDecision.mode,
                }),
              );
              await remember.inlineRememberSettlement(permissionDecision, deps);
            },
          }).finally(() => laneInput.jobActivity.finishPermissionRequest(request.requestId));
          // prettier-ignore
          if (interaction.kind === 'delivery_failure') throw new Error(`Couldn't deliver the approval prompt: ${interaction.failure.userMessage}`);
          if (interaction.resolved)
            recordHumanPermissionPromotionSignal({
              repository: promotionRepository,
              appId: request.appId,
              agentFolder: laneInput.group.folder,
              request,
              decision: interaction.decision,
            });
          return interaction.resolved
            ? interaction.decision
            : {
                approved: false,
                mode: 'cancel' as const,
                reason: 'Remote MCP permission request was denied.',
              };
        },
      });
      // prettier-ignore
      await remember.auditInlineScheduledProjection(request, coordinatedDecision, deps);
      return coordinatedDecision.approved
        ? { allowed: true }
        : {
            allowed: false,
            reason:
              coordinatedDecision.reason ??
              'Remote MCP permission request was denied.',
          };
    },
    recordThirdPartyMcpToolActivity,
  };
}
export function wireInlineAgentLoopTools(
  input: InlineAgentLoopToolWiringInput,
): {
  requestPermissionApproval: ChannelWiring['requestPermissionApproval'];
  requestUserAnswer: ChannelWiring['requestUserAnswer'];
} {
  const reject = (kind: 'permission' | 'question'): never => {
    input.warn(
      { kind },
      'Rejecting interaction IPC on a worker without live-turn callbacks',
    );
    throw new Error(
      'This worker cannot receive provider interaction callbacks. Retry on a live-turn worker.',
    );
  };
  const requestPermissionApproval = (request: PermissionApprovalRequest) =>
    input.interactionsEnabled
      ? input.channelWiring.requestPermissionApproval(request)
      : Promise.reject(reject('permission'));
  const requestUserAnswer = (request: UserQuestionRequest) =>
    input.interactionsEnabled
      ? input.channelWiring.requestUserAnswer(request)
      : Promise.reject(reject('question'));
  inlineCoreToolHostDeps = {
    warn: input.warn,
    recordDecision: input.recordDecision,
    notificationForTurn: (lane) => notificationForTurn(input, lane),
    sendMessage: (jid, text, messageOptions) =>
      input.channelWiring.sendMessage(jid, text, {
        durability: 'required',
        throwOnMissing: true,
        ...(messageOptions ? { messageOptions } : {}),
      }),
    ...(input.getFileArtifactStore
      ? { getFileArtifactStore: input.getFileArtifactStore }
      : {}),
    requestPermissionApproval,
    requestUserAnswer,
    getAgentAccessPreset: input.getAgentAccessPreset,
    getConversationRoutes: input.app.getConversationRoutes,
    getPermissionRuntimeSettings: input.getPermissionRuntimeSettings,
    getMcpServerRepository: input.getMcpServerRepository ?? (() => undefined),
    getAgentRepository: input.getAgentRepository ?? (() => undefined),
    getPermissionPromotionRepository:
      input.getPermissionPromotionRepository ?? (() => undefined),
    getPermissionDecisionMemoryRepository:
      input.getPermissionDecisionMemoryRepository,
    classifierConsult: input.classifierConsult,
    createTaskLifecycleBackend: (laneInput, authorityToolName) =>
      createInlineAgentTaskLifecycle({
        laneInput,
        authorityToolName,
        repository: input.getAsyncTaskRepository?.(),
        runRepository: input.opsRepository,
        getConversationRoutes: input.app.getConversationRoutes,
        resolveExecutionProviderId: input.app.resolveExecutionProviderId,
        resolveRunAccess: async (agentId) => {
          const turnContext = laneInput.input.appId
            ? { appId: laneInput.input.appId, agentId }
            : undefined;
          const accessSnapshot = await loadAgentAccessSnapshot(
            input,
            turnContext,
          );
          const toolPolicy = resolveTurnToolPolicyFromSnapshot(accessSnapshot);
          const selectedSkills =
            resolveTurnSelectedSkillContextFromSnapshot(accessSnapshot);
          const semanticCapabilities =
            resolveTurnSemanticCapabilitiesFromSnapshot(accessSnapshot);
          return {
            toolPolicyRules: toolPolicy.toolPolicyRules,
            runtimeAccess: toolPolicy.runtimeAccess,
            attachedSkillSourceIds: selectedSkills.ids,
            selectedSkillDisplays: selectedSkills.displays,
            attachedMcpSourceIds: resolveTurnSelectedMcpServerIdsFromSnapshot(
              accessSnapshot,
              {
                conversationId: laneInput.group.conversationId,
                threadId: laneInput.input.threadId ?? undefined,
              },
            ),
            semanticCapabilities,
            accessSnapshot,
          };
        },
        buildRunOptions: async (agentId, runAccess) => {
          const skillContext = laneInput.input.appId
            ? {
                appId: laneInput.input.appId,
                agentId,
              }
            : undefined;
          return {
            credentialBroker: await input.app.getCredentialBroker(),
            skillRepository: input.getSkillRepository?.(),
            skillArtifactStore: input.getSkillArtifactStore?.(),
            skillContext,
            accessSnapshot: runAccess.accessSnapshot,
            mcpServerRepository: input.getMcpServerRepository?.(),
            capabilitySecretRepository: input.getCapabilitySecretRepository?.(),
            mcpContext: skillContext,
            mcpHostnameLookup: input.mcpHostnameLookup,
            mcpDnsValidationCache: input.getMcpDnsValidationCache?.(),
            publishRuntimeEvent: input.publishRuntimeEvent,
            executionAdapter:
              input.executionAdapter ?? input.app.executionAdapter,
            executionAdapters:
              input.executionAdapters ?? input.app.executionAdapters,
            runnerSandboxProvider: input.app.runnerSandboxProvider,
            asyncTaskRepositoryAvailable: Boolean(
              input.getAsyncTaskRepository?.(),
            ),
          };
        },
      }),
    ...(input.publishRuntimeEvent
      ? {
          publishRuntimeEvent: async (event) => {
            await input.publishRuntimeEvent?.(event);
          },
        }
      : {}),
  };
  return { requestPermissionApproval, requestUserAnswer };
}

function notificationForTurn(
  {
    app,
    channelWiring,
    interactionsEnabled,
    getAgentAccessPreset,
  }: InlineAgentLoopToolWiringInput,
  lane: InlineAgentLoopLaneInput,
): InlineNotification | undefined {
  const { input: run, group, signal } = lane;
  const runId = lane.correlationRunId ?? run.runId;
  const { appId, agentId, chatJid } = run;
  if (
    !interactionsEnabled ||
    run.isScheduledJob ||
    run.jobId ||
    run.parentTaskId ||
    run.disableTools ||
    run.hideAuthorityTools ||
    process.env.GANTRY_NO_PERMISSION_TOOLS === '1' ||
    !appId ||
    !agentId ||
    !runId ||
    appId !== channelWiring.getRuntimeAppId() ||
    !hasSendNotificationRules(run.toolPolicyRules)
  )
    return;
  const currentOrigin = () => {
    if (signal.aborted || getAgentAccessPreset(group.folder) === 'locked')
      return;
    const route = resolveConversationRoute(
      app.getConversationRoutes(),
      chatJid,
      run.threadId,
      agentId,
      group.providerAccountId,
      group.conversationId,
    );
    if (
      !route ||
      route.folder !== group.folder ||
      route.providerAccountId !== group.providerAccountId
    )
      return;
    return {
      appId: appId as AppId,
      agentId: agentId as AgentId,
      runId,
      chatJid,
      providerAccountId: route.providerAccountId,
    };
  };
  if (!currentOrigin()) return;
  return async (notification) => {
    const origin = currentOrigin();
    if (!origin) return notificationLiveTurnRequired;
    return channelWiring.sendNotification(notification, origin);
  };
}
