import type { PendingInteractionRepository } from '../../domain/ports/worker-coordination.js';
import { decisionForMode } from '../../domain/permission-decision.js';
import type {
  PermissionApprovalDecision,
  PermissionApprovalRequest,
  PermissionCallbackClaim,
  PermissionCallbackClaimReference,
  PermissionCallbackScope,
  PermissionRecoveryEnvelope,
  PermissionRememberCode,
} from '../../domain/types.js';
import { agentIdForFolder } from '../../domain/agent/agent-folder-id.js';
import { systemPrincipal } from '../../domain/identity/principal-ref.js';
import {
  parsePermissionRememberContext,
  type PermissionRememberContext,
} from '../permissions/human-decision-learning.js';
import {
  decodePermissionDecisionCode,
  type DecodedPermissionDecisionCode,
} from '../permissions/permission-remember-codec.js';
import type { PermissionInteractionDecisionInput } from './pending-interaction-grants.js';
import type { PendingInteractionResolutionOutcome } from './pending-interaction-resolution.js';
import {
  permissionRequestFromPayload,
  readDurablePermissionFullView,
  type DurablePermissionFullView,
} from './pending-interaction-permission-envelope.js';
import {
  isAllowedPermissionApproverIdentity,
  permissionClaimReference,
  samePermissionClaim,
} from './pending-interaction-permission-claim.js';

interface PermissionCallbackResolutionInput {
  kind: 'permission';
  sourceAgentFolder: string;
  requestId: string;
  appId: string;
  runId?: string | null;
  status: 'resolved' | 'cancelled';
  resolution: Record<string, unknown>;
  approverRef?: string | null;
  permissionCallbackClaim: PermissionCallbackClaimReference;
}

interface PermissionCallbackBackend {
  repository: PendingInteractionRepository;
  executionAdmission?: (agentId?: string) => Promise<string | undefined>;
  applyDecision: (
    input: PermissionInteractionDecisionInput,
  ) => Promise<boolean>;
  resolve: (input: PermissionCallbackResolutionInput) => Promise<boolean>;
  resolveOutcome?: (
    input: PermissionCallbackResolutionInput,
  ) => Promise<PendingInteractionResolutionOutcome>;
  learn?: (claim: PermissionCallbackClaimReference) => Promise<void>;
  warn?: (context: Record<string, unknown>, message: string) => void;
}

let backend: PermissionCallbackBackend | null = null;

export function configurePendingInteractionPermissionCallbacks(
  next: PermissionCallbackBackend | null,
): void {
  backend = next;
}

export async function replayPersistedPermissionDecisionForRequest(input: {
  appId?: string | null;
  sourceAgentFolder: string;
  requestId: string;
}): Promise<PermissionApprovalDecision | null> {
  const active = backend;
  if (!active) return null;
  const appId = input.appId || 'default';
  try {
    const group = await active.repository.findPendingPermissionPromptByMember({
      appId,
      sourceAgentFolder: input.sourceAgentFolder,
      requestId: input.requestId,
    });
    if (!group) return null;
    const claim = group.prompt.claim;
    if (!claim) return null;
    if (
      claim.scope.appId !== appId ||
      claim.scope.sourceAgentFolder !== input.sourceAgentFolder
    ) {
      throw new Error(
        'Persisted permission claim scope does not match request',
      );
    }
    const member = group.members.find(
      (candidate) => candidate.requestId === input.requestId,
    );
    const request = member
      ? permissionRequestFromPayload(member.payload)
      : null;
    if (!request) {
      throw new Error('Persisted permission member request is missing');
    }
    return recoveredPermissionDecision({ request, claim });
  } catch (err) {
    active.warn?.(
      { err, requestId: input.requestId },
      'Failed to replay persisted permission decision',
    );
    throw err;
  }
}

export interface DurablePermissionInteractionContext {
  scope: PermissionCallbackScope;
  requestId: string;
  sourceAgentFolder: string;
  targetJid: string | null;
  approvalContextJid: string | null;
  threadId: string | null;
  decisionPolicy: PermissionApprovalRequest['decisionPolicy'] | null;
  decisionOptions: PermissionRecoveryEnvelope['renderedDecisionOptions'];
  externalPromptMessageId: string | null;
  externalPromptProvider: string | null;
  externalPromptConversationId: string | null;
  externalPromptThreadId: string | null;
  providerAliases: string[];
  request: PermissionApprovalRequest;
  claim?: PermissionCallbackClaim;
  fullView?: DurablePermissionFullView;
}

