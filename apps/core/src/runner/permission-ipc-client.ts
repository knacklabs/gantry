import fs from 'fs';
import path from 'path';
import { randomUUID } from 'node:crypto';

import { nowIso, nowMs } from '../shared/time/datetime.js';
import {
  buildPermissionResponseSignaturePayload,
  createSignedIpcRequestEnvelope,
  hasValidIpcResponseSignature,
} from '../shared/ipc-signing.js';
import { isPlainObject } from '../shared/object.js';
import { persistentPermissionUpdates } from '../shared/permission-tool-rules.js';
import {
  getPermissionTimeoutMs,
  NO_PERMISSION_TIMEOUT_MS,
} from '../shared/permission-timeout.js';
import {
  hasIpcRequestClaimMarker,
  ipcInteractionAuthEnvelopeOptions,
  ipcInteractionUnclaimableReason,
  type IpcRequestClaimProbe,
} from '../shared/ipc-interaction-lifetime.js';
import { writePrivateFileSync } from '../shared/private-fs.js';
import { IPC_CANCELLATION_RETENTION_TTL_MS } from '../shared/ipc-cancellation-lifetime.js';
import { publicGantryToolNameForSdkTool } from '../shared/agent-tool-references.js';
import type { SemanticCapabilityDefinition } from '../shared/semantic-capabilities.js';
import type { JobPermissionOutcome } from '../shared/unprojected-access.js';
import type { RailProvenance } from '../domain/permission-lane.js';
import {
  DEFAULT_IPC_RESPONSE_POLL_MS,
  waitForIpcResponseFile,
} from './ipc-response-wait.js';

// Provider-neutral file-IPC permission-approval client. Writes a signed
// permission-request JSON under <workspaceIpcDir>/permission-requests/<id>.json
// and waits on <workspaceIpcDir>/permission-responses/ for the host's signed
// decision. The HOST side (apps/core/src/runtime/ipc.ts) watches these dirs and
// creates the durable `pending_interactions` row (idempotency-keyed) BEFORE the
// provider prompt renders — so any runner that writes this file inherits the
// plan's human-in-the-loop durability guarantee. The payload shape mirrors the
// host request contract. Adapters can supply their runtime environment or use
// the process-environment entry point; both share the same request lifecycle.

const DEFAULT_RUNNER_APP_ID = 'default';

export interface PermissionIpcRuntimeEnv {
  appId: string;
  agentId: string;
  chatJid: string;
  providerAccountId?: string;
  jobId: string;
  jobName: string;
  jobRunId: string;
  jobRunLeaseToken: string;
  jobRunLeaseFencingVersion: string;
  ipcAuthToken: string;
  ipcResponseVerifyKey: string;
  ipcResponseKeyId: string;
  agentRunHandle?: string;
  permissionRequestTimeoutMs: number;
  permissionLane?: 'interactive' | 'autonomous';
  permissionMode?: 'ask' | 'auto' | 'auto_strict';
  senderId?: string;
  senderIsControlApprover?: boolean;
  turnIntentSummary?: string;
  resolveWorkspaceIpcDir: (agentFolder: string) => string;
}

export interface PermissionDecisionResult {
  approved: boolean;
  mode?: 'allow_once' | 'allow_persistent_rule' | 'cancel';
  decidedBy?: string;
  source?:
    | 'durable_rule'
    | 'birthright'
    | 'deterministic_policy'
    | 'auto_classifier'
    | 'cached_classifier'
    | 'trusted_root'
    | 'human_once'
    | 'human_persistent';
  railProvenance?: RailProvenance;
  repeatableForFutureRuns?: boolean;
  reason?: string;
  risk_level?: 'low' | 'medium' | 'high' | 'critical';
  risk_category?:
    | 'destructive'
    | 'privileged'
    | 'secret'
    | 'network'
    | 'filesystem'
    | 'benign';
  updatedPermissions?: unknown[];
  decisionClassification?: 'user_temporary' | 'user_permanent' | 'user_reject';
  jobPermissionOutcome?: JobPermissionOutcome;
  unprojectedAccessIdentity?: string;
}

