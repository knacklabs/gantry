import { decisionForMode as domainDecisionForMode } from '../../domain/permission-decision.js';
import type {
  PermissionApprovalDecision,
  PermissionApprovalDecisionMode,
  PermissionApprovalRequest,
  PermissionCallbackClaim,
  PermissionCallbackScope,
  PermissionRememberCode,
} from '../../domain/types.js';
import {
  claimPermissionInteractionCallback,
  effectivePermissionDecisionCode,
  findDurablePermissionInteractionByRequestId,
  resolveDurablePermissionInteractionByRequestId,
  type DurablePermissionInteractionContext,
} from './pending-interaction-permission-callback.js';
import {
  findDurablePermissionInteractionByPromptMessage,
  type DurablePermissionPromptMessageContext,
} from './pending-interaction-prompt-binding.js';

const RETRY_FEEDBACK = 'Could not record the decision. Please retry.';
const ALREADY_ANSWERED = 'This request was already answered.';

export type DurablePermissionRecoveryLocator =
  | {
      kind: 'scope';
      scope: PermissionCallbackScope;
      matchKind: PermissionCallbackClaim['match']['kind'];
      providerAlias: string;
    }
  | {
      kind: 'message';
      appId: string;
      provider: string;
      conversationId: string;
      externalMessageId: string;
      threadId?: string | null;
      providerAlias: string;
    };

export type DurablePermissionRecoveryReceipt =
  | {
      status: 'resolved';
      request: PermissionApprovalRequest;
      decision: PermissionApprovalDecision;
      context: DurablePermissionInteractionContext;
      text?: string;
    }
  | {
      status: 'expired';
      request: null;
      decision: PermissionApprovalDecision;
      text: string;
    };

export interface RecoverDurablePermissionDecisionHooks {
  locator: DurablePermissionRecoveryLocator;
  surfaceJid: string;
  incomingMode: PermissionApprovalDecisionMode | PermissionRememberCode;
  incomingApprover: string;
  authorize: (context: DurablePermissionInteractionContext) => Promise<boolean>;
  terminalize: (receipt: DurablePermissionRecoveryReceipt) => Promise<boolean>;
  feedback: (text: string) => Promise<void>;
}

export type DurablePermissionRecoveryOutcome =
  | 'resolved'
  | 'inactive'
  | 'wrong_surface'
  | 'unauthorized'
  | 'option_unavailable'
  | 'already_decided'
  | 'retryable';

export async function recoverDurablePermissionDecision(
  hooks: RecoverDurablePermissionDecisionHooks,
): Promise<DurablePermissionRecoveryOutcome> {
  const located = await locateDurablePermission(hooks.locator);
  if (!located) {
    await terminalizeExpired(hooks);
    return 'inactive';
  }
  const { durable, prompt } = located;
  if (durable.targetJid !== hooks.surfaceJid) {
    await feedback(hooks, 'This approval request belongs to a different chat.');
    return 'wrong_surface';
  }
  let authorized = false;
  try {
    authorized = await hooks.authorize(durable);
  } catch {
    await feedback(hooks, RETRY_FEEDBACK);
    return 'retryable';
  }
  if (!authorized) {
    await feedback(
      hooks,
      'You are not allowed to decide this permission request.',
    );
    return 'unauthorized';
  }
  const recoveredClaim = durable.claim ?? prompt?.claim;
  const effectiveMode = recoveredClaim?.intent.mode ?? hooks.incomingMode;
  if (!durable.decisionOptions.includes(effectiveMode)) {
    await feedback(hooks, 'This approval option is no longer available.');
    return 'option_unavailable';
  }
  const matchKind =
    recoveredClaim?.match.kind ??
    (hooks.locator.kind === 'scope'
      ? hooks.locator.matchKind
      : prompt!.matchKind);
  const claimed = await claimPermissionInteractionCallback({
    scope: durable.scope,
    mode: hooks.incomingMode,
    approverRef: hooks.incomingApprover,
    matchKind,
    providerAlias: hooks.locator.providerAlias,
    ...(recoveredClaim ? { recoveredClaim } : {}),
  });
  if (claimed.status === 'already_decided') {
    const mode = recoveredClaim?.intent.mode;
    if (!mode) {
      await terminalizeExpired(hooks);
      return 'already_decided';
    }
    const settled = effectivePermissionDecisionCode(durable.request, mode);
    if (!settled) {
      await feedback(hooks, 'This approval option is no longer available.');
      return 'option_unavailable';
    }
    const decision = {
      ...decisionForMode(
        durable.request,
        settled.mode,
        recoveredClaim?.intent.approverRef ?? 'system',
      ),
      ...(recoveredClaim
        ? {
            permissionCallbackClaim: {
              id: recoveredClaim.id,
              scope: recoveredClaim.scope,
              ...(settled.effectiveRememberCode
                ? { effectiveRememberCode: settled.effectiveRememberCode }
                : {}),
            },
          }
        : {}),
    };
    try {
      await hooks.terminalize({
        status: 'resolved',
        request: durable.request,
        decision,
        context: durable,
      });
    } catch {
      // The durable decision remains applied if editing its prompt fails.
    }
    return 'resolved';
  }
  if (claimed.status === 'retryable') {
    await feedback(hooks, RETRY_FEEDBACK);
    return 'retryable';
  }
  const persistedIntent = claimed.persistedClaim ?? recoveredClaim;
  const mode = persistedIntent?.intent.mode ?? effectiveMode;
  const decoded = effectivePermissionDecisionCode(durable.request, mode);
  if (!decoded) {
    await feedback(hooks, 'This approval option is no longer available.');
    return 'option_unavailable';
  }
  const approverRef =
    persistedIntent?.intent.approverRef ?? hooks.incomingApprover;
  const request = durable.request;
  const decision = {
    ...decisionForMode(request, decoded.mode, approverRef),
    permissionCallbackClaim: {
      ...claimed.claim,
      ...(decoded.effectiveRememberCode
        ? { effectiveRememberCode: decoded.effectiveRememberCode }
        : {}),
    },
  };
  const resolved = await resolveDurablePermissionInteractionByRequestId({
    claim: claimed.claim,
  });
  if (!resolved) {
    await feedback(hooks, RETRY_FEEDBACK);
    return 'retryable';
  }
  try {
    await hooks.terminalize({
      status: 'resolved',
      request,
      decision,
      context: durable,
    });
  } catch {
    // The durable decision remains applied if editing its prompt fails.
  }
  return 'resolved';
}

