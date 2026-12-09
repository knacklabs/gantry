import type { ProviderAccount } from '../domain/provider/provider.js';
import { logger } from '../infrastructure/logging/logger.js';
import type {
  ConversationMemberPage,
  ConversationMemberPageInput,
  ConversationMembershipValidationInput,
  ConversationMembershipValidationResult,
  ConversationMembershipValidator,
} from '../application/provider-conversations/conversation-administration-service.js';
import type { RuntimeSecretProvider } from '../domain/ports/runtime-secret-provider.js';
import {
  getOptionalRuntimeSecret,
  normalizeRuntimeSecretRefString,
} from '../domain/ports/runtime-secret-provider.js';
import { normalizeProviderId } from './provider-registry.js';

const TOKEN_BOUND_HTTP_GUIDANCE = 'Verify provider credentials and retry.';
class TeamsChannelMembershipAccessError extends Error {
  constructor() {
    super(
      'Microsoft Graph denied access to channel members. Review the app’s channel membership permission and consent, then retry.',
    );
  }
}

const TELEGRAM_BOT_TOKEN_PATTERN = /^\d+:[A-Za-z0-9_-]+$/;
const DISCORD_ADMINISTRATOR = 1n << 3n;
const DISCORD_VIEW_CHANNEL = 1n << 10n;
const DISCORD_SEND_MESSAGES = 1n << 11n;
const DISCORD_READ_MESSAGE_HISTORY = 1n << 16n;

export const DISCORD_RUNTIME_CHANNEL_PERMISSION_BITS =
  DISCORD_VIEW_CHANNEL | DISCORD_SEND_MESSAGES | DISCORD_READ_MESSAGE_HISTORY;

function discordBits(value: string | number | bigint | undefined): bigint {
  try {
    return BigInt(value ?? 0);
  } catch {
    return 0n;
  }
}

function applyDiscordOverwrite(
  permissions: bigint,
  overwrite?: { allow?: string; deny?: string },
): bigint {
  if (!overwrite) return permissions;
  return (
    (permissions & ~discordBits(overwrite.deny)) | discordBits(overwrite.allow)
  );
}

export function discordMemberHasChannelPermissions(input: {
  guildId: string;
  userId: string;
  memberRoles: string[];
  roles: Array<{ id?: string; permissions?: string }>;
  overwrites: Array<{
    id?: string;
    type?: number;
    allow?: string;
    deny?: string;
  }>;
  requiredPermissions?: bigint;
}): boolean {
  const rolePermissions = new Map(
    input.roles.map((role) => [role.id || '', discordBits(role.permissions)]),
  );
  let permissions = rolePermissions.get(input.guildId) ?? 0n;
  for (const roleId of input.memberRoles) {
    permissions |= rolePermissions.get(roleId) ?? 0n;
  }
  if ((permissions & DISCORD_ADMINISTRATOR) === DISCORD_ADMINISTRATOR)
    return true;
  permissions = applyDiscordOverwrite(
    permissions,
    input.overwrites.find((overwrite) => overwrite.id === input.guildId),
  );
  let roleAllow = 0n;
  let roleDeny = 0n;
  for (const overwrite of input.overwrites) {
    if (
      overwrite.type !== 0 ||
      !input.memberRoles.includes(overwrite.id || '')
    ) {
      continue;
    }
    roleAllow |= discordBits(overwrite.allow);
    roleDeny |= discordBits(overwrite.deny);
  }
  permissions = (permissions & ~roleDeny) | roleAllow;
  permissions = applyDiscordOverwrite(
    permissions,
    input.overwrites.find(
      (overwrite) => overwrite.type === 1 && overwrite.id === input.userId,
    ),
  );
  const required = input.requiredPermissions ?? DISCORD_VIEW_CHANNEL;
  return (permissions & required) === required;
}

export class RuntimeSecretConversationMembershipValidator implements ConversationMembershipValidator {
  constructor(private readonly secrets: RuntimeSecretProvider) {}