export async function findDurablePermissionInteractionByRequestId(input: {
  scope: PermissionCallbackScope;
  providerAlias?: string;
}): Promise<DurablePermissionInteractionContext | null> {
  const active = backend;
  if (!active) return null;
  try {
    const group = await active.repository.findPendingPermissionPrompt({
      scope: input.scope,
    });
    if (!group) return null;
    const { prompt } = group;
    if (
      prompt.appId !== input.scope.appId ||
      prompt.sourceAgentFolder !== input.scope.sourceAgentFolder ||
      prompt.interactionId !== input.scope.interactionId
    ) {
      return null;
    }
    const providerAliases = [
      ...new Set([
        ...prompt.providerAliases,
        ...(prompt.claim?.match.providerAliases ?? []),
      ]),
    ];
    if (input.providerAlias && !providerAliases.includes(input.providerAlias)) {
      return null;
    }
    const fullView = readDurablePermissionFullView(prompt.fullView);
    return {
      scope: input.scope,
      requestId: prompt.interactionId,
      sourceAgentFolder: prompt.sourceAgentFolder,
      targetJid: prompt.envelope.targetJid,
      approvalContextJid: prompt.envelope.approvalContextJid,
      threadId: prompt.envelope.threadId,
      decisionPolicy: prompt.envelope.decisionPolicy,
      decisionOptions: prompt.envelope.renderedDecisionOptions,
      externalPromptMessageId: prompt.externalPromptMessageId,
      externalPromptProvider: prompt.externalPromptProvider,
      externalPromptConversationId: prompt.externalPromptConversationId,
      externalPromptThreadId: prompt.externalPromptThreadId,
      providerAliases,
      request: prompt.envelope.renderedRequest,
      ...(prompt.claim ? { claim: prompt.claim } : {}),
      ...(fullView ? { fullView } : {}),
    };
  } catch (err) {
    active.warn?.(
      { err, scope: input.scope },
      'Failed to find durable permission interaction',
    );
    return null;
  }
}

export type PermissionCallbackClaimResult =
  | {
      status: 'claimed';
      claim: PermissionCallbackClaimReference;
      persistedClaim?: PermissionCallbackClaim;
    }
  | { status: 'already_decided'; ownerless?: true }
  | { status: 'retryable' };

export async function claimPermissionInteractionCallback(input: {
  scope: PermissionCallbackScope;
  mode: PermissionCallbackClaim['intent']['mode'];
  approverRef: string;
  matchKind: PermissionCallbackClaim['match']['kind'];
  providerAlias?: string;
  recoveredClaim?: PermissionCallbackClaim;
  claimedAt?: string;
  claimId?: string;
}): Promise<PermissionCallbackClaimResult> {
  const active = backend;
  if (
    !active ||
    !isAllowedPermissionApproverIdentity(input.mode, input.approverRef)
  ) {
    return { status: 'retryable' };
  }
  const claim: PermissionCallbackClaim =
    input.recoveredClaim ??
    ({
      id: input.claimId ?? globalThis.crypto.randomUUID(),
      scope: input.scope,
      intent: {
        mode: input.mode,
        approverRef: input.approverRef,
        decidedAt: input.claimedAt ?? new Date().toISOString(),
      },
      match: {
        kind: input.matchKind,
        canonicalId: input.scope.interactionId,
        providerAliases: input.providerAlias ? [input.providerAlias] : [],
      },
    } satisfies PermissionCallbackClaim);
  if (
    claim.scope.appId !== input.scope.appId ||
    claim.scope.sourceAgentFolder !== input.scope.sourceAgentFolder ||
    claim.scope.interactionId !== input.scope.interactionId ||
    claim.match.canonicalId !== input.scope.interactionId ||
    claim.match.kind !== input.matchKind
  ) {
    return { status: 'retryable' };
  }
  try {
    if (input.recoveredClaim) {
      return {
        status: 'claimed',
        claim: permissionClaimReference(claim),
        persistedClaim: claim,
      };
    }
    const claimed = await active.repository.claimPendingPermissionCallback({
      claim,
    });
    if (claimed) {
      const persistedClaim = claimed.prompt.claim ?? claim;
      return {
        status: 'claimed',
        claim: permissionClaimReference(persistedClaim),
        persistedClaim,
      };
    }
    const current = await active.repository.findPendingPermissionPrompt({
      scope: input.scope,
      includeTerminalSettlement: true,
    });
    if (!current) {
      return input.mode === 'cancel' && input.approverRef === 'system'
        ? { status: 'already_decided', ownerless: true }
        : { status: 'already_decided' };
    }
    return current.prompt.claim || current.prompt.settlementState !== 'open'
      ? { status: 'already_decided' }
      : { status: 'retryable' };
  } catch (err) {
    active.warn?.(
      { err, scope: input.scope },
      'Failed to claim durable permission callback',
    );
    return { status: 'retryable' };
  }
}