function decisionForMode(
  request: PermissionApprovalRequest,
  mode: PermissionApprovalDecisionMode,
  decidedBy: string,
): PermissionApprovalDecision {
  return domainDecisionForMode(request, mode, decidedBy);
}

async function locateDurablePermission(
  locator: DurablePermissionRecoveryLocator,
): Promise<{
  durable: DurablePermissionInteractionContext;
  prompt?: DurablePermissionPromptMessageContext;
} | null> {
  if (locator.kind === 'scope') {
    const exact = await findDurablePermissionInteractionByRequestId({
      scope: locator.scope,
      providerAlias: locator.providerAlias,
    });
    const durable =
      exact ??
      (await findDurablePermissionInteractionByRequestId({
        scope: locator.scope,
      }));
    if (
      !durable ||
      (!exact &&
        !durable.claim?.match.providerAliases.includes(locator.providerAlias))
    ) {
      return null;
    }
    return { durable };
  }
  const messageLocator = {
    appId: locator.appId,
    provider: locator.provider,
    conversationId: locator.conversationId,
    externalMessageId: locator.externalMessageId,
    ...(locator.threadId ? { threadId: locator.threadId } : {}),
  };
  const exact = await findDurablePermissionInteractionByPromptMessage({
    ...messageLocator,
    providerAlias: locator.providerAlias,
  });
  const prompt =
    exact ??
    (await findDurablePermissionInteractionByPromptMessage(messageLocator));
  if (
    !prompt ||
    (!exact &&
      !prompt.claim?.match.providerAliases.includes(locator.providerAlias))
  ) {
    return null;
  }
  const durable = await findDurablePermissionInteractionByRequestId({
    scope: prompt.scope,
  });
  return durable ? { durable, prompt } : null;
}

async function terminalizeExpired(
  hooks: RecoverDurablePermissionDecisionHooks,
): Promise<void> {
  try {
    await hooks.terminalize({
      status: 'expired',
      request: null,
      decision: {
        approved: false,
        mode: 'cancel',
        decidedBy: 'system',
        reason: 'expired',
      },
      text: ALREADY_ANSWERED,
    });
  } catch {
    // The prompt remains unchanged when the provider cannot edit it.
  }
}

async function feedback(
  hooks: RecoverDurablePermissionDecisionHooks,
  text: string,
): Promise<void> {
  try {
    await hooks.feedback(text);
  } catch {
    // The provider has no second feedback channel after this hook fails.
  }
}