  async validateControlApprovers(
    input: ConversationMembershipValidationInput,
  ): Promise<ConversationMembershipValidationResult> {
    const providerId = normalizeProviderId(String(input.providerId));
    if (providerId === 'telegram') return this.validateTelegram(input);
    if (providerId === 'slack') return this.validateSlack(input);
    if (providerId === 'discord') return this.validateDiscord(input);
    if (providerId === 'teams') return this.validateTeams(input);
    return {
      validUserIds: [],
      invalidUserIds: input.userIds,
      reason: `${providerId} conversation membership validation is not implemented.`,
    };
  }

  async resolveDirectConversationCounterpart(
    input: ConversationMembershipValidationInput,
  ): Promise<string | null> {
    if (normalizeProviderId(String(input.providerId)) !== 'slack') return null;
    const botToken = await this.resolveSecret(
      input.providerAccount.runtimeSecretRefs,
      ['bot_token'],
    );
    if (!botToken) throw new Error('Slack bot token is not configured.');
    const url = new URL('https://slack.com/api/conversations.info');
    url.searchParams.set(
      'channel',
      externalConversationValue(input).replace(/^sl(?:ack)?:/, ''),
    );
    const response = await fetchWithTimeout(url.toString(), {
      headers: { authorization: `Bearer ${botToken}` },
    });
    if (!response.ok) throw new Error('Slack conversation lookup failed.');
    const payload = (await response.json()) as {
      ok?: boolean;
      channel?: { is_im?: boolean; user?: string };
    };
    if (!payload.ok) throw new Error('Slack conversation lookup failed.');
    return payload.channel?.is_im && typeof payload.channel.user === 'string'
      ? payload.channel.user.trim() || null
      : null;
  }

  async listConversationMemberIds(
    input: ConversationMemberPageInput,
  ): Promise<ConversationMemberPage | null> {
    if (normalizeProviderId(String(input.providerId)) !== 'slack') return null;
    const botToken = await this.resolveSecret(
      input.providerAccount.runtimeSecretRefs,
      ['bot_token'],
    );
    if (!botToken) throw new Error('Slack bot token is not configured.');
    return this.listSlackMembers(
      botToken,
      externalConversationValue(input).replace(/^sl(?:ack)?:/, ''),
      input,
    );
  }

  async resolveMemberDisplayName(input: {
    providerAccount: ProviderAccount;
    externalUserId: string;
  }): Promise<string | null> {
    if (
      normalizeProviderId(String(input.providerAccount.providerId)) !== 'slack'
    )
      return null;
    const botToken = await this.resolveSecret(
      input.providerAccount.runtimeSecretRefs,
      ['bot_token'],
    );
    if (!botToken) return null;
    const url = new URL('https://slack.com/api/users.info');
    url.searchParams.set('user', input.externalUserId);
    try {
      const response = await fetchWithTimeout(url.toString(), {
        headers: { authorization: `Bearer ${botToken}` },
      });
      if (!response.ok) throw new Error('Member name lookup failed.');
      const payload = (await response.json()) as {
        ok?: boolean;
        user?: {
          real_name?: string;
          name?: string;
          profile?: { display_name?: string; real_name?: string };
        };
      };
      if (!payload.ok) throw new Error('Member name lookup failed.');
      return (
        [
          payload.user?.profile?.display_name,
          payload.user?.real_name,
          payload.user?.profile?.real_name,
          payload.user?.name,
        ]
          .find((name) => typeof name === 'string' && name.trim())
          ?.trim() || null
      );
    } catch {
      // Names are optional; keep this page usable when the provider cannot supply one.
      logger.warn(
        { code: 'MEMBER_NAME_UNAVAILABLE' },
        'Conversation member name unavailable',
      );
      return null;
    }
  }

