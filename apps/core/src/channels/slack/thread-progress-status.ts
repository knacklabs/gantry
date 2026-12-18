import type { ProgressUpdateOptions } from '../../domain/types.js';
import { nowMs } from '../../shared/time/datetime.js';
import { slackThreadTsFromThreadId } from './thread-ts.js';

type SlackThreadStatusApp = {
  client: {
    apiCall(method: string, input: Record<string, unknown>): Promise<unknown>;
  };
};

type SlackThreadStatusLogger = {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
};

export const SLACK_THINKING_STATUS = 'is thinking…';
/** Slack drops a status after about two minutes; refresh well inside that. */
const THINKING_REFRESH_MS = 30_000;
const REFUSAL_LATCH_MS = 10 * 60_000;
/** After a transient failure, the heartbeat waits this long before asking again. */
const TRANSIENT_BACKOFF_MS = 30_000;
const SET_STATUS_METHOD = 'assistant.threads.setStatus';
const REFUSED_MESSAGE =
  'Slack thread status refused; skipping it for 10 minutes';
const PROGRESS_FAILED_MESSAGE = 'Progress lifecycle slack thread status failed';

/** Slack codes that may pass on retry. Any other code is a refusal. */
const TRANSIENT_CODES = new Set([
  'ratelimited',
  'internal_error',
  'fatal_error',
  'service_unavailable',
  'request_timeout',
]);
/** Refusals about the token or app, so every channel is affected. */
const ACCOUNT_WIDE_CODES = new Set([
  'missing_scope',
  'not_allowed_token_type',
  'invalid_auth',
  'token_revoked',
  'account_inactive',
  'team_access_not_granted',
]);

class SlackThreadStatusTransientError extends Error {
  readonly name = 'SlackThreadStatusTransientError';
  constructor(readonly code: string) {
    super(`Slack thread status failed: ${code}`);
  }
}

/** Bolt's WebClient throws platform errors with the Slack code in `data.error`. */
function thrownSlackCode(err: unknown): string | undefined {
  const code = (err as { data?: { error?: unknown } } | null)?.data?.error;
  return typeof code === 'string' && code ? code : undefined;
}

type ThreadStatusEntry = {
  text: string;
  sentAt: number;
  progressText?: string;
  /** The turn replied or ended: the heartbeat must not show the line again. */
  replied: boolean;
  /** A terminal status text that must stay on screen: nothing clears it. */
  final?: boolean;
  /** The line was already written empty, so the turn-end clear can skip. */
  cleared?: boolean;
};

export interface SlackThreadStatus {
  /** Show "is thinking…" (or the active progress text); throws on transient failures. */
  thinking(channelId: string, threadTs: string): Promise<void>;
  /** Clear the line if it is live; throws on transient failures. */
  clear(channelId: string, threadTs: string): Promise<void>;
  /** Write progress text, or clear the line when `text` is empty. */
  progress(input: {
    channelId: string;
    threadTs: string;
    text: string;
    done: boolean;
    logFields: Record<string, unknown>;
  }): Promise<boolean>;
  /** Slack clears the line itself when the app replies; stop refreshing it. */
  replyPosted(channelId: string, threadTs: string | undefined): void;
}

/**
 * The one owner of a Slack adapter's "assistant thread status" line. Typing and
 * progress both write through it, so they cannot overwrite each other, and one
 * latch keeps Slack from being asked again after it refuses the line.
 */
