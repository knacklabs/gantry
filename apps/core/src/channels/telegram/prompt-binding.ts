import {
  bindPendingPermissionInteractionMessage,
  DurableInteractionPersistenceError,
} from '../../application/interactions/pending-interaction-durability.js';
import type {
  PermissionApprovalDecision,
  PermissionApprovalRequest,
  PermissionCallbackScope,
} from '../../domain/types.js';
import { logger } from '../../infrastructure/logging/logger.js';
import { resolveInteractionSettlementDelayMs } from '../interaction-settlement.js';
import { permissionDecisionOptions } from '../permission-card-affordances.js';

type PendingTelegramPermission = {
  callback: {
    providerAlias: string;
    scope: PermissionCallbackScope;
    matchKind: 'individual';
  };
  sourceAgentFolder: string;
  decisionPolicy?: PermissionApprovalRequest['decisionPolicy'];
  approvalContextJid?: string;
  request: PermissionApprovalRequest;
  chatId: string;
  messageId: number;
  isDocument?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  resolve: (decision: PermissionApprovalDecision) => void;
};

export async function bindTelegramPermission(
  request: PermissionApprovalRequest,
  chatId: string,
  messageId: number | undefined,
  callbackId: string,
): Promise<boolean> {
  const bound = await bindPendingPermissionInteractionMessage({
    request,
    decisionOptions: permissionDecisionOptions(request),
    callbackId,
    ...(messageId === undefined
      ? {}
      : { externalMessageId: String(messageId) }),
    provider: 'telegram',
    conversationId: chatId,
  });
  return bound;
}

export async function registerAndBindTelegramPermissionPrompt(input: {
  jid: string;
  request: PermissionApprovalRequest;
  chatId: string;
  messageId: number;
  isDocument?: boolean;
  callback: PendingTelegramPermission['callback'];
  fallbackTimeoutMs: number;
  pendingPrompts: Map<string, PendingTelegramPermission>;
  onTimeout: (retryWindowMs: number) => void;
  onPromptDelivered?: (messageId: string) => void;
  sanitizeErrorMessage: (err: unknown) => string;
}): Promise<{ decision: Promise<PermissionApprovalDecision> }> {
  let resolveDecision!: (decision: PermissionApprovalDecision) => void;
  const decision = new Promise<PermissionApprovalDecision>((resolve) => {
    resolveDecision = resolve;
  });
  const { expiresAt } = input.request as PermissionApprovalRequest & {
    expiresAt?: unknown;
  };
  const settlementDelayMs = resolveInteractionSettlementDelayMs({
    expiresAt,
    isPermissionRequest: true,
    jobId: input.request.jobId,
    permissionLane: input.request.permissionLane,
    fallbackTimeoutMs: input.fallbackTimeoutMs,
  });
  const timer =
    settlementDelayMs !== undefined
      ? setTimeout(() => input.onTimeout(settlementDelayMs), settlementDelayMs)
      : undefined;
  const livePending = {
    callback: input.callback,
    sourceAgentFolder: input.request.sourceAgentFolder,
    decisionPolicy: input.request.decisionPolicy,
    approvalContextJid: input.request.approvalContextJid,
    request: input.request,
    chatId: input.chatId,
    messageId: input.messageId,
    isDocument: input.isDocument,
    timer,
    resolve: resolveDecision,
  };
  input.pendingPrompts.set(input.callback.providerAlias, livePending);
  try {
    const bound = await bindTelegramPermission(
      input.request,
      input.chatId,
      input.messageId,
      input.callback.providerAlias,
    );
    if (!bound) throw new Error('Telegram permission message binding failed');
  } catch (err) {
    if (err instanceof DurableInteractionPersistenceError) throw err;
    clearTimeout(timer);
    if (
      input.pendingPrompts.get(input.callback.providerAlias) === livePending
    ) {
      input.pendingPrompts.delete(input.callback.providerAlias);
    }
    resolveDecision({
      approved: false,
      reason: 'Failed to send approval prompt to Telegram',
    });
    logger.error(
      {
        jid: input.jid,
        requestId: input.request.requestId,
        error: input.sanitizeErrorMessage(err),
      },
      'Failed to send Telegram permission prompt',
    );
    return { decision };
  }
  input.onPromptDelivered?.(String(input.messageId));
  return { decision };
}