  private async validateTelegram(
    input: ConversationMembershipValidationInput,
  ): Promise<ConversationMembershipValidationResult> {
    const token = await this.resolveSecret(
      input.providerAccount.runtimeSecretRefs,
      ['bot_token'],
    );
    if (!token) {
      return {
        validUserIds: [],
        invalidUserIds: input.userIds,
        reason: 'Telegram token is not configured.',
      };
    }
    if (!TELEGRAM_BOT_TOKEN_PATTERN.test(token)) {
      return {
        validUserIds: [],
        invalidUserIds: input.userIds,
        reason: 'Telegram token is invalid.',
      };
    }
    const chatId = externalConversationValue(input).replace(/^tg:/, '');
    const checks = await Promise.all(
      input.userIds.map(async (userId) => {
        try {
          const response = await fetchWithTimeout(
            `https://api.telegram.org/bot${encodeURIComponent(token)}/getChatMember?chat_id=${encodeURIComponent(chatId)}&user_id=${encodeURIComponent(userId)}`,
          );
          if (!response.ok) {
            return { userId, valid: false };
          }
          const payload = (await response.json()) as {
            ok?: boolean;
            result?: { status?: string };
          };
          const status = payload.result?.status?.toLowerCase() || '';
          return {
            userId,
            valid:
              Boolean(payload.ok) &&
              Boolean(status) &&
              status !== 'left' &&
              status !== 'kicked',
          };
        } catch {
          return { userId, valid: false };
        }
      }),
    );
    const validUserIds = checks
      .filter((entry) => entry.valid)
      .map((entry) => entry.userId);
    const invalidUserIds = checks
      .filter((entry) => !entry.valid)
      .map((entry) => entry.userId);
    return {
      validUserIds,
      invalidUserIds,
      reason: invalidUserIds.length ? TOKEN_BOUND_HTTP_GUIDANCE : undefined,
    };
  }

