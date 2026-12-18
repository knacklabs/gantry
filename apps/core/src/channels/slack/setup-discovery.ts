import {
  SLACK_APP_MANIFEST,
  slackBotScopeFailure,
  slackManifestPermissionGroups,
} from '../../cli/slack-install-scopes.js';
import { z } from 'zod';
import { ApplicationError } from '../../application/common/application-error.js';
import type {
  DiscoveredConversation,
  DiscoveredConversationPage,
} from '../../application/provider-conversations/provider-conversation-control-use-cases.js';

const SlackChannelSchema = z.object({
  id: z.string().regex(/^[CGD][A-Z0-9]{7,20}$/),
  name: z.string().optional(),
  is_member: z.boolean().optional(),
  is_im: z.boolean().optional(),
  is_mpim: z.boolean().optional(),
  is_private: z.boolean().optional(),
  is_archived: z.boolean().optional(),
});
const SlackPayloadSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  user_id: z.string().optional(),
  team: z.string().optional(),
  url: z.string().optional(),
  channels: z.array(SlackChannelSchema).optional(),
  channel: SlackChannelSchema.optional(),
  response_metadata: z
    .object({ next_cursor: z.string().optional() })
    .optional(),
});
type SlackChannel = z.infer<typeof SlackChannelSchema>;
type SlackPayload = z.infer<typeof SlackPayloadSchema>;

function conversation(channel: SlackChannel): DiscoveredConversation {
  return {
    externalId: channel.id,
    title: channel.name,
    kind: channel.is_im ? 'direct' : channel.is_mpim ? 'group' : 'channel',
    isPrivate: channel.is_private === true,
    joined:
      channel.is_member === true ||
      channel.is_im === true ||
      channel.is_mpim === true,
    ...(channel.is_archived ? { status: 'archived' as const } : {}),
    externalRef: { kind: 'conversation', value: channel.id },
  };
}

type SlackSetupErrorCode =
  | 'SLACK_WRONG_TOKEN_TYPE'
  | 'SLACK_MISSING_SCOPE'
  | 'SLACK_TOKEN_REVOKED'
  | 'SLACK_UNKNOWN_WORKSPACE'
  | 'UNAVAILABLE';

export const setupDiscoveryErrorGuidance: Record<string, string> = {
  RATE_LIMITED: 'Slack is busy. Gantry will check again shortly.',
  SLACK_WRONG_TOKEN_TYPE:
    'Use an app-level Slack token for Socket Mode and a bot token from OAuth & Permissions.',
  SLACK_MISSING_SCOPE:
    'Update the Slack app permissions and reinstall it. Socket Mode needs connections:write; messaging needs chat:write and app_mentions:read; discovery needs channels:read and groups:read; joining needs channels:join. You can also invite the bot to the channel.',
  SLACK_TOKEN_REVOKED:
    'Reconnect Slack with a current bot token from the installed app.',
  SLACK_UNKNOWN_WORKSPACE:
    'Install the Slack app in the workspace you want to connect, then reconnect.',
  CONVERSATION_DISCOVERY_EMPTY:
    'No conversations found. Invite the bot to a channel, then retry.',
};

function failure(
  error: string | undefined,
): ApplicationError<SlackSetupErrorCode> {
  switch (error) {
    case 'not_allowed_token_type':
      return new ApplicationError(
        'SLACK_WRONG_TOKEN_TYPE',
        setupDiscoveryErrorGuidance.SLACK_WRONG_TOKEN_TYPE,
      );
    case 'missing_scope':
      return new ApplicationError(
        'SLACK_MISSING_SCOPE',
        setupDiscoveryErrorGuidance.SLACK_MISSING_SCOPE,
      );
    case 'token_revoked':
    case 'invalid_auth':
    case 'not_authed':
    case 'account_inactive':
      return new ApplicationError(
        'SLACK_TOKEN_REVOKED',
        setupDiscoveryErrorGuidance.SLACK_TOKEN_REVOKED,
      );
    case 'team_not_found':
    case 'team_access_not_granted':
    case 'org_login_required':
      return new ApplicationError(
        'SLACK_UNKNOWN_WORKSPACE',
        setupDiscoveryErrorGuidance.SLACK_UNKNOWN_WORKSPACE,
      );
    default:
      return new ApplicationError(
        'UNAVAILABLE',
        'Slack could not complete the request. Retry or invite the bot to the channel.',
      );
  }
}

export function slackCreateManifestUrl(employeeName: string): string {
  const name = Array.from(employeeName.trim() || 'Gantry');
  const manifest = {
    ...SLACK_APP_MANIFEST,
    display_information: { name: name.slice(0, 35).join('').trimEnd() },
    features: {
      bot_user: {
        display_name: name.slice(0, 80).join('').trimEnd(),
        always_online: true,
      },
      app_home: {
        messages_tab_enabled: true,
        messages_tab_read_only_enabled: false,
      },
      agent_view: { agent_description: 'Your AI employee in Slack.' },
    },
    settings: {
      socket_mode_enabled: true,
      interactivity: { is_enabled: true },
      event_subscriptions: {
        bot_events: [
          'app_mention',
          'message.channels',
          'message.groups',
          'message.im',
          'message.mpim',
          'member_joined_channel',
        ],
      },
    },
  };
  const url = new URL('https://api.slack.com/apps');
  url.searchParams.set('new_app', '1');
  url.searchParams.set('manifest_json', JSON.stringify(manifest));
  return url.toString();
}

