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
