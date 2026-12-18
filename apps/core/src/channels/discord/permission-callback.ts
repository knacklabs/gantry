import {
  claimPermissionInteractionCallback,
  recoverDurablePermissionDecision,
  releasePermissionInteractionCallback,
} from '../../application/interactions/pending-interaction-durability.js';
import { effectivePermissionDecisionCode } from '../../application/interactions/pending-interaction-permission-callback.js';
import type {
  PermissionApprovalDecisionMode,
  PermissionApprovalRequest,
} from '../../domain/types.js';
import { decisionForMode } from '../permission-interaction.js';
import { permissionDecisionOptions } from '../permission-card-affordances.js';
import { parsePermissionCustomId } from './components.js';
import type { DiscordInteraction } from './types.js';
import { DISCORD_API_ROOT, discordHeaders } from './interaction-helpers.js';
import {
  consume,
  settle,
  type PendingDiscordPermission,
} from './permission-prompt-settlement.js';

type DiscordConversationContext = {
  conversationJid: string;
  threadId?: string;
};

export async function handleDiscordPermissionCallback(input: {
  appId: string;
  interaction: DiscordInteraction;
  customId: string;
  pendingPermissions: Map<string, PendingDiscordPermission>;
  botToken: string;
  ack: (content: string) => Promise<void>;
  feedback: (content: string) => Promise<void>;
  resolveConversationContext: (
    channelId: string,
  ) => Promise<DiscordConversationContext>;
  isApproverAllowed: (
    userId: string | undefined,
    sourceAgentFolder: string,
    decisionPolicy: PermissionApprovalRequest['decisionPolicy'],
    threadId?: string,
    conversationJid?: string,
  ) => Promise<boolean>;
}): Promise<void> {
  const parsed = parsePermissionCustomId(input.customId);
  if (!parsed) {
    await input.ack('This approval is no longer active.');
    return;
  }
  await input.ack('Processing.');
  const pending = input.pendingPermissions.get(parsed.providerAlias);
  const user = input.interaction.member?.user || input.interaction.user;
  const userId = user?.id;
  if (!userId) {
    await input.feedback('This permission request is no longer active.');
    return;
  }
  if (
    !pending ||
    (input.interaction.message?.id &&
      pending.externalMessageId !== input.interaction.message.id)
  ) {
    await recoverDurablePermission({ ...input, parsed, userId });
    return;
  }
  if (
    !(await input.isApproverAllowed(
      userId,
      pending.request.sourceAgentFolder,
      pending.request.decisionPolicy,
      pending.request.threadId,
      pending.request.approvalContextJid ?? pending.request.targetJid,
    )) ||
    (!permissionDecisionOptions(pending.request).includes(parsed.mode) &&
      !parsed.mode.startsWith('remember_'))
  ) {
    return;
  }
  const claimed = await claimPermissionInteractionCallback({
    scope: pending.callback.scope,
    mode: parsed.mode,
    approverRef: userId,
    matchKind: pending.callback.matchKind,
    providerAlias: parsed.providerAlias,
  });
  if (claimed.status === 'already_decided') return;
  if (claimed.status === 'retryable') return;
  const decoded = effectivePermissionDecisionCode(pending.request, parsed.mode);
  if (!decoded) return;
  const decision = {
    ...decisionForMode(pending.request, decoded.mode, userId),
    permissionCallbackClaim: {
      ...claimed.claim,
      ...(decoded.effectiveRememberCode
        ? { effectiveRememberCode: decoded.effectiveRememberCode }
        : {}),
    },
  };
  if (
    !(await settle(
      input.pendingPermissions,
      parsed.providerAlias,
      decision,
      input,
    ))
  ) {
    await releasePermissionInteractionCallback({ claim: claimed.claim });
  }
}

async function recoverDurablePermission(input: {
  appId: string;
  interaction: DiscordInteraction;
  parsed: ReturnType<typeof parsePermissionCustomId> & {};
  userId: string;
  pendingPermissions: Map<string, PendingDiscordPermission>;
  botToken: string;
  feedback: (content: string) => Promise<void>;
  resolveConversationContext: (
    channelId: string,
  ) => Promise<DiscordConversationContext>;
  isApproverAllowed: (
    userId: string | undefined,
    sourceAgentFolder: string,
    decisionPolicy: PermissionApprovalRequest['decisionPolicy'],
    threadId?: string,
    conversationJid?: string,
  ) => Promise<boolean>;
}): Promise<void> {
  const channelId = input.interaction.channel_id;
  const messageId = input.interaction.message?.id;
  if (!channelId || !messageId) {
    await input.feedback('This permission request is no longer active.');
    return;
  }
  const context = await input.resolveConversationContext(channelId);
  await recoverDurablePermissionDecision({
    locator: {
      kind: 'message',
      appId: input.appId,
      provider: 'discord',
      conversationId: channelId,
      externalMessageId: messageId,
      ...(context.threadId ? { threadId: context.threadId } : {}),
      providerAlias: input.parsed.providerAlias,
    },
    surfaceJid: context.conversationJid,
    incomingMode: input.parsed.mode as PermissionApprovalDecisionMode,
    incomingApprover: input.userId,
    authorize: (durable) =>
      input.isApproverAllowed(
        input.userId,
        durable.sourceAgentFolder,
        durable.decisionPolicy as PermissionApprovalRequest['decisionPolicy'],
        durable.threadId ?? undefined,
        durable.approvalContextJid ?? undefined,
      ),
    terminalize: async (receipt) => {
      if (receipt.status === 'resolved') {
        const updated = await consume(
          {
            channelId,
            externalMessageId: messageId,
            request: receipt.request,
          },
          input,
          receipt.decision,
        );
        const live = [...input.pendingPermissions.entries()].find(
          ([alias, candidate]) =>
            alias !== input.parsed.providerAlias &&
            candidate.request.requestId === receipt.request.requestId &&
            candidate.request.sourceAgentFolder ===
              receipt.request.sourceAgentFolder &&
            (candidate.request.appId || 'default') ===
              (receipt.request.appId || 'default'),
        );
        if (live && live[1].externalMessageId !== messageId) {
          await settle(
            input.pendingPermissions,
            live[0],
            { ...receipt.decision, permissionCallbackClaim: undefined },
            input,
          );
        }
        return updated;
      }
      const response = await fetch(
        `${DISCORD_API_ROOT}/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
        {
          method: 'PATCH',
          headers: discordHeaders(input.botToken),
          body: JSON.stringify({ content: receipt.text, components: [] }),
        },
      );
      return response.ok;
    },
    feedback: input.feedback,
  });
}
