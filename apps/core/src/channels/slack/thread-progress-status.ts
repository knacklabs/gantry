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
/** The old text method drops its line after about two minutes; refresh well inside that. */
const LEGACY_REFRESH_MS = 30_000;
/** A late heartbeat inside this time after a turn ended cannot set processing again. */
const ENDED_TURN_MS = 30_000;
const REFUSAL_LATCH_MS = 10 * 60_000;
/** After a transient failure, the heartbeat waits this long before asking again. */
const TRANSIENT_BACKOFF_MS = 30_000;
const SESSION_METHOD = 'agents.sessions.setStatus';
const LEGACY_METHOD = 'assistant.threads.setStatus';
const STATUS_CALL_MESSAGE = 'Slack thread status call';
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
  status: 'processing' | 'active';
  /** The text the legacy method shows; the session method has no text. */
  text: string;
  sentAt: number;
  progressText?: string;
  /** The turn replied or ended: the heartbeat must not show the line again. */
  replied: boolean;
  /** Set once the turn ended: no processing write before this time. */
  endedUntil?: number;
};

export interface SlackThreadStatus {
  /** Mark the thread as processing; throws on transient failures. */
  thinking(channelId: string, threadTs: string): Promise<void>;
  /** Return the session to active at a turn end; throws on transient failures. */
  clear(channelId: string, threadTs: string): Promise<void>;
  /** Mark processing, or active when `done`. */
  progress(input: {
    channelId: string;
    threadTs: string;
    text: string;
    done: boolean;
    logFields: Record<string, unknown>;
  }): Promise<boolean>;
  /** The app replied: stop re-asserting processing until the turn ends. */
  replyPosted(channelId: string, threadTs: string | undefined): void;
  /** A new inbound message starts a turn: forget the last turn's state. */
  beginTurn(channelId: string, threadTs: string): void;
}

type SessionStatus = 'processing' | 'active';

/**
 * The one owner of a Slack adapter's agent session status. Typing and
 * progress both write through it, so they cannot overwrite each other, and one
 * latch keeps Slack from being asked again after it refuses the status.
 */
