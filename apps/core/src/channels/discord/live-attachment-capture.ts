import { logger } from '../../infrastructure/logging/logger.js';
import type { MaterializeProviderAttachment } from '../channel-provider.js';
import { discordMessageAttachments } from './conversation-context.js';
import {
  abortableReader,
  fetchDiscordCdnAttachment,
} from './historical-attachment-fetcher.js';
import type { DiscordMessageCreate } from './types.js';

type DiscordAttachments = NonNullable<
  ReturnType<typeof discordMessageAttachments>
>;

export async function captureLiveDiscordAttachments(input: {
  message: DiscordMessageCreate;
  attachments: DiscordAttachments;
  materialize?: MaterializeProviderAttachment;
  remainingMs(): number;
  signal: AbortSignal;
}): Promise<DiscordAttachments> {
  input.signal.throwIfAborted();
  if (!input.materialize) return input.attachments;
  const captured: DiscordAttachments = [];
  const reclaim: Array<() => Promise<void>> = [];
  try {
    for (const attachment of input.attachments) {
      input.signal.throwIfAborted();
      const remaining = input.remainingMs();
      if (remaining <= 0)
        throw new Error('Discord attachment deadline expired');
      const providerAttachment = input.message.attachments?.find(
        (candidate) => candidate.id === attachment.externalId,
      );
      if (!providerAttachment?.url) {
        captured.push(attachment);
        continue;
      }
      try {
        const materialized = await captureAttachmentWithinDeadline({
          url: providerAttachment.url,
          fileName: providerAttachment.filename || 'attachment.bin',
          materialize: input.materialize,
          signal: input.signal,
          // Share the remaining attempt with siblings and the cache write.
          deadlineMs: Math.floor(
            remaining / (input.attachments.length - captured.length + 1),
          ),
        });
        if (!materialized) {
          captured.push(attachment);
          continue;
        }
        captured.push({ ...attachment, storageRef: materialized.storageRef });
        reclaim.push(materialized.reclaim);
      } catch {
        input.signal.throwIfAborted();
        logger.warn(
          { attachmentId: providerAttachment.id },
          'Discord attachment capture failed',
        );
        captured.push(attachment);
      }
    }
    input.signal.throwIfAborted();
    if (input.remainingMs() <= 0)
      throw new Error('Discord attachment deadline expired');
    return captured;
  } catch (error) {
    await reclaimDiscordAttachments(reclaim, error);
    throw error;
  }
}

async function captureAttachmentWithinDeadline(input: {
  url: string;
  fileName: string;
  materialize: MaterializeProviderAttachment;
  signal: AbortSignal;
  deadlineMs: number;
}) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, input.signal]);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const capture = (async () => {
    const response = await fetchDiscordCdnAttachment(input.url, signal);
    if (signal.aborted || !response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    return input.materialize({
      fileName: input.fileName,
      content: abortableReader(response.body.getReader(), signal),
    });
  })();
  const deadline = new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    });
    timeout = setTimeout(() => controller.abort(), input.deadlineMs);
  });
  try {
    return await Promise.race([capture, deadline]);
  } catch (error) {
    if (signal.aborted) {
      void capture
        .then((materialized) => materialized?.reclaim())
        .catch(() => undefined);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

async function reclaimDiscordAttachments(
  reclaim: Array<() => Promise<void>>,
  decodeError: unknown,
): Promise<void> {
  const results = await Promise.allSettled(reclaim.map((remove) => remove()));
  const cleanupErrors = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : [],
  );
  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      [decodeError, ...cleanupErrors],
      'Failed to reclaim Discord attachment materializations',
    );
  }
}
