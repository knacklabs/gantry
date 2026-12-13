import https from 'https';
import { setTimeout as delay } from 'node:timers/promises';
import { Bot } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';

import type {
  InboundConnectionScope,
  InboundEventCodec,
  InboundEventSaver,
} from '../../domain/ports/inbound-events.js';

import {
  escapeTelegramMarkdownV2Literal,
  type TelegramContext,
} from './channel-shared.js';

export function createTelegramBotRuntime(
  botToken: string,
): Bot<TelegramContext> {
  const bot = new Bot<TelegramContext>(botToken, {
    client: {
      baseFetchConfig: { agent: https.globalAgent, compress: true },
    },
  });
  bot.api.config.use(autoRetry());
  return bot;
}

export function registerTelegramBotCommands(
  bot: Bot<TelegramContext>,
  assistantName: string,
): void {
  void bot.api
    .setMyCommands([
      { command: 'gantry', description: 'Open Gantry commands' },
      { command: 'chatid', description: 'Show this chat ID' },
      { command: 'ping', description: 'Check bot status' },
    ])
    .catch(() => undefined);

  bot.command('chatid', (ctx) => {
    const chatId = ctx.chat.id;
    const chatType = ctx.chat.type;
    const chatName =
      chatType === 'private'
        ? ctx.from?.first_name || 'Private'
        : (ctx.chat as any).title || 'Unknown';

    ctx.reply(
      `Chat ID: \`tg:${escapeTelegramMarkdownV2Literal(String(chatId))}\`\nName: ${escapeTelegramMarkdownV2Literal(chatName)}\nType: ${escapeTelegramMarkdownV2Literal(chatType)}`,
      { parse_mode: 'MarkdownV2' },
    );
  });

  bot.command('ping', (ctx) => {
    ctx.reply(`${assistantName} is online.`);
  });
}

const TELEGRAM_SAVE_RETRY_MS = 100;

export function registerTelegramInbox(
  bot: Bot<TelegramContext>,
  codec: InboundEventCodec,
  save: InboundEventSaver,
  scope: InboundConnectionScope,
): void {
  // grammY stop() sends a final getUpdates before middleware finishes. Keep
  // the current update available for redelivery if shutdown interrupts a save.
  let pending: number | undefined;
  bot.api.config.use((prev, method, payload, signal) => {
    if (
      method === 'getUpdates' &&
      pending !== undefined &&
      'offset' in payload &&
      Number(payload.offset) > pending
    )
      return prev(method, { ...payload, offset: pending }, signal);
    return prev(method, payload, signal);
  });

  bot.use(async (ctx, next) => {
    // Persist the bot identity with the wire update so replay needs no getMe.
    const classified = codec.classify(
      { ...ctx.update, me: { id: ctx.me.id, username: ctx.me.username } },
      scope,
    );
    if (classified.outcome === 'unsupported') return next();
    pending = ctx.update.update_id;
    do {
      // The bound saver retains the FIFO position across database failures.
      try {
        const result = await save(classified.event, 'retry');
        if (result.outcome === 'saved' || result.outcome === 'duplicate') {
          pending = undefined;
          return;
        }
      } catch {
        // Letting an error reach grammY would advance the offset.
      }
      if (bot.isRunning()) await delay(TELEGRAM_SAVE_RETRY_MS);
    } while (bot.isRunning());
  });
}