export interface PermissionApprovalRequestOptions {
  appId?: string;
  agentId?: string;
  agentFolder: string;
  toolName: string;
  title?: string;
  displayName?: string;
  description?: string;
  decisionReason?: string;
  closestRule?: {
    rule: string;
    reason: string;
  };
  blockedPath?: string;
  toolInput?: unknown;
  hostInjectedCommandPrefix?: string;
  invocationId?: string;
  toolUseID?: string;
  agentID?: string;
  suggestions?: unknown[];
  decisionOptions?: readonly string[];
  semanticCapabilityDefinitions?: Record<string, SemanticCapabilityDefinition>;
  targetJid?: string;
  threadId?: string;
  signal?: AbortSignal;
  claimProbe?: IpcRequestClaimProbe;
}

const CANCELLED_PERMISSION_REASON = 'Permission request cancelled.';
const inFlightPermissionWaits = new Map<string, string>();
export function inFlightPermissionRequests(): {
  count: number;
  toolNames: string[];
} {
  return {
    count: inFlightPermissionWaits.size,
    toolNames: [...new Set(inFlightPermissionWaits.values())],
  };
}
export function requestPermissionApproval(
  options: PermissionApprovalRequestOptions,
): Promise<PermissionDecisionResult> {
  return requestPermissionApprovalViaIpc(
    buildPermissionIpcRuntimeEnv(),
    options,
  );
}
function readEnv(name: string): string {
  return process.env[name]?.trim() || '';
}

function resolveWorkspaceIpcDir(agentFolder: string): string {
  const base = readEnv('GANTRY_IPC_DIR');
  if (!base) {
    throw new Error('Missing required environment variable: GANTRY_IPC_DIR');
  }
  if (path.basename(base) === agentFolder) {
    return base;
  }
  return path.join(base, agentFolder);
}

function buildPermissionIpcRuntimeEnv(): PermissionIpcRuntimeEnv {
  const jobId = readEnv('GANTRY_JOB_ID');
  const permissionLane =
    readEnv('GANTRY_PERMISSION_LANE') === 'interactive'
      ? 'interactive'
      : 'autonomous';
  return {
    appId: readEnv('GANTRY_APP_ID') || 'default',
    agentId: readEnv('GANTRY_AGENT_ID'),
    chatJid: readEnv('GANTRY_CHAT_JID'),
    providerAccountId: readEnv('GANTRY_PROVIDER_ACCOUNT_ID') || undefined,
    jobId,
    jobName: readEnv('GANTRY_JOB_NAME'),
    jobRunId: readEnv('GANTRY_JOB_RUN_ID'),
    jobRunLeaseToken: readEnv('GANTRY_JOB_RUN_LEASE_TOKEN'),
    jobRunLeaseFencingVersion: readEnv('GANTRY_JOB_RUN_LEASE_FENCING_VERSION'),
    ipcAuthToken: readEnv('GANTRY_IPC_AUTH_TOKEN'),
    ipcResponseVerifyKey: readEnv('GANTRY_IPC_RESPONSE_VERIFY_KEY'),
    ipcResponseKeyId: readEnv('GANTRY_IPC_RESPONSE_KEY_ID'),
    agentRunHandle: readEnv('GANTRY_AGENT_RUN_HANDLE') || undefined,
    permissionRequestTimeoutMs: getPermissionTimeoutMs(permissionLane),
    permissionLane,
    permissionMode:
      readEnv('GANTRY_PERMISSION_MODE') === 'ask'
        ? 'ask'
        : readEnv('GANTRY_PERMISSION_MODE') === 'auto_strict'
          ? 'auto_strict'
          : 'auto',
    senderId: jobId ? undefined : readEnv('GANTRY_MEMORY_USER_ID') || undefined,
    senderIsControlApprover:
      readEnv('GANTRY_MEMORY_REVIEWER_IS_CONTROL_APPROVER') === '1',
    turnIntentSummary: readEnv('GANTRY_TURN_INTENT_SUMMARY') || undefined,
    resolveWorkspaceIpcDir,
  };
}

