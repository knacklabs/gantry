import type {
  ChatInfo,
  Job,
  JobEvent,
  JobRun,
  NewMessage,
  ConversationRoute,
} from './domain-types.js';
import type { InboundOrigin } from '../ports/inbound-events.js';
import type { RuntimeEventType } from '../events/runtime-event-types.js';
import type { ExecutionProviderId } from '../sessions/sessions.js';
import type { RetiredProviderSessionReference } from '../sessions/provider-session-measurement.js';
import type { RunLease } from '../ports/worker-coordination.js';
import type {
  LiveAdmissionInputScope,
  LiveAdmissionWorkItemEnqueueResult,
} from '../ports/live-turns.js';

export interface JobUpsertInput {
  id: string;
  name: string;
  prompt: string;
  model?: string | null;
  schedule_type: Job['schedule_type'];
  schedule_value: string;
  status?: Job['status'];
  session_id?: string | null;
  thread_id?: string | null;
  workspace_key: string;
  created_by?: Job['created_by'];
  created_at?: string;
  updated_at?: string;
  next_run?: string | null;
  last_run?: string | null;
  silent?: boolean;
  cleanup_after_ms?: number;
  timeout_ms?: number;
  max_retries?: number;
  retry_backoff_ms?: number;
  max_consecutive_failures?: number;
  consecutive_failures?: number;
  lease_run_id?: string | null;
  lease_expires_at?: string | null;
  pause_reason?: string | null;
  execution_context?: Job['execution_context'];
  notification_routes?: Job['notification_routes'];
  access_requirements?: Job['access_requirements'];
  setup_state?: Job['setup_state'];
  required_capabilities?: Job['required_capabilities'];
}

export interface JobListFilters {
  appId?: string;
  statuses?: string[];
  workspaceKey?: string;
  threadId?: string | null;
  agentId?: string;
  kind?: 'manual' | 'once' | 'recurring';
  conversationJid?: string;
  limit?: number;
  orderBy?: 'created_at';
  pageAfter?: {
    createdAt: string;
    id: string;
  };
}

export interface SetupPausedJobRecoveryClaim {
  jobId: string;
  expectedSetupCheckedAt: string;
  expectedPauseReason: string;
  nextRun: string;
  setupState: NonNullable<Job['setup_state']>;
}

export interface SetupPausedJobRecoveryRefresh {
  jobId: string;
  expectedSetupCheckedAt: string;
  expectedPauseReason: string;
  setupState: NonNullable<Job['setup_state']>;
}

export interface JobAccessRequirementAppend {
  jobId: string;
  requirement: NonNullable<Job['access_requirements']>[number];
  expectedUpdatedAt: string;
}

export interface JobRunListFilters {
  jobIds?: string[];
  ownerAppId?: string;
}

export interface JobEventListFilters {
  app_id?: string;
  owner_app_id?: string;
  job_id?: string;
  job_ids?: string[];
  run_id?: string;
  // Batched primary read: with first_per_run, ONE query returns the first
  // persisted event per run in run_ids (0126 primary-denial rule).
  run_ids?: string[];
  first_per_run?: boolean;
  event_type?: RuntimeEventType;
  since_id?: number;
  since?: string;
  // 'asc' returns the OLDEST matching events first (primary-denial reads).
  order?: 'asc' | 'desc';
}

export function makeSessionScopeKey(
  agentFolder: string,
  threadId?: string | null,
  scope?: {
    conversationJid?: string | null;
    providerAccountId?: string | null;
    conversationKind?: 'dm' | 'channel';
    userId?: string | null;
    jobId?: string | null;
  },
): string {
  const conversationJid = scope?.conversationJid?.trim();
  const providerAccountId = scope?.providerAccountId?.trim();
  const dmUserId =
    scope?.conversationKind === 'dm' ? scope.userId?.trim() : undefined;
  const normalizedThreadId = threadId?.trim();
  const jobId = scope?.jobId?.trim();
  const parts = [agentFolder];
  if (conversationJid) {
    parts.push(`conversation:${encodeSessionScopeComponent(conversationJid)}`);
  }
  if (providerAccountId) {
    parts.push(
      `provider_account:${encodeSessionScopeComponent(providerAccountId)}`,
    );
  }
  if (dmUserId) {
    parts.push(`user:${encodeSessionScopeComponent(dmUserId)}`);
  }
  if (normalizedThreadId) {
    parts.push(`thread:${encodeSessionScopeComponent(normalizedThreadId)}`);
  }
  if (jobId) {
    parts.push(`job:${encodeSessionScopeComponent(jobId)}`);
  }
  return parts.join('::');
}

