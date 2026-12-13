import type { ChannelOpts } from '../channel-provider.js';
import { stableSha256Json } from '../../shared/stable-hash.js';
import type {
  DiscordInteraction,
  DiscordInteractionOption,
  DiscordUser,
} from './types.js';

export const DISCORD_API_ROOT = 'https://discord.com/api/v10';
export const DISCORD_JID_PREFIX = 'dc:';

export function discordUserName(
  user: DiscordUser | undefined,
  fallback = 'unknown',
): string {
  return user?.username || user?.id || fallback;
}

function discordSlashOptionText(option: DiscordInteractionOption): string {
  if (option.value === undefined || option.value === null) return '';
  return String(option.value).trim();
}

export function discordGantrySlashText(
  interaction: DiscordInteraction,
): string {
  const subcommand = interaction.data?.options?.[0];
  const name = subcommand?.name?.trim() || 'help';
  const args = (subcommand?.options || [])
    .map(discordSlashOptionText)
    .filter(Boolean);
  return ['/gantry', name, ...args].join(' ');
}

export function discordChannelIdFromJid(jid: string): string | null {
  const trimmed = jid.trim();
  if (!trimmed) return null;
  return trimmed.startsWith(DISCORD_JID_PREFIX)
    ? trimmed.slice(DISCORD_JID_PREFIX.length)
    : trimmed;
}

export function discordHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bot ${token}`,
    accept: 'application/json',
    'content-type': 'application/json',
  };
}

export async function saveDiscordSlash(
  opts: ChannelOpts,
  botToken: string,
  interaction: DiscordInteraction,
): Promise<void> {
  const { token, ...payload } = interaction;
  const text = discordGantrySlashText(interaction);
  const actorId = interaction.member?.user?.id || interaction.user?.id;
  const rawChannelId = interaction.channel_id || '';
  const key = interaction.id;
  const scope = {
    appId: opts.appId || 'default',
    providerId: 'discord',
    connectionId: opts.inboundConnectionId || opts.providerAccountId || '',
    eventKey: key || stableSha256Json(payload),
    rawChannelId,
    rawThreadId: null,
    rawMessageId: null,
    payload,
  };
  const failure = 'Gantry could not save this command. Please try again.';
  const save = opts.saveInboundEvent;
  if (!save) return ackDiscordInteraction(botToken, interaction, failure);
  const controller = new AbortController();
  let committing = false;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<'unknown' | 'failed'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(committing ? 'unknown' : 'failed');
    }, 2000);
  });
  let result;
  try {
    const work = save(
      key && rawChannelId && actorId && token
        ? {
            ...scope,
            kind: 'slash',
            control: { actorId, text, entities: null, routeSelector: null },
          }
        : {
            ...scope,
            kind: 'malformed',
            reason: !key
              ? 'missing_identity'
              : !rawChannelId
                ? 'invalid_scope'
                : 'invalid_message',
            control: null,
          },
      {
        signal: controller.signal,
        onCommit: () => {
          committing = true;
        },
      },
    );
    result = await Promise.race([work, timeout]);
  } catch {
    result = committing ? 'unknown' : 'failed';
  } finally {
    clearTimeout(timer!);
  }
  if (result === 'unknown' || !key || !token) {
    throw new Error(
      'Discord command receipt is uncertain. A replay gap remains.',
    );
  }
  const saved =
    rawChannelId &&
    actorId &&
    typeof result !== 'string' &&
    (result.outcome === 'saved' || result.outcome === 'duplicate');
  await ackDiscordInteraction(
    botToken,
    interaction,
    saved ? `Gantry received ${text}.` : failure,
  );
}

export function deferDiscordInteraction(
  botToken: string,
  interaction: DiscordInteraction,
) {
  return initialResponse(botToken, interaction, {
    type: 5,
    data: { flags: 64 },
  });
}

export function ackDiscordInteraction(
  botToken: string,
  interaction: DiscordInteraction,
  content: string,
) {
  return initialResponse(botToken, interaction, {
    type: 4,
    data: { content, flags: 64, allowed_mentions: { parse: [] } },
  });
}

async function initialResponse(
  botToken: string,
  interaction: DiscordInteraction,
  body: unknown,
): Promise<void> {
  const response = await fetch(
    `${DISCORD_API_ROOT}/interactions/${encodeURIComponent(interaction.id || '')}/${encodeURIComponent(interaction.token || '')}/callback`,
    {
      method: 'POST',
      headers: discordHeaders(botToken),
      body: JSON.stringify(body),
    },
  );
  if (!response.ok)
    throw new Error(
      'Discord did not accept the interaction response. A replay gap remains.',
    );
}

export async function updateDiscordInteractionResponse(
  applicationId: string,
  interaction: DiscordInteraction,
  content: string,
): Promise<void> {
  const response = await fetch(
    `${DISCORD_API_ROOT}/webhooks/${encodeURIComponent(applicationId)}/${encodeURIComponent(interaction.token || '')}/messages/@original`,
    {
      method: 'PATCH',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        content,
        allowed_mentions: { parse: [] },
      }),
    },
  );
  if (!response.ok)
    throw new Error(
      'Discord could not update the interaction response. A replay gap remains.',
    );
}