export async function requestPermissionApprovalViaIpc(
  env: PermissionIpcRuntimeEnv,
  options: PermissionApprovalRequestOptions,
): Promise<PermissionDecisionResult> {
  let pendingRequestId: string | undefined;
  try {
    const appId = options.appId?.trim() || env.appId || DEFAULT_RUNNER_APP_ID;
    const agentId = options.agentId?.trim() || env.agentId;
    const targetJid = options.targetJid?.trim() || env.chatJid;
    const agentFolder = options.agentFolder;
    const permissionLane =
      env.permissionLane === 'interactive' ? 'interactive' : 'autonomous';
    const workspaceIpcDir = env.resolveWorkspaceIpcDir(agentFolder);
    const permissionRequestsDir = path.join(
      workspaceIpcDir,
      'permission-requests',
    );
    const permissionResponsesDir = path.join(
      workspaceIpcDir,
      'permission-responses',
    );
    fs.mkdirSync(permissionRequestsDir, { recursive: true });
    fs.mkdirSync(permissionResponsesDir, { recursive: true });
    const requestId = `perm-${randomUUID()}`;
    const responseNonce = randomUUID();
    const requestPath = path.join(permissionRequestsDir, `${requestId}.json`);
    const requestTmpPath = `${requestPath}.tmp`;
    const waitMs = env.permissionRequestTimeoutMs;
    const deadline =
      env.jobId || waitMs <= NO_PERMISSION_TIMEOUT_MS
        ? undefined
        : nowMs() + waitMs;
    const payload = {
      requestId,
      appId,
      ...(agentId ? { agentId } : {}),
      responseNonce,
      sourceAgentFolder: agentFolder,
      ...(targetJid ? { targetJid } : {}),
      ...(env.agentRunHandle ? { runHandle: env.agentRunHandle } : {}),
      ...(env.jobId ? { jobId: env.jobId } : {}),
      ...(env.jobName ? { jobName: env.jobName } : {}),
      ...(env.jobRunId ? { runId: env.jobRunId } : {}),
      ...(env.jobRunLeaseToken ? { runLeaseToken: env.jobRunLeaseToken } : {}),
      ...(env.jobRunLeaseFencingVersion
        ? { runLeaseFencingVersion: Number(env.jobRunLeaseFencingVersion) }
        : {}),
      toolName: options.toolName,
      ...(options.title ? { title: options.title } : {}),
      ...(options.displayName ? { displayName: options.displayName } : {}),
      ...(options.description ? { description: options.description } : {}),
      ...(options.decisionReason
        ? { decisionReason: options.decisionReason }
        : {}),
      ...(options.closestRule ? { closestRule: options.closestRule } : {}),
      ...(options.blockedPath ? { blockedPath: options.blockedPath } : {}),
      ...(isPlainObject(options.toolInput)
        ? { toolInput: options.toolInput }
        : {}),
      ...(options.hostInjectedCommandPrefix
        ? {
            hostInjectedCommandPrefix: options.hostInjectedCommandPrefix,
          }
        : {}),
      ...((options.invocationId ?? options.toolUseID)
        ? { invocationId: options.invocationId ?? options.toolUseID }
        : {}),
      ...(options.toolUseID ? { toolUseID: options.toolUseID } : {}),
      ...(options.agentID ? { agentID: options.agentID } : {}),
      ...(options.suggestions ? { suggestions: options.suggestions } : {}),
      ...(options.decisionOptions
        ? { decisionOptions: options.decisionOptions }
        : {}),
      ...(options.semanticCapabilityDefinitions
        ? {
            semanticCapabilityDefinitions:
              options.semanticCapabilityDefinitions,
          }
        : {}),
      ...(options.threadId ? { threadId: options.threadId } : {}),
      ...(deadline !== undefined
        ? { expiresAt: new Date(deadline).toISOString() }
        : {}),
      ...(env.senderId && env.senderIsControlApprover && !env.jobId
        ? { senderId: env.senderId }
        : {}),
      ...(env.turnIntentSummary
        ? { turnIntentSummary: env.turnIntentSummary.slice(0, 1_500) }
        : {}),
      permissionLane,
      unattended: permissionLane === 'autonomous',
      context: {
        appId,
        ...(agentId ? { agentId } : {}),
        ...(env.providerAccountId
          ? { providerAccountId: env.providerAccountId }
          : {}),
        ...(targetJid ? { chatJid: targetJid } : {}),
        ...(env.jobId ? { jobId: env.jobId } : {}),
        ...(env.jobName ? { jobName: env.jobName } : {}),
        ...(env.jobRunId ? { runId: env.jobRunId } : {}),
        ...(env.jobRunLeaseToken
          ? { runLeaseToken: env.jobRunLeaseToken }
          : {}),
        ...(env.jobRunLeaseFencingVersion
          ? { runLeaseFencingVersion: Number(env.jobRunLeaseFencingVersion) }
          : {}),
        ...(options.threadId ? { threadId: options.threadId } : {}),
        ...(env.ipcResponseKeyId
          ? { responseKeyId: env.ipcResponseKeyId }
          : {}),
      },
      timestamp: nowIso(),
    };
    const envelope = createSignedIpcRequestEnvelope(
      env.ipcAuthToken,
      payload,
      ipcInteractionAuthEnvelopeOptions(deadline === undefined),
    );
    pendingRequestId = requestId;
    inFlightPermissionWaits.set(
      requestId,
      publicGantryToolNameForSdkTool(options.toolName),
    );
    writePrivateFileSync(requestTmpPath, JSON.stringify(envelope, null, 2));
    fs.renameSync(requestTmpPath, requestPath);
    const responsePath = path.join(permissionResponsesDir, `${requestId}.json`);
    const authDeadline =
      deadline === undefined
        ? Date.parse(String(envelope.authExpiresAt))
        : undefined;
    let requestClaimed = false;
    while (deadline === undefined || nowMs() < deadline) {
      if (options.signal?.aborted) {
        cancelPermissionRequest({
          workspaceIpcDir,
          requestPath,
          requestId,
          appId,
          agentId,
          agentFolder,
          threadId: options.threadId,
          ipcAuthToken: env.ipcAuthToken,
        });
        return {
          approved: false,
          decidedBy: 'runtime',
          reason: CANCELLED_PERMISSION_REASON,
          decisionClassification: 'user_reject',
        };
      }
      if (fs.existsSync(responsePath)) {
        return readPermissionResponse({
          responsePath,
          requestId,
          responseNonce,
          verifyKey: env.ipcResponseVerifyKey,
        });
      }
      if (authDeadline !== undefined && !requestClaimed) {
        requestClaimed = hasIpcRequestClaimMarker(
          requestPath,
          options.claimProbe,
        );
        if (!requestClaimed && nowMs() >= authDeadline) {
          fs.rmSync(requestPath, { force: true });
          return {
            approved: false,
            decidedBy: 'runtime',
            reason: ipcInteractionUnclaimableReason('permission'),
            decisionClassification: 'user_reject',
          };
        }
      }
      await waitForIpcResponseFile({
        responsePath,
        deadlineMs: Math.min(
          deadline ?? Infinity,
          nowMs() + DEFAULT_IPC_RESPONSE_POLL_MS,
        ),
      });
    }
    return {
      approved: false,
      decidedBy: 'runtime',
      reason:
        'Timed out waiting for approval. Retry the request when an approver is available.',
      decisionClassification: 'user_reject',
    };
  } catch (err) {
    return {
      approved: false,
      reason:
        err instanceof Error
          ? `Permission request failed: ${err.message}`
          : 'Permission request failed',
    };
  } finally {
    if (pendingRequestId) inFlightPermissionWaits.delete(pendingRequestId);
  }
}