function encodeSessionScopeComponent(value: string): string {
  return encodeURIComponent(value);
}

export interface RuntimeChatMetadataRepository {
  storeChatMetadata(
    conversationJid: string,
    timestamp: string,
    name?: string,
    channel?: string,
    isGroup?: boolean,
    options?: { providerAccountId?: string | null },
  ): Promise<void>;
  getAllChats(): Promise<ChatInfo[]>;
}

export interface RuntimeMessageRepository {
  getMessagesByIds(
    scope: LiveAdmissionInputScope,
    ids: readonly string[],
  ): Promise<NewMessage[]>;
  storeMessage(msg: NewMessage): Promise<void>;
  storeMessageWithLiveAdmission?(
    msg: NewMessage,
    admission: {
      appId: string;
      agentId?: string | null;
      providerAccountId?: string | null;
      agentSessionId?: string | null;
      triggerDecision?: Record<string, unknown>;
      sessionCommand?: boolean;
      /** Undefined result means no new admission (receipt replay, drop or stale claim). */
      inboundOrigin?: InboundOrigin;
      now?: string;
    },
  ): Promise<LiveAdmissionWorkItemEnqueueResult | undefined>;
  notifyLiveAdmissionWorkItem?(
    result: LiveAdmissionWorkItemEnqueueResult,
  ): Promise<void>;
  getMessagesSince(
    conversationJid: string,
    sinceCursor: string,
    limit?: number,
    options?: { threadId?: string | null; providerAccountId?: string | null },
  ): Promise<NewMessage[]>;
  getContextMessagesSince?(
    conversationJid: string,
    sinceCursor: string,
    limit?: number,
    options?: { threadId?: string | null; providerAccountId?: string | null },
  ): Promise<NewMessage[]>;
  /** One-row check that the bot sent a message in a thread, as its root, or with an id. */
  hasSentBotMessage?(
    conversationJid: string,
    input: {
      providerAccountId?: string | null;
      threadId?: string;
      externalMessageId?: string;
    },
  ): Promise<boolean>;
  getRecentTopLevelMessagesBefore(
    conversationJid: string,
    before: Pick<NewMessage, 'timestamp' | 'id'>,
    limit?: number,
    options?: { providerAccountId?: string | null },
  ): Promise<NewMessage[]>;
  getFirstThreadMessages(
    conversationJid: string,
    threadId: string,
    limit?: number,
    options?: { providerAccountId?: string | null },
  ): Promise<NewMessage[]>;
  getLatestThreadMessages(
    conversationJid: string,
    threadId: string,
    beforeOrAt: Pick<NewMessage, 'timestamp' | 'id'>,
    limit?: number,
    options?: { providerAccountId?: string | null },
  ): Promise<NewMessage[]>;
  getMessageThreadIds(
    conversationJid: string,
    options?: { providerAccountId?: string | null },
  ): Promise<Array<string | null>>;
  getLastBotMessageTimestamp(
    conversationJid: string,
    options?: { providerAccountId?: string | null },
  ): Promise<string | undefined>;
}

// Validate the row at write time. A guarded write must fail if that row's
// ownership changes or an absent row is inserted before the write completes.
export type ValidateCurrentJob = (job: Job | undefined) => void;