export async function releasePermissionInteractionCallback(input: {
  claim: PermissionCallbackClaimReference;
}): Promise<boolean> {
  const active = backend;
  if (!active) return false;
  try {
    return await active.repository.releasePendingPermissionCallback(input);
  } catch (err) {
    active.warn?.(
      { err, claim: input.claim },
      'Failed to release durable permission callback claim',
    );
    return false;
  }
}

export async function settlePermissionInteractionCallback(input: {
  claim: PermissionCallbackClaimReference;
}): Promise<boolean> {
  const active = backend;
  if (!active) return false;
  try {
    return await active.repository.settlePendingPermissionCallback(input);
  } catch (err) {
    active.warn?.(
      { err, claim: input.claim },
      'Failed to settle durable permission callback claim',
    );
    return false;
  }
}

export async function rememberSettlementForClaim(
  claim: PermissionCallbackClaimReference,
): Promise<{
  context: PermissionRememberContext;
  resolution: DecodedPermissionDecisionCode;
} | null> {
  const active = backend;
  if (!active) return null;
  const group = await active.repository.findPendingPermissionPrompt({
    scope: claim.scope,
    includeTerminalSettlement: true,
  });
  if (!group?.prompt.claim || !samePermissionClaim(group.prompt.claim, claim)) {
    return null;
  }
  const context = parsePermissionRememberContext(
    group.members[0]?.payload.rememberContext,
  );
  const request = group.members[0]
    ? permissionRequestFromPayload(group.members[0].payload)
    : null;
  const resolution = request
    ? effectivePermissionDecisionCode(request, group.prompt.claim.intent.mode)
    : null;
  return context && resolution
    ? {
        context,
        resolution: {
          mode: resolution.mode,
          ...(resolution.remember ? { remember: resolution.remember } : {}),
        },
      }
    : null;
}

export function effectivePermissionDecisionCode(
  request: PermissionApprovalRequest,
  code: string,
):
  | (DecodedPermissionDecisionCode & {
      effectiveRememberCode?: PermissionRememberCode;
    })
  | null {
  const decoded = decodePermissionDecisionCode(code);
  if (!decoded) return null;
  const rememberCode = decoded.remember
    ? (code as PermissionRememberCode)
    : null;
  return rememberCode && request.cardAffordances?.offered.includes(rememberCode)
    ? { ...decoded, effectiveRememberCode: rememberCode }
    : { mode: decoded.mode };
}

function effectivePermissionClaimReference(
  claim: PermissionCallbackClaim,
  effectiveRememberCode?: PermissionRememberCode,
): PermissionCallbackClaimReference {
  return {
    ...permissionClaimReference(claim),
    ...(effectiveRememberCode ? { effectiveRememberCode } : {}),
  };
}

type RecoveredAnswer = {
  claim: PermissionCallbackClaimReference;
  reason?: string | null;
};

// Both copies may observe the same persisted claim before the first tap has
// finished applying it. Join that work, leaving crash recovery free to retry.
const applyingClaims = new Map<string, Promise<boolean>>();
export function resolveDurablePermissionInteractionByRequestId(
  input: RecoveredAnswer,
): Promise<boolean> {
  const id = input.claim.id;
  const pending = applyingClaims.get(id);
  if (pending) return pending;
  const result = applyRecoveredAnswer(input).finally(() =>
    applyingClaims.delete(id),
  );
  applyingClaims.set(id, result);
  return result;
}