function readPermissionResponse(input: {
  responsePath: string;
  requestId: string;
  responseNonce: string;
  verifyKey: string;
}): PermissionDecisionResult {
  try {
    const raw = JSON.parse(fs.readFileSync(input.responsePath, 'utf-8'));
    fs.unlinkSync(input.responsePath);
    if (
      !raw ||
      typeof raw !== 'object' ||
      (raw as { requestId?: string }).requestId !== input.requestId
    ) {
      return { approved: false, reason: 'Malformed permission response' };
    }
    const responsePayload = buildPermissionResponseSignaturePayload(raw);
    if (
      (raw as { responseNonce?: unknown }).responseNonce !== input.responseNonce
    ) {
      return { approved: false, reason: 'Malformed permission response' };
    }
    if (typeof responsePayload.approved !== 'boolean') {
      return { approved: false, reason: 'Malformed permission response' };
    }
    if (
      !hasValidIpcResponseSignature(
        input.verifyKey,
        raw as Record<string, unknown>,
      )
    ) {
      return {
        approved: false,
        reason: 'Permission response signature verification failed',
      };
    }
    const mode =
      responsePayload.mode === 'allow_once' ||
      responsePayload.mode === 'allow_persistent_rule' ||
      responsePayload.mode === 'cancel'
        ? responsePayload.mode
        : undefined;
    if (responsePayload.approved === true && !mode) {
      return { approved: false, reason: 'Malformed permission response' };
    }
    const decisionClassification =
      responsePayload.decisionClassification === 'user_temporary' ||
      responsePayload.decisionClassification === 'user_permanent' ||
      responsePayload.decisionClassification === 'user_reject'
        ? responsePayload.decisionClassification
        : undefined;
    const sanitizedDecision = {
      approved: responsePayload.approved as boolean,
      mode,
      decisionClassification,
      updatedPermissions: Array.isArray(responsePayload.updatedPermissions)
        ? (responsePayload.updatedPermissions as never)
        : undefined,
    };
    const jobPermissionOutcome = permissionOutcome(
      responsePayload.jobPermissionOutcome,
    );
    const unprojectedAccessIdentity =
      typeof responsePayload.unprojectedAccessIdentity === 'string'
        ? responsePayload.unprojectedAccessIdentity.trim().slice(0, 300)
        : undefined;
    const railProvenance = decodeRailProvenance(responsePayload.railProvenance);
    if (
      jobPermissionOutcome === 'approved_unprojected' &&
      !unprojectedAccessIdentity
    ) {
      return { approved: false, reason: 'Malformed permission response' };
    }
    return {
      approved: sanitizedDecision.approved,
      decidedBy:
        typeof responsePayload.decidedBy === 'string'
          ? responsePayload.decidedBy
          : undefined,
      source: isPermissionDecisionSource(responsePayload.source)
        ? responsePayload.source
        : undefined,
      ...(railProvenance ? { railProvenance } : {}),
      repeatableForFutureRuns:
        typeof responsePayload.repeatableForFutureRuns === 'boolean'
          ? responsePayload.repeatableForFutureRuns
          : undefined,
      reason:
        typeof responsePayload.reason === 'string'
          ? responsePayload.reason
          : undefined,
      risk_level: isPermissionRiskLevel(responsePayload.risk_level)
        ? responsePayload.risk_level
        : undefined,
      risk_category: isPermissionRiskCategory(responsePayload.risk_category)
        ? responsePayload.risk_category
        : undefined,
      mode,
      updatedPermissions: persistentPermissionUpdates(
        sanitizedDecision,
      ) as never,
      decisionClassification,
      ...(jobPermissionOutcome ? { jobPermissionOutcome } : {}),
      ...(unprojectedAccessIdentity ? { unprojectedAccessIdentity } : {}),
    };
  } catch (err) {
    return {
      approved: false,
      reason:
        err instanceof Error
          ? err.message
          : 'Failed to read permission response',
    };
  }
}