export interface RuntimeJobRepository {
  upsertJob(
    job: JobUpsertInput,
    validateCurrent?: ValidateCurrentJob,
  ): Promise<{ created: boolean; conflict?: true }>;
  getJobById(id: string): Promise<Job | undefined>;
  getAllJobs(): Promise<Job[]>;
  listJobs(filters?: JobListFilters): Promise<Job[]>;
  getRecentJobRuns(limit?: number): Promise<JobRun[]>;
  updateJob(
    id: string,
    updates: Partial<Job>,
    options?: {
      incrementConsecutiveFailures?: boolean;
      validateCurrent?: ValidateCurrentJob;
    },
  ): Promise<void | false>;
  appendJobAccessRequirement(
    input: JobAccessRequirementAppend,
  ): Promise<boolean>;
  resumeSetupPausedJob(input: SetupPausedJobRecoveryClaim): Promise<boolean>;
  refreshSetupPausedJob(input: SetupPausedJobRecoveryRefresh): Promise<boolean>;
  markJobSetupNotified(
    id: string,
    expectedFingerprint: string,
  ): Promise<boolean>;
  deleteJob(id: string): Promise<void>;
  deleteExpiredCompletedOneTimeJobs(nowIso?: string): Promise<number>;
  claimDueJobRunStart(input: {
    jobId: string;
    runId: string;
    executionProviderId: ExecutionProviderId;
    workerId?: string | null;
    leaseOwner?: string | null;
    workerInstanceId: string;
    scheduledFor: string;
    startedAt: string;
    retryCount: number;
    leaseExpiresAt: string;
    requireNextRun?: boolean;
  }): Promise<RunLease | null>;
  settleJobRunLease(input: {
    runId: string;
    leaseToken: string;
    workerInstanceId?: string;
    fencingVersion?: number;
    outcome: 'completed' | 'failed' | 'released';
    allowAlreadySettled?: boolean;
  }): Promise<boolean>;
  updateAgentRunProviderMetadata?(input: {
    runId: string;
    runIds?: string[];
    fenceRunId?: string;
    leaseToken?: string;
    workerInstanceId?: string;
    fencingVersion?: number;
    providerRunId?: string | null;
    providerSessionId?: string | null;
  }): Promise<boolean>;
  releaseStaleJobLeases(nowIso?: string): Promise<ReleasedStaleJobLease[]>;
  createJobRun(run: JobRun): Promise<boolean>;
  completeJobRun(
    runId: string,
    status: JobRun['status'],
    resultSummary?: string | null,
    errorSummary?: string | null,
  ): Promise<void>;
  completeJobRunWithLease?(input: {
    runId: string;
    leaseToken: string;
    workerInstanceId: string;
    fencingVersion: number;
    status: JobRun['status'];
    resultSummary?: string | null;
    errorSummary?: string | null;
  }): Promise<boolean>;
  finalizeJobRunLease?(input: {
    runId: string;
    leaseToken: string;
    workerInstanceId: string;
    fencingVersion: number;
    leaseOutcome: 'completed' | 'failed' | 'released';
    runStatus: JobRun['status'];
    resultSummary?: string | null;
    errorSummary?: string | null;
  }): Promise<boolean>;
  finalizeJobRunWithLease?(input: {
    jobId: string;
    runId: string;
    leaseToken: string;
    workerInstanceId: string;
    fencingVersion: number;
    leaseOutcome: 'completed' | 'failed' | 'released';
    runStatus: JobRun['status'];
    resultSummary?: string | null;
    errorSummary?: string | null;
    jobUpdates: Partial<Job>;
    incrementConsecutiveFailures?: boolean;
  }): Promise<boolean>;
  markJobRunNotified(
    runId: string,
    lease?: {
      leaseToken: string;
      workerInstanceId: string;
      fencingVersion: number;
    },
  ): Promise<boolean>;
  getJobRunById(runId: string): Promise<JobRun | undefined>;
  listJobRuns(
    jobId?: string,
    limit?: number,
    filters?: JobRunListFilters,
  ): Promise<JobRun[]>;
  listLatestJobRunsByJobIds(
    jobIds: readonly string[],
  ): Promise<Map<string, JobRun>>;
  listDeadLetterRuns(limit?: number): Promise<JobRun[]>;
  listRecentJobEvents(
    limit?: number,
    filters?: JobEventListFilters,
  ): Promise<JobEvent[]>;
  // LATEST setup permission prompt per job, including settled ones (the
  // retired prompt's own notice is the current story until resume issues
  // a fresh row). Optional so in-memory fixtures without a prompt store
  // stay valid; callers treat absence as "no prompt known".
  listLatestSetupPromptIds?(
    appId: string,
    jobIds: readonly string[],
  ): Promise<Map<string, string>>;
  // Set-based per-job read for setup delivery notices (window function,
  // one query). Optional: fixtures fall back to listRecentJobEvents.
  listSetupDeliveryEventsPerJob?(
    appId: string,
    jobIds: readonly string[],
    perJobLimit: number,
  ): Promise<JobEvent[]>;
}

export interface ReleasedStaleJobLease {
  jobId: string;
  runId: string | null;
  releasedAt: string;
  runTimedOut: boolean;
  reason: 'lease_expired';
}

export interface RuntimeRouterStateRepository {
  getRouterState(key: string): Promise<string | undefined>;
  setRouterState(key: string, value: string): Promise<void>;
}