export class SlackSetupDiscoveryClient {
  async identify(input: {
    botToken: string;
    appToken: string;
  }): Promise<{ externalUserId: string; teamName: string }> {
    if (!input.appToken.trim().startsWith('xapp-'))
      throw new ApplicationError(
        'SLACK_WRONG_TOKEN_TYPE',
        'Use an app-level Slack token for Socket Mode and a bot token from OAuth & Permissions.',
      );
    const payload = await this.request('auth.test', input);
    if (!payload.user_id || !/^[UW][A-Z0-9]+$/.test(payload.user_id))
      throw failure('team_not_found');
    const socket = await this.request('apps.connections.open', input);
    if (!socket.url?.startsWith('wss://')) throw failure(undefined);
    return {
      externalUserId: payload.user_id,
      teamName: payload.team?.trim() || 'Slack workspace',
    };
  }

  async discover(input: {
    botToken: string;
    cursor?: string;
    limit: number;
    includeArchived?: boolean;
    timeoutMs?: number;
  }): Promise<DiscoveredConversationPage> {
    const query = new URLSearchParams({
      types: 'public_channel,private_channel,mpim,im',
      exclude_archived: input.includeArchived ? 'false' : 'true',
      limit: String(input.limit),
    });
    if (input.cursor) query.set('cursor', input.cursor);
    const payload = await this.request(`conversations.list?${query}`, input);
    return {
      items: (payload.channels ?? []).map(conversation),
      nextCursor: payload.response_metadata?.next_cursor?.trim() || null,
    };
  }

  async checkMembership(input: {
    botToken: string;
    conversationId: string;
    timeoutMs?: number;
  }): Promise<DiscoveredConversation> {
    if (!/^[CGD][A-Z0-9]{7,20}$/.test(input.conversationId)) {
      throw new ApplicationError(
        'INVALID_REQUEST',
        'Only public Slack channels can be joined. For private channels, invite the bot.',
      );
    }
    const current = await this.request(
      `conversations.info?channel=${encodeURIComponent(input.conversationId)}`,
      input,
    );
    const channel = current.channel;
    if (!channel || channel.id !== input.conversationId)
      throw failure(undefined);
    return conversation(channel);
  }

  async join(input: {
    botToken: string;
    conversationId: string;
    timeoutMs?: number;
  }): Promise<DiscoveredConversation> {
    const current = await this.checkMembership(input);
    if (current.joined) return current;
    if (current.isPrivate || !input.conversationId.startsWith('C')) {
      throw new ApplicationError(
        'INVALID_REQUEST',
        'Private channels need an invite. Invite the bot, then retry.',
      );
    }
    const payload = await this.request(
      'conversations.join',
      input,
      input.conversationId,
    );
    if (
      !payload.channel ||
      payload.channel.id !== input.conversationId ||
      payload.channel.is_private
    )
      throw failure(undefined);
    return { ...conversation(payload.channel), joined: true };
  }

  private async request(
    method: string,
    input: { botToken: string; appToken?: string; timeoutMs?: number },
    channel?: string,
  ): Promise<SlackPayload> {
    const openingSocket = method === 'apps.connections.open';
    const token = openingSocket ? (input.appToken ?? '') : input.botToken;
    if (!token.trim().startsWith(openingSocket ? 'xapp-' : 'xoxb-'))
      throw failure('not_allowed_token_type');
    let rawPayload: unknown;
    let grantedScopes: string | null = null;
    try {
      const response = await fetch(`https://slack.com/api/${method}`, {
        method: channel || openingSocket ? 'POST' : 'GET',
        headers: {
          authorization: `Bearer ${token.trim()}`,
          ...(channel ? { 'content-type': 'application/json' } : {}),
        },
        ...(channel ? { body: JSON.stringify({ channel }) } : {}),
        signal: AbortSignal.timeout(input.timeoutMs ?? 10_000),
      });
      if (response.status === 429) {
        const retry = response.headers.get('retry-after');
        throw new ApplicationError(
          'RATE_LIMITED',
          setupDiscoveryErrorGuidance.RATE_LIMITED,
          {
            retryAfterSeconds:
              retry &&
              /^\d+$/.test(retry) &&
              Number.isSafeInteger(Number(retry))
                ? Number(retry)
                : undefined,
          },
        );
      }
      if (!response.ok) throw failure(undefined);
      rawPayload = await response.json();
      grantedScopes = response.headers.get('x-oauth-scopes');
    } catch (error) {
      if (error instanceof ApplicationError && error.code === 'RATE_LIMITED')
        throw error;
      throw new ApplicationError(
        'UNAVAILABLE',
        'Could not reach Slack. Check the connection and retry.',
      );
    }
    const parsed = SlackPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) throw failure(undefined);
    const payload = parsed.data;
    if (!payload.ok) throw failure(payload.error);
    if (method === 'auth.test' && slackBotScopeFailure(grantedScopes))
      throw failure('missing_scope');
    return payload;
  }
}

export { slackManifestPermissionGroups };