export function createSlackThreadStatus(deps: {
  app: () => SlackThreadStatusApp | null;
  logger: SlackThreadStatusLogger;
}): SlackThreadStatus {
  const entries = new Map<string, ThreadStatusEntry>();
  /** Keys whose first processing write is in flight; `replied` notes a reply that landed meanwhile. */
  const inFlight = new Map<string, { replied: boolean }>();
  const channelLatches = new Map<string, number>();
  const transientBackoffUntil = new Map<string, number>();
  let accountLatchUntil = 0;
  /** Channels where the session method was refused and the old method worked. */
  const legacyChannels = new Map<string, number>();
  const isLegacyChannel = (channelId: string): boolean => {
    const until = legacyChannels.get(channelId);
    if (until === undefined) return false;
    if (until > nowMs()) return true;
    legacyChannels.delete(channelId);
    return false;
  };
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

  /** One Slack call, logged. Resolves the Slack code on refusal; throws on transient failures. */
  const call = async (
    method: string,
    channelId: string,
    threadTs: string,
    status: string,
  ): Promise<{ code?: string }> => {
    const app = deps.app();
    if (!app) throw new Error('Slack app is not connected');
    const fields = { method, channelId, threadTs, status };
    let result: unknown;
    try {
      result = await app.client.apiCall(method, {
        channel_id: channelId,
        thread_ts: threadTs,
        status,
      });
    } catch (err) {
      const code = thrownSlackCode(err);
      deps.logger.info(
        { ...fields, ok: false, slackError: code ?? 'thrown' },
        STATUS_CALL_MESSAGE,
      );
      if (!code || TRANSIENT_CODES.has(code)) throw err;
      return { code };
    }
    if ((result as { ok?: unknown } | null)?.ok === true) {
      deps.logger.info({ ...fields, ok: true }, STATUS_CALL_MESSAGE);
      return {};
    }
    const returned = (result as { error?: unknown } | null)?.error;
    const code =
      typeof returned === 'string' && returned ? returned : 'unknown_error';
    deps.logger.info(
      { ...fields, ok: false, slackError: code },
      STATUS_CALL_MESSAGE,
    );
    if (TRANSIENT_CODES.has(code))
      throw new SlackThreadStatusTransientError(code);
    return { code };
  };

  /**
   * Set the session status. The session method is used unless Slack says it
   * is unavailable for this app; then the old text method is used for a while.
   */
  const write = async (
    channelId: string,
    threadTs: string,
    status: SessionStatus,
    legacyText: string,
  ): Promise<{ code?: string }> => {
    const legacyCall = () =>
      call(
        LEGACY_METHOD,
        channelId,
        threadTs,
        status === 'active' ? '' : legacyText,
      );
    if (isLegacyChannel(channelId)) return legacyCall();
    const result = await call(SESSION_METHOD, channelId, threadTs, status);
    if (!result.code || ACCOUNT_WIDE_CODES.has(result.code)) return result;
    // Slack refused the session method for another reason: ask the old
    // method once before treating the refusal as final.
    const legacy = await legacyCall();
    if (legacy.code) return legacy;
    legacyChannels.set(channelId, nowMs() + REFUSAL_LATCH_MS);
    deps.logger.warn(
      { channelId, threadTs, slackError: result.code },
      'Slack agent session status refused; using the thread status method for this channel for 10 minutes',
    );
    return legacy;
  };

  const endedEntry = (): ThreadStatusEntry => ({
    status: 'active',
    text: '',
    sentAt: nowMs(),
    replied: true,
    endedUntil: nowMs() + ENDED_TURN_MS,
  });

  const isEnded = (entry: ThreadStatusEntry | undefined): boolean =>
    entry?.endedUntil !== undefined && entry.endedUntil > nowMs();

  return {
    async thinking(channelId, threadTs) {
      if (isLatched(channelId)) return;
      const key = entryKey(channelId, threadTs);
      if ((transientBackoffUntil.get(key) ?? 0) > nowMs()) return;
      let entry = entries.get(key);
      if (isEnded(entry)) return;
      if (entry?.endedUntil !== undefined) {
        entries.delete(key);
        entry = undefined;
      }
      if (entry?.replied) return;
      const text = entry?.progressText ?? SLACK_THINKING_STATUS;
      if (entry?.status === 'processing') {
        // The session stays processing until set active; only the old text
        // method needs the line refreshed.
        const legacy = isLegacyChannel(channelId);
        if (
          !legacy ||
          (entry.text === text && nowMs() - entry.sentAt < LEGACY_REFRESH_MS)
        )
          return;
      }
      let code: string | undefined;
      const flight = { replied: false };
      inFlight.set(key, flight);
      try {
        ({ code } = await write(channelId, threadTs, 'processing', text));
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
      // the end-of-turn write still happens and the heartbeat stays off.
      entries.set(key, {
        status: 'processing',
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
      if (!entry || isEnded(entry)) return;
      // A refusal latch only blocks new processing writes: a processing
      // session must always be set active. A thrown write keeps the entry, so
      // the next clear retries; it is retried once here.
      let code: string | undefined;
      try {
        ({ code } = await write(channelId, threadTs, 'active', ''));
      } catch {
        ({ code } = await write(channelId, threadTs, 'active', ''));
      }
      if (code) latch({ channelId, threadTs, code }, REFUSED_MESSAGE);
      if (entry.replied) entries.set(key, endedEntry());
      else entries.delete(key);
    },

    async progress({ channelId, threadTs, text, done, logFields }) {
      if (!done && isLatched(channelId)) return false;
      const key = entryKey(channelId, threadTs);
      const fields = { channelId, threadTs, statusText: text, ...logFields };
      const status: SessionStatus = done ? 'active' : 'processing';
      const prior = entries.get(key);
      // Progress after the turn ended must not mark the session processing.
      if (!done && isEnded(prior)) return false;
      if (
        !done &&
        prior?.status === 'processing' &&
        !prior.endedUntil &&
        !isLegacyChannel(channelId)
      ) {
        // Already processing: the session method carries no text to update.
        prior.progressText = text;
        return true;
      }
      try {
        const { code } = await write(channelId, threadTs, status, text);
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
      // A finished turn stays active: the heartbeat cannot bring processing back.
      entries.set(
        key,
        done
          ? endedEntry()
          : {
              status: 'processing',
              text,
              sentAt: nowMs(),
              progressText: text,
              replied: false,
            },
      );
      deps.logger.info(fields, 'Progress lifecycle slack thread status sent');
      return true;
    },

    replyPosted(channelId, threadTs) {
      if (!threadTs) return;
      const key = entryKey(channelId, threadTs);
      const entry = entries.get(key);
      if (entry) entry.replied = true;
      // No entry yet: if the first write is in flight, note the reply so the
      // end-of-turn write still happens.
      else {
        const flight = inFlight.get(key);
        if (flight) flight.replied = true;
      }
    },

    beginTurn(channelId, threadTs) {
      const key = entryKey(channelId, threadTs);
      transientBackoffUntil.delete(key);
      entries.delete(key);
    },
  };
}

const WAITING_FOR_USER_TEXT = 'Waiting for your input.';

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
  // Waiting for the user is not processing: the pause already set it active.
  if (!input.options.done && trimmedText === WAITING_FOR_USER_TEXT) return true;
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