export interface RuntimeAgentSessionRepository {
  getAgentTurnContext?(input: {
    appId?: string;
    agentFolder: string;
    executionProviderId: ExecutionProviderId;
    conversationJid: string;
    providerAccountId?: string | null;
    threadId?: string | null;
    conversationKind?: 'dm' | 'channel';
    memoryUserId?: string;
    jobId?: string;
    query?: string;
    hydrateMemory?: boolean;
    hydrationMode?: 'first_visible' | 'full';
    promoteReadyProviderSession?: boolean;
  }): Promise<{
    appId: string;
    agentId: string;
    agentSessionId: string;
    agentSessionResetAt?: string | null;
    providerSessionId?: string;
    externalSessionId?: string;
    latestProviderSessionLocked?: boolean;
    lockedProviderSessionId?: string;
    latestProviderSessionReady?: boolean;
    readyProviderSessionId?: string;
    readyExternalSessionId?: string;
    providerSessionAccessFingerprint?: string;
    contextHighWaterMark?: number;
    compactionDeltaReplay?: {
      status: 'pending' | 'applied' | 'degraded';
      baseCursor?: string;
      lockedAt?: string;
    };
    memoryContextBlock?: string;
  }>;
  markProviderSessionMaintenance?(input: {
    providerSessionId: string;
    agentSessionId: string;
    provider: string;
    externalSessionId: string;
    compactionBaseCursor?: string | null;
  }): Promise<boolean>;
  markProviderSessionDeltaReplay?(input: {
    providerSessionId: string;
    agentSessionId: string;
    provider: string;
    externalSessionId: string;
    status: 'applied' | 'degraded';
    reason?: string;
  }): Promise<void>;
  finishProviderSessionMaintenance?(input: {
    providerSessionId: string;
    agentSessionId: string;
    provider: string;
    externalSessionId: string;
    status: 'active' | 'expired' | 'ready';
  }): Promise<void>;
  setSession(
    agentFolder: string,
    sessionId: string,
    threadId: string | null | undefined,
    metadata: {
      appId?: string;
      executionProviderId: ExecutionProviderId;
      conversationJid?: string;
      providerAccountId?: string | null;
      conversationKind?: 'dm' | 'channel';
      memoryUserId?: string;
      jobId?: string;
      expectedAgentSessionId?: string;
      expectedAgentSessionResetAt?: string | null;
      accessFingerprint?: string;
    },
  ): Promise<boolean | void>;
  expireProviderSession?(input: {
    providerSessionId: string;
    agentSessionId: string;
    provider: string;
    externalSessionId: string;
  }): Promise<void>;
  raiseProviderSessionContextHighWaterMark?(input: {
    providerSessionId: string;
    agentSessionId: string;
    provider: ExecutionProviderId;
    externalSessionId: string;
    expectedAgentSessionResetAt: string | null;
    contextHighWaterMark: number;
  }): Promise<boolean>;
  // Required, never optional: an access-fingerprint change or a missing
  // provider session MUST retire the row (0158 §3, T1-AC6). A repository that
  // cannot retire must not be wired into a live runtime.
  retireProviderSession(input: {
    providerSessionId: string;
    agentSessionId: string;
    provider: ExecutionProviderId;
    externalSessionId: string;
    expectedAgentSessionResetAt: string | null;
  }): Promise<RetiredProviderSessionReference | undefined>;
  createSessionAgentRun?(input: {
    agentSessionId: string;
    executionProviderId: ExecutionProviderId;
    providerSessionId?: string | null;
    cause: 'message' | 'job' | 'control' | 'manual';
  }): Promise<string | undefined>;
  updateAgentRunProviderMetadata?(input: {
    runId: string;
    runIds?: string[];
    fenceRunId?: string;
    leaseToken?: string;
    workerInstanceId?: string;
    fencingVersion?: number;
    providerRunId?: string | null;
    providerSessionId?: string | null;
  }): Promise<boolean>;
  completeSessionAgentRun?(input: {
    runId: string;
    status: 'completed' | 'failed' | 'canceled';
    resultSummary?: string | null;
    errorSummary?: string | null;
  }): Promise<void>;
  deleteSession(
    agentFolder: string,
    threadId?: string | null,
    metadata?: {
      appId?: string;
      conversationJid?: string;
      providerAccountId?: string | null;
      conversationKind?: 'dm' | 'channel';
      memoryUserId?: string;
      agentId?: string;
    },
  ): Promise<readonly RetiredProviderSessionReference[]>;
  deleteSessionsByAgentFolder(agentFolder: string): Promise<void>;
}

export interface RuntimeConversationRouteRepository {
  getConversationRoute(jid: string): Promise<ConversationRoute | undefined>;
  setConversationRoute(jid: string, group: ConversationRoute): Promise<void>;
  deleteConversationRoute(jid: string): Promise<void>;
  getAllConversationRoutes(): Promise<Record<string, ConversationRoute>>;
}