export function createSlackThreadStatus(deps: {
  app: () => SlackThreadStatusApp | null;
  logger: SlackThreadStatusLogger;
}): SlackThreadStatus {
  const entries = new Map<string, ThreadStatusEntry>();
  /** Keys whose first "is thinking…" write is in flight; `replied` notes a reply that landed meanwhile. */
  const inFlight = new Map<string, { replied: boolean }>();
  const channelLatches = new Map<string, number>();
  const transientBackoffUntil = new Map<string, number>();
  let accountLatchUntil = 0;
  const entryKey = (channelId: string, threadTs: string) =>
    `${channelId}:${threadTs}`;

  const isLatched = (channelId: string): boolean => {
    const now = nowMs();
    if (accountLatchUntil > now) return true;
    const until = channelLatches.get(channelId);
    if (until === undefined) return false;
    if (until > now) return true;
    channelLatches.delete(channelId);
    return false;
  };

  const latch = (
    input: { channelId: string; threadTs: string; code: string },
    message: string,
    extra: Record<string, unknown> = {},
  ): void => {
    if (isLatched(input.channelId)) return;
    const until = nowMs() + REFUSAL_LATCH_MS;
    if (ACCOUNT_WIDE_CODES.has(input.code)) accountLatchUntil = until;
    else channelLatches.set(input.channelId, until);
    deps.logger.warn(
      {
        channelId: input.channelId,
        threadTs: input.threadTs,
        slackError: input.code,
        ...extra,
      },
      message,
    );
  };

  /** Resolves 'refused' with the Slack code; throws on transient failures. */
  const write = async (
    channelId: string,
    threadTs: string,
    status: string,
  ): Promise<{ code?: string }> => {
    const app = deps.app();
    if (!app) throw new Error('Slack app is not connected');
    let result: unknown;
    try {
      result = await app.client.apiCall(SET_STATUS_METHOD, {
        channel_id: channelId,
        thread_ts: threadTs,
        status,
      });
    } catch (err) {
      const code = thrownSlackCode(err);
      if (!code || TRANSIENT_CODES.has(code)) throw err;
      return { code };
    }
    if ((result as { ok?: unknown } | null)?.ok === true) return {};
    const returned = (result as { error?: unknown } | null)?.error;
    const code =
      typeof returned === 'string' && returned ? returned : 'unknown_error';
    if (TRANSIENT_CODES.has(code))
      throw new SlackThreadStatusTransientError(code);
    return { code };
  };

  const clearLine = async (
    channelId: string,
    threadTs: string,
  ): Promise<{ code?: string }> => {
    try {
      return await write(channelId, threadTs, '');
    } finally {
      entries.delete(entryKey(channelId, threadTs));
    }
  };

  return {
    async thinking(channelId, threadTs) {
      if (isLatched(channelId)) return;
      const key = entryKey(channelId, threadTs);
      if ((transientBackoffUntil.get(key) ?? 0) > nowMs()) return;
      const entry = entries.get(key);
      if (entry?.replied) return;
      const text = entry?.progressText ?? SLACK_THINKING_STATUS;
      if (
        entry &&
        entry.text === text &&
        nowMs() - entry.sentAt < THINKING_REFRESH_MS
      )
        return;
      let code: string | undefined;
      const flight = { replied: false };
      inFlight.set(key, flight);
      try {
        ({ code } = await write(channelId, threadTs, text));
      } catch (err) {
        // The caller warns and retries once; the heartbeat then stays quiet
        // until the backoff ends.
        transientBackoffUntil.set(key, nowMs() + TRANSIENT_BACKOFF_MS);
        throw err;
      } finally {
        inFlight.delete(key);
      }
      transientBackoffUntil.delete(key);
      if (code) {
        latch({ channelId, threadTs, code }, REFUSED_MESSAGE);
        return;
      }
      // A reply may have landed while this write was in flight; keep that so
      // the end-of-turn clear still happens and the heartbeat stays off.
      entries.set(key, {
        text,
        sentAt: nowMs(),
        progressText: entry?.progressText,
        replied: flight.replied || (entries.get(key)?.replied ?? false),
      });
    },

    async clear(channelId, threadTs) {
      const key = entryKey(channelId, threadTs);
      transientBackoffUntil.delete(key);
      const entry = entries.get(key);
      if (!entry || entry.final || entry.cleared || isLatched(channelId)) {
        entries.delete(key);
        return;
      }
      const { code } = await clearLine(channelId, threadTs);
      if (code) latch({ channelId, threadTs, code }, REFUSED_MESSAGE);
    },

    async progress({ channelId, threadTs, text, done, logFields }) {
      if (isLatched(channelId)) return false;
      const key = entryKey(channelId, threadTs);
      const fields = { channelId, threadTs, statusText: text, ...logFields };
      try {
        const { code } = await write(channelId, threadTs, text);
        if (code) {
          latch({ channelId, threadTs, code }, PROGRESS_FAILED_MESSAGE, {
            ...logFields,
            statusText: text,
          });
          return false;
        }
      } catch (err) {
        deps.logger.warn({ ...fields, err }, PROGRESS_FAILED_MESSAGE);
        return false;
      }
      // Empty text cleared the line; keep the entry replied so the heartbeat
      // cannot bring "is thinking…" back. A terminal status text is final.
      entries.set(key, {
        text,
        sentAt: nowMs(),
        progressText: done || !text ? undefined : text,
        replied: done || !text,
        final: done && Boolean(text),
        cleared: !text,
      });
      deps.logger.info(fields, 'Progress lifecycle slack thread status sent');
      return true;
    },

    replyPosted(channelId, threadTs) {
      if (!threadTs) return;
      const key = entryKey(channelId, threadTs);
      const entry = entries.get(key);
      if (entry) entry.replied = true;
      // No entry yet: if the first write is in flight, note the reply so the
      // end-of-turn clear still removes what that write shows.
      else {
        const flight = inFlight.get(key);
        if (flight) flight.replied = true;
      }
    },
  };
}

export function isSlackTerminalSuccessText(text: string): boolean {
  return text === 'Done.';
}

export async function handleSlackThreadProgressStatus(input: {
  status: SlackThreadStatus;
  channelId: string;
  key: string;
  text: string;
  options: ProgressUpdateOptions;
  onDone: () => void;
}): Promise<boolean> {
  const threadTs = slackThreadTsFromThreadId(input.options.threadId);
  if (!threadTs) return false;
  const actionOnly = Boolean(
    input.options.actionOnly && input.options.actionAffordances?.length,
  );
  const trimmedText = input.text.trim();
  const clearingTerminalStatus = Boolean(
    input.options.done && isSlackTerminalSuccessText(trimmedText),
  );
  const statusText = clearingTerminalStatus
    ? ''
    : actionOnly
      ? 'Looking into it...'
      : trimmedText;
  if (!statusText && !clearingTerminalStatus) return false;
  const sent = await input.status.progress({
    channelId: input.channelId,
    threadTs,
    text: statusText,
    done: Boolean(input.options.done),
    logFields: {
      key: input.key,
      done: input.options.done ?? false,
      replaceOnly: input.options.replaceOnly ?? false,
      generation: input.options.generation,
    },
  });
  if (!sent) return false;
  if (input.options.done) input.onDone();
  return true;
}
