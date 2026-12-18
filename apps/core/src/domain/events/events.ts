import type {
  AgentConfigVersionId,
  AgentId,
  LlmProfileId,
} from '../agent/agent.js';
import type { AppId } from '../app/app.js';
import type {
  ConversationId,
  ConversationThreadId,
} from '../conversation/conversation.js';
import type { JobId } from '../jobs/jobs.js';
import type { MessageId } from '../messages/messages.js';
import type { PermissionDecisionId } from '../permissions/permissions.js';
import type {
  SandboxLeaseId,
  WorkspaceSnapshotId,
} from '../sandbox/sandbox.js';
import type {
  AgentSessionId,
  ExecutionProviderId,
  ProviderSessionId,
} from '../sessions/sessions.js';
import type { BrandedId } from '../../shared/ids/branded-id.js';
import type { IsoTimestamp } from '../../shared/time/primitives.js';
import type { RuntimeEventType } from './runtime-event-types.js';
import type { PrincipalRef } from '../identity/principal-ref.js';
import { systemPrincipal } from '../identity/principal-ref.js';
import { sha256Hex } from '../../shared/stable-hash.js';
import { RUNTIME_EVENT_TYPES } from './runtime-event-types.js';

export type AgentRunId = BrandedId<'AgentRunId'>;

// Synthetic run-ids are minted for LLM calls that have no `agent_runs` row
// (permission classification, memory queries, credential brokering). A real
// run id is either `agent-run:<uuid>` or a bare uuid — both satisfy the
// runtime_events -> agent_runs FK; these prefixes never do, so audit writes
// must drop them. Every synthetic minter MUST register its prefix here: the
// permission-classifier LLM client, the per-provider memory-query and
// chat-batch clients, and the spawn-host / turn-tracker credential minters.
export const SYNTHETIC_RUN_ID_PREFIXES = [
  'permission-classifier:',
  'memory-query:',
  'credential-run:',
] as const;

export function isSyntheticRunId(runId: string): boolean {
  return SYNTHETIC_RUN_ID_PREFIXES.some((prefix) => runId.startsWith(prefix));
}
export type RuntimeEventId = number & {
  readonly __brand: 'RuntimeEventId';
};

export type RuntimeResponseMode = 'sse' | 'webhook' | 'both' | 'none';

export interface RuntimeEvent {
  eventId: RuntimeEventId;
  appId: AppId;
  agentId?: AgentId;
  sessionId?: AgentSessionId;
  runId?: AgentRunId;
  jobId?: JobId;
  triggerId?: string;
  conversationId?: ConversationId;
  /**
   * Any of these conversation ids, OR-ed. One jid can map to several
   * conversation rows — the runtime warns
   * `conversation_route_conversation_id_noncanonical` for routes that predate
   * the canonical id — so a single-id filter silently hides events recorded
   * under the older one.
   */
  conversationIds?: ConversationId[];
  threadId?: ConversationThreadId;
  eventType: RuntimeEventType;
  actor: PrincipalRef;
  correlationId?: string;
  responseMode?: RuntimeResponseMode;
  webhookId?: string;
  idempotencyKey?: string;
  payload: unknown;
  createdAt: IsoTimestamp;
}

export interface RuntimeEventPublishInput {
  appId: AppId;
  agentId?: AgentId;
  sessionId?: AgentSessionId;
  runId?: AgentRunId;
  jobId?: JobId;
  triggerId?: string;
  conversationId?: ConversationId;
  /**
   * Any of these conversation ids, OR-ed. One jid can map to several
   * conversation rows — the runtime warns
   * `conversation_route_conversation_id_noncanonical` for routes that predate
   * the canonical id — so a single-id filter silently hides events recorded
   * under the older one.
   */
  conversationIds?: ConversationId[];
  threadId?: ConversationThreadId;
  eventType: RuntimeEventType;
  actor: PrincipalRef;
  correlationId?: string | null;
  responseMode?: RuntimeResponseMode | null;
  webhookId?: string | null;
  idempotencyKey?: string | null;
  payload: unknown;
  createdAt?: IsoTimestamp;
}

export type ProviderSessionHash = BrandedId<'ProviderSessionHash'>;

interface ProviderSessionRetiredEventPayloadBase {
  providerSessionHash: ProviderSessionHash;
  executionProviderId: ExecutionProviderId;
}

export type ProviderSessionRetiredEventPayload =
  | (ProviderSessionRetiredEventPayloadBase & {
      reason: 'ceiling';
      contextHighWaterMark: number;
      cap: number;
    })
  | (ProviderSessionRetiredEventPayloadBase & {
      reason: 'fingerprint' | 'missing' | 'new';
      contextHighWaterMark?: never;
      cap?: never;
    });

