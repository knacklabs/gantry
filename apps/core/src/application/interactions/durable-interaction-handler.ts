import { stableSha256Json } from '../../shared/stable-hash.js';
import type {
  PermissionApprovalDecision,
  PermissionApprovalRequest,
  PermissionApprovalResult,
  UserQuestionRequest,
  UserQuestionResponse,
} from '../../domain/types.js';
import {
  applyPermissionInteractionDecision,
  cancelPendingQuestionInteractionIfRunLeaseInactive,
  recordPendingInteractionRequested,
  releasePermissionInteractionCallback,
  resolvePendingInteractionRecord,
  resolvePendingInteractionRecordOutcome,
} from './pending-interaction-durability.js';
import type { PendingInteractionResolutionOutcome } from './pending-interaction-resolution.js';
import { durablePermissionRequestSnapshot } from './pending-interaction-permission-envelope.js';
import type { PermissionRememberContext } from '../permissions/human-decision-learning.js';

export { durablePermissionRequestSnapshot } from './pending-interaction-permission-envelope.js';

export interface DurableInteractionOperations {
  record: typeof recordPendingInteractionRequested;
  resolve: typeof resolvePendingInteractionRecord;
  cancelPendingQuestionInteractionIfRunLeaseInactive: typeof cancelPendingQuestionInteractionIfRunLeaseInactive;
}

const defaultOperations: DurableInteractionOperations = {
  record: recordPendingInteractionRequested,
  resolve: resolvePendingInteractionRecord,
  cancelPendingQuestionInteractionIfRunLeaseInactive:
    cancelPendingQuestionInteractionIfRunLeaseInactive,
};

export async function beginDurablePermissionInteraction(input: {
  request: PermissionApprovalRequest;
  sourceAgentFolder: string;
  payload: Record<string, unknown>;
  invocationRun?: string;
  actionHash?: string;
  rememberContext?: PermissionRememberContext;
  callbackRoute?: Record<string, unknown> | null;
  operations?: DurableInteractionOperations;
}): Promise<boolean> {
  const { request } = input;
  const run = input.invocationRun ?? request.runId;
  const scoped = run && request.invocationId;
  // Keep the original transport id for callbacks and cancellation. Retries can
  // have a fresh transport id but must still address the same waiting row.
  const interactionId = scoped
    ? stableSha256Json([
        request.appId ?? 'default',
        request.agentId,
        input.sourceAgentFolder,
        run,
        request.invocationId,
      ])
    : globalThis.crypto.randomUUID();
  const actionHash = scoped
    ? (input.actionHash ??
      stableSha256Json([request.toolName, request.toolInput ?? null]))
    : undefined;
  const recorded = await (input.operations ?? defaultOperations).record({
    interactionId,
    kind: 'permission',
    sourceAgentFolder: input.sourceAgentFolder,
    requestId: input.request.requestId,
    appId: input.request.appId,
    runId: input.request.runId,
    runLeaseToken: input.request.runLeaseToken,
    runLeaseFencingVersion: input.request.runLeaseFencingVersion,
    payload: {
      ...input.payload,
      ...(actionHash ? { actionHash } : {}),
      ...(input.rememberContext
        ? {
            rememberContext: input.rememberContext,
            cardAffordances: input.request.cardAffordances,
          }
        : {}),
    },
    callbackRoute: input.callbackRoute,
  });
  if (!recorded) throw new Error('Permission prompt was not durably recorded');
  if (typeof recorded === 'boolean') return false;
  if (scoped) {
    if (
      !recorded.requestId ||
      recorded.id !== interactionId ||
      recorded.payload.actionHash !== actionHash
    )
      throw new Error(
        'This tool call id was already used for a different action in this run.',
      );
    if (recorded.status !== 'pending')
      throw new Error('This request was already answered.');
    if (recorded.requestId !== request.requestId) {
      request.requestId = recorded.requestId;
      return false;
    }
  }
  return recorded.id === interactionId;
}

export async function finishDurablePermissionInteraction(input: {
  request: PermissionApprovalRequest;
  sourceAgentFolder: string;
  decision: PermissionApprovalDecision;
  updatedPermissions?: PermissionApprovalDecision['updatedPermissions'];
  operations?: DurableInteractionOperations;
}): Promise<boolean> {
  const applied = await applyPermissionInteractionDecision({
    request: input.request,
    sourceAgentFolder: input.sourceAgentFolder,
    decision: input.decision,
    appId: input.request.appId,
    runId: input.request.runId,
    runLeaseToken: input.request.runLeaseToken,
    runLeaseFencingVersion: input.request.runLeaseFencingVersion,
    toolName: input.request.toolName,
    requestId: input.request.requestId,
  });
  if (!applied) {
    await releaseDecisionClaim(input.decision);
    return false;
  }
  return resolveDurablePermissionInteraction(input);
}

