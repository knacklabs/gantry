import { unlink } from 'node:fs/promises';
import type { Message } from 'grammy/types';
import type { InboundAttemptContext } from '../../domain/ports/inbound-events.js';
import type { NewMessage, NewMessageAttachment } from '../../domain/types.js';
import {
  buildTriggerPattern,
  triggerForRoute,
} from '../../shared/trigger-pattern.js';
import { findConversationRoutesForChat } from '../../shared/thread-queue-key.js';
import {
  checkTelegramBudget,
  type TelegramDownloadedFile,
} from '../telegram-file-download.js';
import type { ChannelOpts } from '../channel-provider.js';
import {
  telegramMessageIdentity,
  type TelegramUpdate,
} from './text-message-handler.js';

function describeMedia(message: Message): {
  placeholder: string;
  file?: { kind: NewMessageAttachment['kind']; id: string; name: string };
} {
  const {
    message_id: id,
    photo,
    video,
    voice,
    audio,
    document,
    sticker,
    venue,
    location,
    contact,
  } = message;
  if (photo) {
    const largest = photo.at(-1);
    return {
      placeholder: '[Photo]',
      file: largest && {
        kind: 'image',
        id: largest.file_id,
        name: `photo_${id}`,
      },
    };
  }
  if (video)
    return {
      placeholder: '[Video]',
      file: { kind: 'video', id: video.file_id, name: `video_${id}` },
    };
  if (voice)
    return {
      placeholder: '[Voice message]',
      file: { kind: 'audio', id: voice.file_id, name: `voice_${id}` },
    };
  if (audio)
    return {
      placeholder: '[Audio]',
      file: {
        kind: 'audio',
        id: audio.file_id,
        name: audio.file_name || `audio_${id}`,
      },
    };
  if (document) {
    const name = document.file_name || 'file';
    return {
      placeholder: `[Document: ${name}]`,
      file: { kind: 'file', id: document.file_id, name },
    };
  }
  if (sticker) return { placeholder: `[Sticker ${sticker.emoji || ''}]` };
  // Telegram includes the location alongside a venue.
  if (venue)
    return {
      placeholder: `[Venue: ${venue.title}; ${venue.address}; ${venue.location.latitude}, ${venue.location.longitude}]`,
    };
  if (location)
    return {
      placeholder: `[Location: ${location.latitude}, ${location.longitude}]`,
    };
  if (contact) {
    const name = [contact.first_name, contact.last_name]
      .filter(Boolean)
      .join(' ');
    return { placeholder: `[Contact: ${name}; ${contact.phone_number}]` };
  }
  throw new Error('Telegram media is missing');
}

export async function decodeTelegramMedia(input: {
  payload: unknown;
  opts: ChannelOpts;
  context: Pick<InboundAttemptContext, 'signal' | 'remainingMs'>;
  downloadFile: (
    fileId: string,
    folder: string,
    filename: string,
  ) => Promise<TelegramDownloadedFile | null>;
}): Promise<NewMessage | null> {
  const { opts, context } = input;
  const { message, me } = input.payload as TelegramUpdate;
  if (!message) throw new Error('Telegram message is missing');
  const { placeholder, file } = describeMedia(message);
  const decoded: NewMessage = {
    ...telegramMessageIdentity(message, me),
    content: placeholder,
  };
  const { chat_jid: chatJid, isGroup } = decoded;
  checkTelegramBudget(context);
  const accountIds = opts.inboundProviderAccountIds?.length
    ? opts.inboundProviderAccountIds
    : [opts.providerAccountId];
  const routesForChat = () => {
    const routes = opts.conversationRoutes();
    return accountIds.flatMap((accountId) =>
      findConversationRoutesForChat(
        routes,
        chatJid,
        decoded.thread_id,
        accountId,
      ),
    );
  };
  let matches = routesForChat();
  if (!matches.length) {
    // Routed messages carry metadata into the worker's guarded write.
    // Unregistered chats have no handoff that can save their metadata.
    await opts.onChatMetadata(
      chatJid,
      decoded.timestamp,
      undefined,
      'telegram',
      isGroup,
      { providerAccountId: opts.providerAccountId },
    );
    checkTelegramBudget(context);
    if (isGroup) return null;
    await opts.ensureMessageRoute?.(chatJid, {
      ...decoded,
      providerAccountId: opts.providerAccountId,
    });
    checkTelegramBudget(context);
    matches = routesForChat();
  }
  const caption = message.caption ? ` ${message.caption}` : '';
  decoded.content += caption;
  if (!file?.id || !matches.length) return decoded;

  const trigger = message.caption?.trim();
  const selected =
    matches.length > 1 && trigger
      ? matches.filter(([, route]) =>
          buildTriggerPattern(triggerForRoute(route)).test(trigger),
        )
      : [];
  const folders = new Set(
    (selected.length === 1 ? selected : matches).map(
      ([, route]) => route.folder,
    ),
  );
  const attachment: NewMessageAttachment = {
    id: `telegram-attachment:${chatJid}:${decoded.id}`,
    kind: file.kind,
    externalId: file.id,
    file_name: file.name,
  };
  decoded.attachments = [attachment];
  if (folders.size === 1) {
    const downloaded = await input.downloadFile(
      file.id,
      [...folders][0],
      file.name,
    );
    try {
      checkTelegramBudget(context);
    } catch (error) {
      if (downloaded) await unlink(downloaded.filePath);
      throw error;
    }
    if (downloaded) {
      attachment.storageRef = downloaded.storageRef;
      decoded.content = `${placeholder} (${downloaded.storageRef})${caption}`;
    }
  }
  return decoded;
}
