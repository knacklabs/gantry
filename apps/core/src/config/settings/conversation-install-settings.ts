import { createHash } from 'node:crypto';

import type { Conversation } from '../../domain/conversation/conversation.js';
import type { ChatAllowlistEntry } from './sender-allowlist.js';
import type { RuntimeSettings } from './runtime-settings-types.js';

export interface ConversationInstallSettingsInput {
  settings: RuntimeSettings;
  conversation: Pick<Conversation, 'id' | 'externalRef' | 'kind' | 'title'>;
  providerAccountId: string;
  agentFolder: string;
  controlApprovers: readonly string[];
  now: string;
  displayName?: string;
  senderPolicy?: ChatAllowlistEntry;
  memoryScope?: 'conversation' | 'user' | 'agent' | 'app';
  trigger?: string;
  requiresTrigger?: boolean;
}

export function hasConversationInstallInSettings(
  input: Pick<
    ConversationInstallSettingsInput,
    'settings' | 'conversation' | 'providerAccountId' | 'agentFolder'
  >,
): boolean {
  const conversationKey = configuredConversationKey(
    input.settings,
    input.conversation,
    input.providerAccountId,
  );
  return Boolean(
    input.settings.conversations[conversationKey]?.installedAgents[
      input.agentFolder
    ],
  );
}

export function applyConversationInstallToSettings(input: {
  settings: RuntimeSettings;
  conversation: Pick<Conversation, 'id' | 'externalRef' | 'kind' | 'title'>;
  providerAccountId: string;
  agentFolder: string;
  controlApprovers: readonly string[];
  now: string;
  displayName?: string;
  senderPolicy?: ChatAllowlistEntry;
  memoryScope?: 'conversation' | 'user' | 'agent' | 'app';
  trigger?: string;
  requiresTrigger?: boolean;
}): string {
  const { settings, conversation, providerAccountId, agentFolder } = input;
  const conversationKey = configuredConversationKey(
    settings,
    conversation,
    providerAccountId,
  );
  const existing = settings.conversations[conversationKey];
  const externalId = conversationExternalId(conversation, providerAccountId);
  const controlApprovers = input.controlApprovers.length
    ? [...new Set(input.controlApprovers.map((value) => value.trim()))].filter(
        Boolean,
      )
    : (existing?.controlApprovers ?? []);

  settings.conversations[conversationKey] = {
    ...existing,
    providerAccount: providerAccountId,
    externalId,
    kind: conversation.kind === 'direct' ? 'dm' : conversation.kind,
    displayName:
      input.displayName?.trim() ||
      conversation.title ||
      existing?.displayName ||
      conversationKey,
    senderPolicy:
      input.senderPolicy ??
      existing?.senderPolicy ??
      ({ allow: '*', mode: 'trigger' } as never),
    controlApprovers,
    installedAgents: {
      ...(existing?.installedAgents ?? {}),
      [agentFolder]: {
        agentId: agentFolder,
        providerAccountId,
        status: 'active',
        addedAt: input.now,
        memoryScope: input.memoryScope ?? 'conversation',
        trigger:
          input.trigger?.trim() ||
          `@${settings.agents[agentFolder]?.name || agentFolder}`,
        requiresTrigger:
          input.requiresTrigger ?? conversation.kind !== 'direct',
      },
    },
  };
  return conversationKey;
}

function conversationExternalId(
  conversation: Pick<Conversation, 'id' | 'externalRef'>,
  providerAccountId: string,
): string {
  if (conversation.externalRef?.value) return conversation.externalRef.value;
  // Account-qualified ids (conversation:<account>:<jid>) must fall back to
  // the provider jid, not '<account>:<jid>'.
  const bare = String(conversation.id).replace(/^conversation:/, '');
  const accountPrefix = `${providerAccountId}:`;
  return bare.startsWith(accountPrefix)
    ? bare.slice(accountPrefix.length)
    : bare;
}

function configuredConversationKey(
  settings: Pick<RuntimeSettings, 'conversations'>,
  conversation: Pick<Conversation, 'id' | 'externalRef'>,
  providerAccountId: string,
): string {
  const externalId = conversationExternalId(conversation, providerAccountId);
  const existing = Object.entries(settings.conversations).find(
    ([, configured]) =>
      configured.externalId === externalId &&
      configured.providerAccount === providerAccountId,
  );
  if (existing) return existing[0];
  const raw = `${providerAccountId}_${externalId}`;
  const base =
    raw
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^[^A-Za-z0-9]+/, '')
      .replace(/_+/g, '_')
      .slice(0, 80)
      .replace(/[_-]+$/, '') || 'conversation';
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 12);
  return `${base}_${hash}`;
}

/**
 * The AI employee that already has this channel installed, if it is not the
 * given agent. Direct messages are exempt: the other person's id is the same
 * for every bot.
 */
export function findChannelOwnerInSettings(input: {
  settings: RuntimeSettings;
  conversation: Pick<Conversation, 'id' | 'externalRef' | 'kind'>;
  providerAccountId: string;
  agentFolder: string;
}): { agentId: string; name?: string } | undefined {
  const { settings, conversation } = input;
  if (conversation.kind === 'direct') return undefined;
  const externalId = conversationExternalId(
    conversation,
    input.providerAccountId,
  );
  const provider = settings.providerAccounts[input.providerAccountId]?.provider;
  for (const configured of Object.values(settings.conversations)) {
    if (
      configured.externalId !== externalId ||
      settings.providerAccounts[configured.providerAccount]?.provider !==
        provider
    )
      continue;
    const taken = Object.values(configured.installedAgents).find(
      (install) =>
        install.status === 'active' && install.agentId !== input.agentFolder,
    );
    if (taken)
      return {
        agentId: taken.agentId,
        name: settings.agents[taken.agentId]?.name,
      };
  }
  return undefined;
}