export async function resolveDurablePermissionInteraction(input: {
  request: PermissionApprovalRequest;
  sourceAgentFolder: string;
  decision: PermissionApprovalDecision;
  updatedPermissions?: PermissionApprovalDecision['updatedPermissions'];
  operations?: DurableInteractionOperations;
}): Promise<boolean> {
  let outcome = await resolveDurablePermissionInteractionOutcome(input);
  if (outcome === 'retryable_error') {
    outcome = await resolveDurablePermissionInteractionOutcome(input);
  }
  return outcome === 'resolved';
}

export async function resolveDurablePermissionInteractionOutcome(input: {
  request: PermissionApprovalRequest;
  sourceAgentFolder: string;
  decision: PermissionApprovalDecision;
  updatedPermissions?: PermissionApprovalDecision['updatedPermissions'];
  operations?: DurableInteractionOperations;
}): Promise<PendingInteractionResolutionOutcome> {
  const resolution = {
    kind: 'permission',
    sourceAgentFolder: input.sourceAgentFolder,
    requestId: input.request.requestId,
    appId: input.request.appId ?? null,
    runId: input.request.runId ?? null,
    status: input.decision.mode === 'cancel' ? 'cancelled' : 'resolved',
    resolution: {
      approved: input.decision.approved,
      mode: input.decision.mode,
      reason: input.decision.reason ?? null,
      updatedPermissions: input.updatedPermissions ?? null,
      decisionClassification: input.decision.decisionClassification ?? null,
    },
    approverRef: input.decision.decidedBy ?? null,
    permissionCallbackClaim: input.decision.permissionCallbackClaim ?? null,
  } as const;
  if (input.operations) {
    return (await input.operations.resolve(resolution))
      ? 'resolved'
      : 'rejected';
  }
  return resolvePendingInteractionRecordOutcome(resolution);
}

export type DurablePermissionInteractionResult =
  | {
      kind: 'decision';
      began: boolean;
      decision: PermissionApprovalDecision;
      resolved: boolean;
    }
  | {
      kind: 'delivery_failure';
      began: boolean;
      failure: Extract<PermissionApprovalResult, { kind: 'delivery_failure' }>;
      resolved: false;
    };

export async function runDurablePermissionInteraction(input: {
  request: PermissionApprovalRequest;
  sourceAgentFolder: string;
  prompt: (
    request: PermissionApprovalRequest,
  ) => Promise<PermissionApprovalResult>;
  beforePrompt?: () => Promise<void> | void;
  afterDecision?: (
    decision: PermissionApprovalDecision,
  ) => Promise<void> | void;
  skipPromptWhenAlreadyPending?: boolean;
  operations?: DurableInteractionOperations;
  rememberContext?: PermissionRememberContext;
}): Promise<DurablePermissionInteractionResult> {
  const began = await beginDurablePermissionInteraction({
    request: input.request,
    sourceAgentFolder: input.sourceAgentFolder,
    operations: input.operations,
    ...(input.rememberContext
      ? { rememberContext: input.rememberContext }
      : {}),
    payload: {
      sourceAgentFolder: input.sourceAgentFolder,
      requestId: input.request.requestId,
      toolName: input.request.toolName,
      targetJid: input.request.targetJid ?? null,
      agentId: input.request.agentId ?? null,
      jobId: input.request.jobId ?? null,
      request: durablePermissionRequestSnapshot(input.request),
    },
    callbackRoute: null,
  });
  // Default contract is always-prompt (the original behavior): dedup for the
  // general permission flow lives in the record idempotency + requester
  // coalescer, not here. Only setup-pause opts into skip so a deduped
  // readiness check does not re-raise a prompt and can route via `began`.
  if (!began && input.skipPromptWhenAlreadyPending) {
    return {
      kind: 'decision',
      began: false,
      decision: {
        approved: false,
        mode: 'cancel',
        reason: 'A durable permission interaction is already pending.',
      },
      resolved: false,
    };
  }
  await input.beforePrompt?.();
  const result = await input.prompt(input.request);
  if (result.kind === 'delivery_failure') {
    return {
      kind: 'delivery_failure',
      began,
      failure: result,
      resolved: false,
    };
  }
  const decision = result.decision;
  try {
    await input.afterDecision?.(decision);
  } catch (err) {
    await releaseDecisionClaim(decision);
    throw err;
  }
  const resolved = await finishDurablePermissionInteraction({
    request: input.request,
    sourceAgentFolder: input.sourceAgentFolder,
    decision,
    updatedPermissions: decision.updatedPermissions,
    operations: input.operations,
  });
  return { kind: 'decision', began, decision, resolved };
}

