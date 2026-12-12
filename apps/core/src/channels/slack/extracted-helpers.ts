import type { App } from '@slack/bolt';

import type { MessageDeliveryResult } from '../../domain/types.js';
import { logger } from '../../infrastructure/logging/logger.js';
import {
  uploadSlackTextFallback,
  type SlackSnippetFallbackInput,
  type SlackSnippetFallbackResult,
} from './file-delivery.js';

export async function sendSlackSnippetFallback(
  input: SlackSnippetFallbackInput & { app: App | null },
): Promise<SlackSnippetFallbackResult | null> {
  if (!input.app) return null;
  try {
    const uploaded = await uploadSlackTextFallback({
      app: input.app,
      channelId: input.channelId,
      text: input.text,
      threadTs: input.threadId,
    });
    return {
      fallbackArtifactId: uploaded.fileId,
      externalMessageIds: uploaded.externalMessageIds,
    };
  } catch (error) {
    logger.warn(
      { channelId: input.channelId, reason: input.reason, error },
      'Slack snippet fallback upload failed; using split text delivery',
    );
    return null;
  }
}

// A missing response can hide a successful post. Send exactly one request.
export async function postSlackNotification(
  botToken: string,
  channelId: string,
  text: string,
): Promise<MessageDeliveryResult> {
  const response = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${botToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ channel: channelId, text }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  const result = response.ok
    ? ((await response.json()) as { ok?: boolean; ts?: string })
    : null;
  if (result?.ok !== true || typeof result.ts !== 'string' || !result.ts.trim())
    throw new Error('Slack did not confirm the notification.');
  return { externalMessageId: result.ts };
}
