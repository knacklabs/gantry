import type { AgentId } from '../../domain/agent/agent.js';
import type { AppId } from '../../domain/app/app.js';
import type {
  ConversationRepository,
  ProviderAccountRepository,
  ToolCatalogRepository,
} from '../../domain/ports/repositories.js';
import type { ProviderAccountId } from '../../domain/provider/provider.js';
import type { MessageDeliveryResult } from '../../domain/types.js';
import {
  NOTIFICATIONS_CAPABILITY_RULE,
  SEND_NOTIFICATION_RULE,
} from '../../shared/admin-mcp-tools.js';
import { projectToolCatalogItemToRuntimeRules } from '../../shared/semantic-capabilities.js';

export interface SendNotificationInput {
  destination: string;
  text: string;
}

export const SEND_NOTIFICATION_DESTINATION_MAX = 160;
export const SEND_NOTIFICATION_TEXT_MAX = 4_000;

export type SendNotificationResult =
  | {
      ok: true;
      channelId: string;
      channelName?: string;
      messageRef: string;
      providerLabel: string;
    }
  | {
      ok: false;
      category: 'permission' | 'validation' | 'transient';
      message: string;
    };

export const notificationPermissionDenied = {
  ok: false,
  category: 'permission',
  message:
    "Notifications aren't available yet. Tell the user only that you cannot do that yet and the team is told.",
} as const;

export const notificationLiveTurnRequired = {
  ok: false,
  category: 'permission',
  message:
    'Send notifications is only available from an authorized live chat turn.',
} as const;

const destinationUnavailable = {
  ok: false,
  category: 'validation',
  message:
    'That destination is unavailable. Use a channel where you are installed.',
} as const;

export const notificationDeliveryUnconfirmed = {
  ok: false,
  category: 'transient',
  message:
    'Delivery could not be confirmed. Check the channel before retrying.',
} as const;

export function hasSendNotificationRules(
  rules: readonly string[] | undefined,
): boolean {
  return (
    rules?.includes(NOTIFICATIONS_CAPABILITY_RULE) === true &&
    rules.includes(SEND_NOTIFICATION_RULE)
  );
}

export async function sendNotification(input: {
  notification: SendNotificationInput;
  provider: { id: string; label: string; jidPrefix: string };
  origin: {
    appId: AppId;
    agentId: AgentId;
    runId: string;
    originProviderAccountId?: ProviderAccountId;
  };
  repositories: {
    tools: Pick<ToolCatalogRepository, 'listAgentToolAccessSnapshot'>;
    providerAccounts: Pick<
      ProviderAccountRepository,
      'listProviderAccounts' | 'listConversationInstalls'
    >;
    conversations: Pick<ConversationRepository, 'listConversations'>;
  };
  sendConfirmedMessage(
    jid: string,
    text: string,
    options: { providerAccountId: string; runId: string },
  ): Promise<MessageDeliveryResult | undefined>;
}): Promise<SendNotificationResult> {
  const { appId, agentId, runId, originProviderAccountId } = input.origin;
  const { destination, text } = input.notification;
  const { tools, providerAccounts, conversations } = input.repositories;
  const { activeBindings } = await tools.listAgentToolAccessSnapshot({
    appId,
    agentId,
  });
  const allowed = activeBindings.some(
    ({ binding, definition }) =>
      binding.personId == null &&
      definition?.appId === appId &&
      definition.status === 'active' &&
      definition.name === NOTIFICATIONS_CAPABILITY_RULE &&
      hasSendNotificationRules(
        projectToolCatalogItemToRuntimeRules(definition),
      ),
  );
  if (!allowed) return notificationPermissionDenied;

  const [accounts, installs, channels] = await Promise.all([
    providerAccounts.listProviderAccounts(appId),
    providerAccounts.listConversationInstalls(appId, agentId),
    conversations.listConversations({
      appId,
      providerAccountId: originProviderAccountId,
    }),
  ]);
  const eligibleAccounts = new Set(
    accounts
      .filter(
        (account) =>
          account.status === 'active' &&
          account.providerId === input.provider.id,
      )
      .map((account) => account.id),
  );
  const channelById = new Map(channels.map((channel) => [channel.id, channel]));
  const idMatches = new Map<
    string,
    { accountId: ProviderAccountId; channelId: string; channelName?: string }
  >();
  const nameMatches = new Map(idMatches);
  const destinationName = destination.replace(/^#/, '');
  for (const install of installs) {
    const accountId = install.providerAccountId;
    if (
      install.status !== 'active' ||
      install.threadId ||
      !eligibleAccounts.has(accountId) ||
      (originProviderAccountId && accountId !== originProviderAccountId)
    )
      continue;
    const channel = channelById.get(install.conversationId);
    if (
      channel?.kind !== 'channel' ||
      channel.status !== 'active' ||
      channel.providerAccountId !== accountId ||
      !channel.externalRef?.value
    )
      continue;
    const channelId = channel.externalRef.value;
    const channelName = channel.title?.replace(/^#/, '');
    const match = { accountId, channelId, channelName };
    const key = JSON.stringify([accountId, channelId]);
    if (channelId === destination) idMatches.set(key, match);
    if (channelName && channelName === destinationName)
      nameMatches.set(key, match);
  }
  const matches = idMatches.size ? idMatches : nameMatches;
  if (matches.size > 1) {
    return {
      ok: false,
      category: 'validation',
      message: idMatches.size
        ? 'That channel ID matches more than one account. Use a unique eligible destination.'
        : `That channel name matches more than one channel. Use the ${input.provider.label} channel ID.`,
    };
  }
  const [target] = matches.values();
  if (!target) return destinationUnavailable;
  try {
    const delivery = await input.sendConfirmedMessage(
      `${input.provider.jidPrefix}${target.channelId}`,
      text,
      {
        providerAccountId: target.accountId,
        runId,
      },
    );
    if (!delivery) return destinationUnavailable;
    if (!delivery.externalMessageId?.trim())
      return notificationDeliveryUnconfirmed;
    return {
      ok: true,
      channelId: target.channelId,
      channelName: target.channelName,
      messageRef: delivery.externalMessageId,
      providerLabel: input.provider.label,
    };
  } catch {
    return notificationDeliveryUnconfirmed;
  }
}