async function releaseDecisionClaim(
  decision: PermissionApprovalDecision,
): Promise<void> {
  if (decision.permissionCallbackClaim) {
    await releasePermissionInteractionCallback({
      claim: decision.permissionCallbackClaim,
    });
  }
}

export async function beginDurableQuestionInteraction(input: {
  request: UserQuestionRequest;
  sourceAgentFolder: string;
  payload?: Record<string, unknown>;
  callbackRoute?: Record<string, unknown> | null;
  operations?: DurableInteractionOperations;
}): Promise<boolean> {
  const questionTexts = input.request.questions.map(
    (question) => question.question,
  );
  if (new Set(questionTexts).size !== questionTexts.length) {
    throw new Error(
      'ask_user_question requires unique question text; duplicate question labels are not allowed',
    );
  }
  const operations = input.operations ?? defaultOperations;
  const interactionId = globalThis.crypto.randomUUID();
  const recorded = await recordQuestionInteraction({
    ...input,
    interactionId,
    operations,
  });
  if (!recorded) throw new Error('Question prompt was not durably recorded');
  if (typeof recorded === 'boolean' || recorded.id === interactionId) {
    return true;
  }
  if (recorded.status === 'pending') {
    const terminalized =
      await operations.cancelPendingQuestionInteractionIfRunLeaseInactive({
        id: recorded.id,
        resolution: {
          answers: {},
          reason:
            'Runtime restarted while user question was pending; re-ask required.',
        },
      });
    if (!terminalized) return false;
    const reopened = await recordQuestionInteraction({
      ...input,
      interactionId,
      operations,
    });
    if (!reopened) throw new Error('Question prompt was not durably recorded');
    return typeof reopened !== 'boolean' && reopened.id === interactionId;
  }
  return false;
}

function recordQuestionInteraction(input: {
  interactionId: string;
  request: UserQuestionRequest;
  sourceAgentFolder: string;
  payload?: Record<string, unknown>;
  callbackRoute?: Record<string, unknown> | null;
  operations: DurableInteractionOperations;
}) {
  return input.operations.record({
    interactionId: input.interactionId,
    kind: 'question',
    sourceAgentFolder: input.sourceAgentFolder,
    requestId: input.request.requestId,
    appId: input.request.appId ?? null,
    runId: input.request.runId ?? null,
    runLeaseToken: input.request.runLeaseToken ?? null,
    runLeaseFencingVersion: input.request.runLeaseFencingVersion ?? null,
    payload: {
      ...(input.payload ?? {
        sourceAgentFolder: input.sourceAgentFolder,
        requestId: input.request.requestId,
        questions: input.request.questions.map((question) => question.question),
        targetJid: input.request.targetJid ?? null,
        agentId: input.request.agentId ?? null,
        jobId: input.request.jobId ?? null,
        request: input.request,
      }),
      questionRecoveryEnvelope: {
        version: 1,
        targetJid: input.request.targetJid ?? null,
        threadId: input.request.threadId ?? null,
        request: input.request,
        selections: [],
        completedQuestionIndexes: [],
      },
    },
    callbackRoute:
      input.callbackRoute === undefined
        ? {
            targetJid: input.request.targetJid ?? null,
            threadId: input.request.threadId ?? null,
          }
        : input.callbackRoute,
  });
}

export function finishDurableQuestionInteraction(input: {
  request: UserQuestionRequest;
  sourceAgentFolder: string;
  response: UserQuestionResponse;
  operations?: DurableInteractionOperations;
}): Promise<boolean> {
  return (input.operations ?? defaultOperations).resolve({
    kind: 'question',
    sourceAgentFolder: input.sourceAgentFolder,
    requestId: input.request.requestId,
    appId: input.request.appId ?? null,
    runId: input.request.runId ?? null,
    status: 'resolved',
    resolution: { answers: input.response.answers },
    approverRef: input.response.answeredBy ?? null,
  });
}

export async function runDurableQuestionInteraction(input: {
  request: UserQuestionRequest;
  sourceAgentFolder: string;
  prompt: (request: UserQuestionRequest) => Promise<UserQuestionResponse>;
  beforePrompt?: () => Promise<void> | void;
  operations?: DurableInteractionOperations;
}): Promise<{ response: UserQuestionResponse; resolved: boolean }> {
  const began = await beginDurableQuestionInteraction({
    ...input,
    callbackRoute: null,
  });
  if (!began) {
    return {
      response: {
        requestId: input.request.requestId,
        answers: {},
      },
      resolved: false,
    };
  }
  await input.beforePrompt?.();
  const response = await input.prompt(input.request);
  const resolved = await finishDurableQuestionInteraction({
    request: input.request,
    sourceAgentFolder: input.sourceAgentFolder,
    response,
    operations: input.operations,
  });
  return { response, resolved };
}