async function applyRecoveredAnswer(input: RecoveredAnswer): Promise<boolean> {
  const active = backend;
  if (!active) return false;
  let authorityApplied = false;
  try {
    const group = await active.repository.findPendingPermissionPrompt({
      scope: input.claim.scope,
    });
    if (!group) return false;
    if (
      !group.prompt.claim ||
      !samePermissionClaim(group.prompt.claim, input.claim)
    ) {
      return false;
    }
    if (group.prompt.memberCount !== 1 || group.members.length !== 1) {
      await releasePermissionInteractionCallback({ claim: input.claim });
      return false;
    }
    for (const member of group.members) {
      if (
        !member.sourceAgentFolder ||
        member.sourceAgentFolder !== input.claim.scope.sourceAgentFolder ||
        !member.requestId
      ) {
        await releasePermissionInteractionCallback({ claim: input.claim });
        return false;
      }
    }

    for (const member of group.members) {
      const requestId = member.requestId!;
      const sourceAgentFolder = member.sourceAgentFolder!;
      const request = permissionRequestFromPayload(member.payload);
      const rowClaim = group.prompt.claim;
      if (!request || !rowClaim) return false;
      let decision = recoveredPermissionDecision({
        request,
        claim: rowClaim,
        reason: input.reason,
      });
      const executionFailure = decision.approved
        ? await active.executionAdmission?.(
            request.agentId ?? agentIdForFolder(sourceAgentFolder),
          )
        : undefined;
      if (executionFailure) {
        decision = {
          ...decisionForMode(request, 'cancel', decision.decidedBy),
          permissionCallbackClaim: decision.permissionCallbackClaim,
          reason: executionFailure,
        };
      }
      const decisionClaim = decision.permissionCallbackClaim!;
      try {
        try {
          await active.learn?.(decisionClaim);
        } catch (err) {
          active.warn?.(
            { err, claim: decisionClaim },
            'Failed to learn remembered permission decision',
          );
        }
        const applied = await active.applyDecision({
          request,
          sourceAgentFolder,
          decision,
          actor: systemPrincipal(
            decision.decidedBy ?? rowClaim.intent.approverRef ?? 'permission',
          ),
          appId: input.claim.scope.appId,
          runId: member.runId,
          runLeaseToken: member.runLeaseToken,
          runLeaseFencingVersion: member.runLeaseFencingVersion,
          toolName: request.toolName,
          requestId,
        });
        if (!applied) {
          if (!authorityApplied) {
            await releasePermissionInteractionCallback({ claim: input.claim });
          }
          return false;
        }
        authorityApplied = true;
        const resolutionInput = {
          kind: 'permission',
          sourceAgentFolder,
          requestId,
          appId: input.claim.scope.appId,
          runId: member.runId,
          status: decision.mode === 'cancel' ? 'cancelled' : 'resolved',
          resolution: {
            approved: decision.approved,
            mode: decision.mode,
            reason: decision.reason ?? input.reason ?? null,
            updatedPermissions: decision.updatedPermissions ?? null,
            decisionClassification: decision.decisionClassification ?? null,
          },
          approverRef: decision.decidedBy ?? rowClaim.intent.approverRef,
          permissionCallbackClaim: decisionClaim,
        } as const;
        let resolutionOutcome = await resolvePermissionInteraction(
          active,
          resolutionInput,
        );
        if (resolutionOutcome === 'retryable_error') {
          resolutionOutcome = await resolvePermissionInteraction(
            active,
            resolutionInput,
          );
        }
        if (resolutionOutcome !== 'resolved') return false;
      } catch (err) {
        active.warn?.(
          { err, claim: input.claim, requestId },
          'Failed to settle durable permission interaction',
        );
        return false;
      }
    }
    return true;
  } catch (err) {
    active.warn?.(
      { err, claim: input.claim },
      'Failed to resolve durable permission interaction',
    );
    if (!authorityApplied) {
      await releasePermissionInteractionCallback({ claim: input.claim });
    }
    return false;
  }
}

async function resolvePermissionInteraction(
  active: PermissionCallbackBackend,
  input: PermissionCallbackResolutionInput,
): Promise<PendingInteractionResolutionOutcome> {
  if (active.resolveOutcome) return active.resolveOutcome(input);
  return (await active.resolve(input)) ? 'resolved' : 'rejected';
}

function recoveredPermissionDecision(input: {
  request: PermissionApprovalRequest;
  claim: PermissionCallbackClaim;
  reason?: string | null;
}): PermissionApprovalDecision {
  const decoded = effectivePermissionDecisionCode(
    input.request,
    input.claim.intent.mode,
  );
  if (!decoded) throw new Error('Persisted permission decision is malformed');
  const decision = decisionForMode(
    input.request,
    decoded.mode,
    input.claim.intent.approverRef,
  );
  return {
    ...decision,
    permissionCallbackClaim: effectivePermissionClaimReference(
      input.claim,
      decoded.effectiveRememberCode,
    ),
  };
}
