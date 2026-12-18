import { SlackSetupDiscoveryClient } from '../channels/slack/setup-discovery.js';
import { ApplicationError } from '../application/common/application-error.js';

export interface SlackRecentChat {
  chatJid: string;
  chatTitle: string;
  chatType: string;
  joined: boolean;
  isArchived?: boolean;
}

export interface SlackRecentChatsResult {
  ok: boolean;
  chats: SlackRecentChat[];
  nextCursor?: string | null;
  message: string;
  nextAction?: string;
}

export async function listSlackRecentChats(options: {
  botToken: string;
  timeoutMs?: number;
  cursor?: string;
  limit?: number;
  includeArchived?: boolean;
}): Promise<SlackRecentChatsResult> {
  try {
    const page = await new SlackSetupDiscoveryClient().discover({
      ...options,
      limit: Math.max(1, Math.min(200, options.limit ?? 100)),
    });
    const chats = page.items
      .filter((item) => item.joined)
      .map((item) => ({
        chatJid: `sl:${item.externalId}`,
        chatTitle: item.title || item.externalId,
        chatType:
          item.kind === 'direct'
            ? 'im'
            : item.kind === 'group'
              ? 'mpim'
              : 'channel',
        joined: item.joined,
        ...(item.status === 'archived' ? { isArchived: true } : {}),
      }));
    return {
      ok: true,
      chats,
      nextCursor: page.nextCursor,
      ...(chats.length === 0
        ? {
            nextAction:
              'Invite the bot to a channel or DM it, then retry discovery.',
          }
        : {}),
      message: chats.length
        ? `Discovered ${chats.length} Slack conversation(s).`
        : 'No discoverable Slack conversations found for this bot.',
    };
  } catch (error) {
    if (!(error instanceof ApplicationError)) throw error;
    return {
      ok: false,
      chats: [],
      message: error.message,
      nextAction: error.message,
    };
  }
}