function decodeRailProvenance(value: unknown): RailProvenance | undefined {
  if (
    !isPlainObject(value) ||
    !isRailSignal(value.signal) ||
    typeof value.reason !== 'string' ||
    !value.reason.trim()
  ) {
    return undefined;
  }
  return { signal: value.signal, reason: value.reason };
}

function isRailSignal(value: unknown): value is RailProvenance['signal'] {
  return (
    value === 'destructive' ||
    value === 'egress' ||
    value === 'privileged' ||
    value === 'secret_path' ||
    value === 'out_of_trusted_root' ||
    value === 'unsupported_meta_executor'
  );
}

function permissionOutcome(value: unknown): JobPermissionOutcome | undefined {
  return value === 'approved' ||
    value === 'approved_unprojected' ||
    value === 'denied' ||
    value === 'policy_changed' ||
    value === 'setup_required'
    ? value
    : undefined;
}

function isPermissionDecisionSource(
  value: unknown,
): value is NonNullable<PermissionDecisionResult['source']> {
  return (
    value === 'durable_rule' ||
    value === 'birthright' ||
    value === 'deterministic_policy' ||
    value === 'auto_classifier' ||
    value === 'cached_classifier' ||
    value === 'trusted_root' ||
    value === 'human_once' ||
    value === 'human_persistent'
  );
}

