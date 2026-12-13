import type {
  ConversationRoute,
  MessageSendOptions,
  NewMessage,
} from '../domain/types.js';
import { formatMessages } from '../messaging/router.js';
import type { SessionCommandDeps } from '../session/session-commands.js';
import { getGroupBrowserStatus } from './group-browser-status.js';
import { getGroupMemoryStatus } from './group-memory-commands.js';
import {
  createSaveProcedureHandler,
  createSenderCommandPolicy,
  createSessionArchiveHandlers,
  createSessionCompactionHandlers,
} from './group-session-command-state.js';
import { resolveGroupRouteExecutionProviderIdForDeps } from './group-initial-execution-provider.js';
import { createRuntimeModelStatusAccess } from './model-status-store.js';
import { agentIdForFolder } from '../domain/agent/agent-folder-id.js';
import { runDreamingForGroup } from './memory-dreaming-runner.js';
import { createSessionCommandAgentRunners } from './group-session-command-runner.js';
import type {
  GroupProcessOptions,
  GroupProcessingDeps,
  GroupProcessingRepository,
} from './group-processing-types.js';

type MemoryUserIdValue =
  | string
  | undefined
  | (() => Promise<string | undefined>);

export function createGroupProcessingSessionCommandHandlers(input: {
  ops: () => GroupProcessingRepository;
  appId: string;
  defaultModel?: string;
  group: ConversationRoute;
  chatJid: string;
  threadId?: string | null;
  defaultScope: 'user' | 'group';
  memoryUserId?: MemoryUserIdValue;
  collectMemory?: GroupProcessingDeps['collectSessionMemory'];
  deps: GroupProcessingDeps;
  queueJid: string;
  missedMessages: NewMessage[];
  cancelWaitingInput: SessionCommandDeps['cancelWaitingInput'];
  beforeCommand: SessionCommandDeps['beforeCommand'];
  sendCommandNotice: SessionCommandDeps['sendCommandNotice'];
  runAgent: Parameters<typeof createSessionCommandAgentRunners>[0]['runAgent'];
  processOptions: GroupProcessOptions;
  commandOverrideRouteKey: string;
  setTyping: (isTyping: boolean) => Promise<void>;
  sendMessage: (text: string, options?: MessageSendOptions) => Promise<void>;
  buildMessageOptions: (threadId?: string) => MessageSendOptions | undefined;
  triggerPattern: RegExp;
  getDefaultModel: SessionCommandDeps['getDefaultModel'];
  getJobModelDefaults: SessionCommandDeps['getJobModelDefaults'];
  getConfiguredModelProviders: SessionCommandDeps['getConfiguredModelProviders'];
  getModelFamilyOrder: SessionCommandDeps['getModelFamilyOrder'];
  getDefaultPermissionMode: SessionCommandDeps['getDefaultPermissionMode'];
  getMemorySettings: () => {
    enabled: boolean;
    embeddings: { enabled: boolean; provider: string };
  };
}) {
  const { deps, group, appId } = input;
  const resolveMemoryUserId = async () =>
    typeof input.memoryUserId === 'function'
      ? input.memoryUserId()
      : input.memoryUserId;
  const modelStatus = createRuntimeModelStatusAccess(
    group.folder,
    input.threadId,
  );
  const senderCommandPolicy = createSenderCommandPolicy({
    chatJid: input.chatJid,
    group,
    triggerPattern: input.triggerPattern,
  });
  const stateInput = {
    ops: input.ops,
    appId,
    group,
    chatJid: input.chatJid,
    threadId: input.threadId ?? null,
    defaultScope: input.defaultScope,
    memoryUserId: input.memoryUserId,
    collectMemory: input.collectMemory,
    executionAdapter: deps.executionAdapter,
    executionAdapters: deps.executionAdapters,
    resolveExecutionProviderId: () =>
      resolveGroupRouteExecutionProviderIdForDeps({
        group,
        appId,
        defaultModel: input.defaultModel,
        deps,
      }),
    getAsyncTaskRepository: deps.getAsyncTaskRepository,
    publishRuntimeEvent: deps.publishRuntimeEvent,
  };
  return {
    sendMessage: (text: string, options?: MessageSendOptions) =>
      input.sendMessage(text, {
        ...options,
        ...input.buildMessageOptions(options?.threadId),
        hostNotice: options?.hostNotice ?? true,
      }),
    setTyping: input.setTyping,
    ...createSessionCommandAgentRunners({
      runAgent: input.runAgent,
      group,
      chatJid: input.chatJid,
      queueJid: input.queueJid,
      memoryUserId: input.memoryUserId,
      activeThreadId: input.threadId,
      missedMessages: input.missedMessages,
      existingRunId: input.processOptions.existingRunId,
      existingRunLeaseToken: input.processOptions.existingRunLeaseToken,
      existingRunLeaseWorkerInstanceId:
        input.processOptions.existingRunLeaseWorkerInstanceId,
      existingRunLeaseFencingVersion:
        input.processOptions.existingRunLeaseFencingVersion,
    }),
    closeStdin: () => deps.queue.closeStdin(input.queueJid),
    compactionScopeKey: input.queueJid,
    formatMessages,
    getDefaultModel: input.getDefaultModel,
    getJobModelDefaults: input.getJobModelDefaults,
    getConfiguredModelProviders: input.getConfiguredModelProviders,
    getModelFamilyOrder: input.getModelFamilyOrder,
    getGroupModelOverride: () => group.agentConfig?.model,
    setGroupModelOverride: async (
      value: Parameters<GroupProcessingDeps['setGroupModelOverride']>[1],
    ) => deps.setGroupModelOverride(input.commandOverrideRouteKey, value),
    getModelStatus: modelStatus.getStatus,
    getBrowserStatus: () =>
      getGroupBrowserStatus({ group, chatJid: input.chatJid }),
    updateModelStatusSelection: modelStatus.updateSelection,
    getGroupThinkingOverride: () => group.agentConfig?.thinking,
    setGroupThinkingOverride: (
      value: Parameters<GroupProcessingDeps['setGroupThinkingOverride']>[1],
    ) => deps.setGroupThinkingOverride(input.commandOverrideRouteKey, value),
    getGroupPermissionModeOverride: () => group.agentConfig?.permissionMode,
    getDefaultPermissionMode: input.getDefaultPermissionMode,
    ...(deps.remembered
      ? {
          remembered: {
            appId,
            agentFolder: group.folder,
            agentId: group.agentId ?? agentIdForFolder(group.folder),
            conversationKind:
              group.conversationKind === 'dm'
                ? ('dm' as const)
                : ('group' as const),
            resolvePersonId: resolveMemoryUserId,
            service: deps.remembered.service,
            usedBy: deps.remembered.usedBy(appId),
            timezone: deps.remembered.timezone,
          },
        }
      : {}),
    setGroupPermissionModeOverride: (
      value: Parameters<
        GroupProcessingDeps['setGroupPermissionModeOverride']
      >[1],
    ) =>
      deps.setGroupPermissionModeOverride(input.commandOverrideRouteKey, value),
    ...createSessionArchiveHandlers(stateInput),
    ...createSessionCompactionHandlers(stateInput),
    clearCurrentSession: async () =>
      deps.clearSession(group.folder, input.threadId, {
        appId,
        conversationJid: input.chatJid,
        providerAccountId: group.providerAccountId,
        conversationKind: group.conversationKind,
        memoryUserId: await resolveMemoryUserId(),
      }),
    stopCurrentRun: () => deps.queue.stopGroup?.(input.queueJid) ?? false,
    cancelWaitingInput: input.cancelWaitingInput,
    beforeCommand: input.beforeCommand,
    sendCommandNotice: input.sendCommandNotice,
    runMemoryDreaming: async () =>
      runDreamingForGroup({
        folder: group.folder,
        conversationId: input.chatJid,
        userId: await resolveMemoryUserId(),
        activeThreadId: input.threadId ?? undefined,
        defaultScope: input.defaultScope,
      }),
    getMemoryStatus: async () => {
      const memory = input.getMemorySettings();
      return getGroupMemoryStatus(
        {
          folder: group.folder,
          conversationId: input.chatJid,
          userId: await resolveMemoryUserId(),
          threadId: input.threadId,
          defaultScope: input.defaultScope,
        },
        {
          memoryEnabled: memory.enabled,
          embeddings:
            memory.enabled &&
            memory.embeddings.enabled &&
            memory.embeddings.provider !== 'disabled'
              ? 'configured'
              : 'disabled',
        },
      );
    },
    saveProcedure: createSaveProcedureHandler({
      folder: group.folder,
      conversationId: input.chatJid,
      userId: input.memoryUserId,
      defaultScope: input.defaultScope,
      threadId: input.threadId,
      isAdminWrite: true,
    }),
    ...senderCommandPolicy,
  };
}