  private async validateSlack(
    input: ConversationMembershipValidationInput,
  ): Promise<ConversationMembershipValidationResult> {
    const botToken = await this.resolveSecret(
      input.providerAccount.runtimeSecretRefs,
      ['bot_token'],
    );
    if (!botToken) {
      return {
        validUserIds: [],
        invalidUserIds: input.userIds,
        reason: 'Slack bot token is not configured.',
      };
    }
    const channelId = externalConversationValue(input).replace(
      /^sl(?:ack)?:/,
      '',
    );
    try {
      const memberSet = new Set<string>();
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await this.listSlackMembers(botToken, channelId, {
          cursor,
          limit: 1000,
        });
        for (const member of page.members) memberSet.add(member);
        cursor = page.nextCursor ?? undefined;
        if (cursor && seenCursors.has(cursor))
          throw new Error('Slack member cursor repeated.');
        if (cursor) seenCursors.add(cursor);
      } while (cursor);
      return {
        validUserIds: input.userIds.filter((id) => memberSet.has(id)),
        invalidUserIds: input.userIds.filter((id) => !memberSet.has(id)),
      };
    } catch {
      return {
        validUserIds: [],
        invalidUserIds: input.userIds,
        reason: TOKEN_BOUND_HTTP_GUIDANCE,
      };
    }
  }

  private async listSlackMembers(
    botToken: string,
    channelId: string,
    input: { cursor?: string; limit: number },
  ): Promise<ConversationMemberPage> {
    const url = new URL('https://slack.com/api/conversations.members');
    url.searchParams.set('channel', channelId);
    url.searchParams.set('limit', String(input.limit));
    if (input.cursor) url.searchParams.set('cursor', input.cursor);
    const response = await fetchWithTimeout(url.toString(), {
      headers: { authorization: `Bearer ${botToken}` },
    });
    if (!response.ok) throw new Error('Slack membership check failed');
    const payload = (await response.json()) as {
      ok?: boolean;
      members?: string[];
      response_metadata?: { next_cursor?: string };
    };
    if (!payload.ok) throw new Error('Slack membership check failed');
    return {
      members: payload.members || [],
      nextCursor: payload.response_metadata?.next_cursor || null,
    };
  }

  private async validateDiscord(
    input: ConversationMembershipValidationInput,
  ): Promise<ConversationMembershipValidationResult> {
    const botToken = await this.resolveSecret(
      input.providerAccount.runtimeSecretRefs,
      ['bot_token'],
    );
    if (!botToken) {
      return {
        validUserIds: [],
        invalidUserIds: input.userIds,
        reason: 'Discord bot token is not configured.',
      };
    }
    try {
      const channelId = externalConversationValue(input).replace(/^dc:/, '');
      const channelResponse = await fetchWithTimeout(
        `https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}`,
        {
          headers: { authorization: `Bot ${botToken}` },
        },
      );
      if (!channelResponse.ok) {
        throw new Error('Discord channel lookup failed');
      }
      const channel = (await channelResponse.json()) as {
        guild_id?: string;
        permission_overwrites?: Array<{
          id?: string;
          type?: number;
          allow?: string;
          deny?: string;
        }>;
      };
      if (!channel.guild_id) {
        throw new Error('Discord guild id missing');
      }
      if (!Array.isArray(channel.permission_overwrites)) {
        throw new Error('Discord channel permission overwrites missing');
      }
      const rolesResponse = await fetchWithTimeout(
        `https://discord.com/api/v10/guilds/${encodeURIComponent(channel.guild_id)}/roles`,
        { headers: { authorization: `Bot ${botToken}` } },
      );
      if (!rolesResponse.ok) throw new Error('Discord role lookup failed');
      const roles = (await rolesResponse.json()) as Array<{
        id?: string;
        permissions?: string;
      }>;
      const checks = await Promise.all(
        input.userIds.map(async (userId) => {
          try {
            const response = await fetchWithTimeout(
              `https://discord.com/api/v10/guilds/${encodeURIComponent(channel.guild_id || '')}/members/${encodeURIComponent(userId)}`,
              { headers: { authorization: `Bot ${botToken}` } },
            );
            if (!response.ok) return { userId, valid: false };
            const member = (await response.json()) as { roles?: string[] };
            return {
              userId,
              valid: discordMemberHasChannelPermissions({
                guildId: channel.guild_id || '',
                userId,
                memberRoles: member.roles ?? [],
                roles,
                overwrites: channel.permission_overwrites ?? [],
              }),
            };
          } catch {
            return { userId, valid: false };
          }
        }),
      );
      return {
        validUserIds: checks
          .filter((entry) => entry.valid)
          .map((entry) => entry.userId),
        invalidUserIds: checks
          .filter((entry) => !entry.valid)
          .map((entry) => entry.userId),
      };
    } catch {
      return {
        validUserIds: [],
        invalidUserIds: input.userIds,
        reason: TOKEN_BOUND_HTTP_GUIDANCE,
      };
    }
  }

  private async validateTeams(
    input: ConversationMembershipValidationInput,
  ): Promise<ConversationMembershipValidationResult> {
    const clientId = await this.resolveSecret(
      input.providerAccount.runtimeSecretRefs,
      ['client_id'],
    );
    const clientSecret = await this.resolveSecret(
      input.providerAccount.runtimeSecretRefs,
      ['client_secret'],
    );
    const tenantId = await this.resolveSecret(
      input.providerAccount.runtimeSecretRefs,
      ['tenant_id'],
    );
    if (!clientId || !clientSecret || !tenantId) {
      return {
        validUserIds: [],
        invalidUserIds: input.userIds,
        reason: 'Teams Graph credentials are not configured.',
      };
    }
    try {
      const accessToken = await this.fetchTeamsGraphToken({
        clientId,
        clientSecret,
        tenantId,
      });
      const members = await this.listTeamsMembers(input, accessToken);
      const memberSet = new Set(members);
      return {
        validUserIds: input.userIds.filter((id) => memberSet.has(id)),
        invalidUserIds: input.userIds.filter((id) => !memberSet.has(id)),
      };
    } catch (error) {
      return {
        validUserIds: [],
        invalidUserIds: input.userIds,
        reason:
          error instanceof TeamsChannelMembershipAccessError
            ? error.message
            : TOKEN_BOUND_HTTP_GUIDANCE,
      };
    }
  }

  private async fetchTeamsGraphToken(input: {
    clientId: string;
    clientSecret: string;
    tenantId: string;
  }): Promise<string> {
    const body = new URLSearchParams({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      grant_type: 'client_credentials',
      scope: 'https://graph.microsoft.com/.default',
    });
    const response = await fetchWithTimeout(
      `https://login.microsoftonline.com/${encodeURIComponent(input.tenantId)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
      },
    );
    if (!response.ok) throw new Error('Teams token request failed');
    const payload = (await response.json()) as { access_token?: string };
    if (!payload.access_token) throw new Error('Teams token missing');
    return payload.access_token;
  }

  private async listTeamsMembers(
    input: ConversationMembershipValidationInput,
    accessToken: string,
  ): Promise<string[]> {
    const endpoint = await this.teamsMembersEndpoint(input, accessToken);
    const values = await this.listTeamsValues<Record<string, unknown>>(
      endpoint,
      accessToken,
      isTeamsChannel(input),
    );
    return values.flatMap((member) =>
      [member.userId, member.id, member.email, member.userPrincipalName]
        .filter(
          (value): value is string =>
            typeof value === 'string' && Boolean(value.trim()),
        )
        .map((value) => value.trim()),
    );
  }

  private async teamsMembersEndpoint(
    input: ConversationMembershipValidationInput,
    accessToken: string,
  ): Promise<string> {
    const config = input.providerAccount.config || {};
    const conversationId = externalConversationValue(input).replace(
      /^teams:/,
      '',
    );
    if (!isTeamsChannel(input)) {
      const chatId = stringConfigValue(config, 'chatId') || conversationId;
      return `https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(chatId)}/members`;
    }
    let teamId = stringConfigValue(config, 'teamId');
    if (!teamId) {
      const teams = await this.listTeamsValues<{ id?: string }>(
        'https://graph.microsoft.com/v1.0/teams?$select=id',
        accessToken,
      );
      for (const team of teams) {
        if (!team.id) continue;
        const channels = await this.listTeamsValues<{ id?: string }>(
          `https://graph.microsoft.com/v1.0/teams/${encodeURIComponent(team.id)}/channels?$select=id`,
          accessToken,
        );
        if (channels.some((channel) => channel.id === conversationId)) {
          teamId = team.id;
          break;
        }
      }
    }
    if (!teamId) throw new Error('Teams channel was not found.');
    return `https://graph.microsoft.com/v1.0/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(conversationId)}/members`;
  }

  private async listTeamsValues<T>(
    endpoint: string,
    accessToken: string,
    channelMembers = false,
  ): Promise<T[]> {
    const values: T[] = [];
    let nextUrl: string | undefined = endpoint;
    while (nextUrl) {
      const response = await fetchWithTimeout(nextUrl, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (response.status === 403 && channelMembers)
        throw new TeamsChannelMembershipAccessError();
      if (!response.ok) throw new Error('Teams membership check failed');
      const payload = (await response.json()) as {
        value?: T[];
        '@odata.nextLink'?: string;
      };
      values.push(...(payload.value || []));
      nextUrl = payload['@odata.nextLink'];
    }
    return values;
  }

  private async resolveSecret(
    refs: Record<string, string>,
    preferredKeys: string[],
  ): Promise<string> {
    const candidates = preferredKeys
      .map((key) => refs[key])
      .filter((ref): ref is string => Boolean(ref?.trim()));
    for (const ref of candidates) {
      const value = await getOptionalRuntimeSecret(this.secrets, {
        ref: normalizeRuntimeSecretRefString(ref),
      });
      if (value) return value;
    }
    return '';
  }
}

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = 10_000,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...(init || {}), signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

// Teams channel ids end in @thread.tacv2. The inbound message path stores the
// same channel as a group, so the stored kind alone is not enough.
function isTeamsChannel(input: ConversationMembershipValidationInput): boolean {
  return (
    input.conversation.kind === 'channel' ||
    externalConversationValue(input).trim().endsWith('@thread.tacv2')
  );
}

function externalConversationValue(
  input: ConversationMembershipValidationInput,
): string {
  return input.conversation.externalRef?.value || input.conversation.id;
}

function stringConfigValue(
  config: Record<string, unknown>,
  key: string,
): string {
  const value = config[key];
  return typeof value === 'string' ? value.trim() : '';
}