function isPermissionRiskLevel(
  value: unknown,
): value is NonNullable<PermissionDecisionResult['risk_level']> {
  return (
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'critical'
  );
}

function isPermissionRiskCategory(
  value: unknown,
): value is NonNullable<PermissionDecisionResult['risk_category']> {
  return (
    value === 'destructive' ||
    value === 'privileged' ||
    value === 'secret' ||
    value === 'network' ||
    value === 'filesystem' ||
    value === 'benign'
  );
}

function cancelPermissionRequest(input: {
  ipcAuthToken: string;
  workspaceIpcDir: string;
  requestPath: string;
  requestId: string;
  appId: string;
  agentId?: string;
  agentFolder: string;
  threadId?: string;
}): void {
  try {
    fs.unlinkSync(input.requestPath);
    return;
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code !== 'ENOENT') throw err;
  }

  const cancellationsDir = path.join(
    input.workspaceIpcDir,
    'permission-cancellations',
  );
  fs.mkdirSync(cancellationsDir, { recursive: true });
  const cancellationPath = path.join(
    cancellationsDir,
    `${input.requestId}.json`,
  );
  if (fs.existsSync(cancellationPath)) return;
  const cancellationTmpPath = `${cancellationPath}.tmp`;
  const payload = {
    requestId: `perm-cancel-${randomUUID()}`,
    permissionRequestId: input.requestId,
    appId: input.appId,
    ...(input.agentId ? { agentId: input.agentId } : {}),
    sourceAgentFolder: input.agentFolder,
    reason: CANCELLED_PERMISSION_REASON,
    context: {
      appId: input.appId,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.threadId ? { threadId: input.threadId } : {}),
    },
    timestamp: nowIso(),
  };
  const envelope = createSignedIpcRequestEnvelope(input.ipcAuthToken, payload, {
    separateAuthExpiry: true,
    authLifetimeMs: IPC_CANCELLATION_RETENTION_TTL_MS,
    authPurpose: 'cancellation-retention',
  });
  writePrivateFileSync(cancellationTmpPath, JSON.stringify(envelope, null, 2));
  fs.renameSync(cancellationTmpPath, cancellationPath);
}