export interface ProviderSessionCleanupFailedEventPayload {
  providerSessionHash: ProviderSessionHash;
  executionProviderId: ExecutionProviderId;
  error: string;
  reason?: never;
}

export type ProviderSessionRuntimeEventPublishInput = Omit<
  RuntimeEventPublishInput,
  'eventType' | 'payload' | 'actor' | 'responseMode'
> &
  (
    | {
        eventType: typeof RUNTIME_EVENT_TYPES.SESSION_PROVIDER_RETIRED;
        payload: ProviderSessionRetiredEventPayload;
      }
    | {
        eventType: typeof RUNTIME_EVENT_TYPES.SESSION_PROVIDER_CLEANUP_FAILED;
        payload: ProviderSessionCleanupFailedEventPayload;
      }
  );

export function hashProviderSessionExternalId(
  externalSessionId: string,
): ProviderSessionHash {
  return sha256Hex(externalSessionId) as ProviderSessionHash;
}

export async function publishProviderSessionRuntimeEvent(
  publish:
    | ((event: RuntimeEventPublishInput) => Promise<unknown> | void)
    | undefined,
  input: ProviderSessionRuntimeEventPublishInput,
): Promise<void> {
  if (!publish) return;
  await publish({
    ...input,
    actor: systemPrincipal('runtime'),
    responseMode: 'none',
  });
}

export interface RuntimeEventFilter {
  appId: AppId;
  afterEventId?: RuntimeEventId;
  /** One-based, 50-event browser audit page; newest timestamp first, then id.
   * limit may include a lookahead row. Omitted for ascending runtime cursor reads.
   */
  auditPage?: number;
  agentId?: AgentId;
  sessionId?: AgentSessionId;
  runId?: AgentRunId;
  jobId?: JobId;
  triggerId?: string;
  conversationId?: ConversationId;
  /**
   * Any of these conversation ids, OR-ed. One jid can map to several
   * conversation rows — the runtime warns
   * `conversation_route_conversation_id_noncanonical` for routes that predate
   * the canonical id — so a single-id filter silently hides events recorded
   * under the older one.
   */
  conversationIds?: ConversationId[];
  threadId?: ConversationThreadId;
  eventTypes?: RuntimeEventType[];
  limit?: number;
}

export type UsageGroupBy = 'agent' | 'api_key' | 'model' | 'day';

export interface NormalizedUsageEventPayload {
  usage: {
    inputTokens: number;
    outputTokens: number;
    model?: string;
    provider?: string;
  };
  modelAlias?: string;
  providerId?: string | null;
  apiKeyId?: string;
  usageEventId?: string;
}

export interface UsageQuery {
  appId: AppId;
  from: IsoTimestamp;
  to: IsoTimestamp;
  agentId?: AgentId;
  apiKeyId?: string;
  runId?: AgentRunId;
  jobId?: JobId;
  model?: string;
  groupBy?: UsageGroupBy;
}

export interface UsageAggregate {
  requestCount: number;
  inputTokens: number;
  outputTokens: number;
  agentId?: string;
  apiKeyId?: string;
  model?: string;
  day?: string;
}

export interface AgentRun {
  id: AgentRunId;
  appId: AppId;
  agentId: AgentId;
  configVersionId: AgentConfigVersionId;
  sessionId?: AgentSessionId;
  conversationId?: ConversationId;
  /**
   * Any of these conversation ids, OR-ed. One jid can map to several
   * conversation rows — the runtime warns
   * `conversation_route_conversation_id_noncanonical` for routes that predate
   * the canonical id — so a single-id filter silently hides events recorded
   * under the older one.
   */
  conversationIds?: ConversationId[];
  threadId?: ConversationThreadId;
  messageId?: MessageId;
  jobId?: JobId;
  llmProfileId: LlmProfileId;
  executionProviderId: ExecutionProviderId;
  providerRunId?: string;
  providerSessionId?: ProviderSessionId;
  workerId?: string;
  leaseOwner?: string;
  leaseExpiresAt?: IsoTimestamp;
  permissionDecisionIds: PermissionDecisionId[];
  sandboxLeaseId?: SandboxLeaseId;
  workspaceSnapshotId?: WorkspaceSnapshotId;
  cause: 'message' | 'job' | 'control' | 'manual';
  status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled';
  createdAt: IsoTimestamp;
  startedAt?: IsoTimestamp;
  endedAt?: IsoTimestamp;
  resultSummary?: string;
  errorSummary?: string;
}
