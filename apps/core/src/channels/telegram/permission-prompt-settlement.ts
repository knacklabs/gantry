import type { Api } from 'grammy';
import {
  claimPermissionInteractionCallback,
  releasePermissionInteractionCallback,
} from '../../application/interactions/pending-interaction-durability.js';
import type {
  PermissionApprovalDecision,
  PermissionApprovalDecisionMode,
  PermissionApprovalRequest,
  PermissionCallbackScope,
  PermissionRememberCode,
} from '../../domain/types.js';
import { effectivePermissionDecisionCode } from '../../application/interactions/pending-interaction-permission-callback.js';
import { logger } from '../../infrastructure/logging/logger.js';
import {
  decisionForMode,
  formatPermissionReceiptText,
} from '../permission-interaction.js';
import { escapeTelegramHtml } from './html-render.js';

export type PendingTelegramPermission = {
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

export async function claimAndSettleTelegramPermissionPrompt(input: {
  providerAlias: string;
  mode: PermissionApprovalDecisionMode | PermissionRememberCode;
  approverRef: string;
  reason: string;
  pendingPrompts: Map<string, PendingTelegramPermission>;
  api: Api | null;
  sanitizeErrorMessage: (err: unknown) => string;
}): Promise<'settled' | 'already_decided' | 'ownerless' | 'retryable'> {
  const pending = input.pendingPrompts.get(input.providerAlias);
  if (!pending) return 'already_decided';
  const claimed = await claimPermissionInteractionCallback({
    scope: pending.callback.scope,
    mode: input.mode,
    approverRef: input.approverRef,
    matchKind: pending.callback.matchKind,
    providerAlias: input.providerAlias,
  });
  if (claimed.status === 'already_decided')
    return claimed.ownerless ? 'ownerless' : 'already_decided';
  if (claimed.status === 'retryable') return 'retryable';
  const decoded = effectivePermissionDecisionCode(pending.request, input.mode);
  if (!decoded) return 'retryable';
  const decision = {
    ...decisionForMode(pending.request, decoded.mode, input.approverRef),
    reason: input.reason,
    permissionCallbackClaim: {
      ...claimed.claim,
      ...(decoded.effectiveRememberCode
        ? { effectiveRememberCode: decoded.effectiveRememberCode }
        : {}),
    },
  };
  if (await settleTelegramPermissionPrompt(input, decision)) return 'settled';
  await releasePermissionInteractionCallback({ claim: claimed.claim });
  return 'retryable';
}

export async function settleTelegramPermissionPrompt(
  input: {
    providerAlias: string;
    pendingPrompts: Map<string, PendingTelegramPermission>;
    api: Pick<Api, 'editMessageText' | 'editMessageCaption'> | null;
    sanitizeErrorMessage: (err: unknown) => string;
  },
  decision: PermissionApprovalDecision,
): Promise<boolean> {
  const pending = input.pendingPrompts.get(input.providerAlias);
  if (!pending || !input.api) return false;
  const requestId = pending.request.requestId;
  const receipt = formatPermissionReceiptText(
    requestId,
    pending.request,
    decision,
  );
  const text = escapeTelegramHtml(receipt);
  try {
    if (pending.isDocument)
      await input.api.editMessageCaption(pending.chatId, pending.messageId, {
        caption: receipt.slice(0, 1024),
        reply_markup: { inline_keyboard: [] },
      });
    else
      await input.api.editMessageText(pending.chatId, pending.messageId, text, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [] },
      });
  } catch (err) {
    logger.debug(
      { requestId, err: input.sanitizeErrorMessage(err) },
      'Failed to update Telegram permission prompt message',
    );
  }
  clearTimeout(pending.timer);
  input.pendingPrompts.delete(input.providerAlias);
  pending.resolve(decision);
  return true;
}
