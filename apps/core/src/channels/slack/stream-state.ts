import type { StreamingChunkResult } from '../../domain/messages/streaming-chunk-result.js';

export interface ActiveStreamState {
  replyTs?: string;
  channelId: string;
  threadId?: string;
  rawBuffer: string;
  lastSentText: string;
  lastNativeText: string;
  messageTs?: string;
  fallbackMessageTs: string[];
  nativeStreamTs?: string;
  nativeEnabled: boolean;
  lastFlushAt: number;
}

/** Every visible flush reports its references before a reset can discard them. */
export function slackStreamChunkResult(
  state: ActiveStreamState,
  delivered: boolean,
): StreamingChunkResult {
  const ok = delivered || Boolean(state.messageTs || state.nativeStreamTs);
  const ids = slackStreamMessageIds(state);
  return ok && ids.length > 0 ? { externalMessageIds: ids } : ok;
}

export function slackStreamMessageIds(state: ActiveStreamState) {
  return [
    ...new Set([
      state.nativeStreamTs,
      state.messageTs,
      ...state.fallbackMessageTs,
    ]),
  ].filter((ts): ts is string => Boolean(ts));
}

/**
 * What a plain post still has to send after a native stream showed `streamed`
 * (raw Markdown) of `raw`, converted with `format`. Cutting the converted
 * text keeps the spacing between the shown part and the rest.
 */
export function slackUnstreamedTail(
  raw: string,
  streamed: string,
  format: (text: string) => string,
): string {
  const whole = format(raw);
  const shown = streamed ? format(streamed) : '';
  if (whole.startsWith(shown)) return whole.slice(shown.length);
  let i = 0;
  while (i < raw.length && i < streamed.length && raw[i] === streamed[i])
    i += 1;
  return format(raw.slice(i));
}
