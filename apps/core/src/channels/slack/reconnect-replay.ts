import { setTimeout as delay } from 'node:timers/promises';
import { isSessionCommandText } from '../../application/sessions/session-command-parse.js';
import type {
  SlackReplay,
  SlackTimeline,
} from '../../domain/ports/inbound-events.js';
import { logger } from '../../infrastructure/logging/logger.js';
import { nowMs } from '../../shared/time/datetime.js';
import { buildTriggerPattern } from '../../shared/trigger-pattern.js';
import {
  findConversationRoutesForChat,
  parseAgentThreadQueueKey,
} from '../../shared/thread-queue-key.js';
import type { ChannelOpts } from '../channel-provider.js';
import { asRecord } from './canvas-support.js';
import { classifySlackEvent } from './channel-message-ingest.js';

const routeCheckMs = 1000;
const requestTimeoutMs = 15000;
const maxBackoffMs = 30000;

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{1,20}(\.\d{1,20})?$/.test(value))
    throw new Error('invalid_timestamp');
  return value;
}

// Compare all decimal places without rounding a Slack ID through Number.
function compare(a: string, b: string) {
  const key = (value: string) => {
    const [whole, fraction = ''] = timestamp(value).split('.');
    return whole.padStart(20, '0') + fraction.padEnd(20, '0');
  };
  const left = key(a),
    right = key(b);
  return left === right ? 0 : left < right ? -1 : 1;
}

function timelines(opts: ChannelOpts) {
  const accounts = opts.inboundProviderAccountIds?.length
    ? opts.inboundProviderAccountIds
    : [opts.providerAccountId];
  const result = new Map<string, SlackTimeline>();
  for (const [key, route] of Object.entries(opts.conversationRoutes())) {
    const parsed = parseAgentThreadQueueKey(key);
    if (
      !parsed.chatJid.startsWith('sl:') ||
      !accounts.includes(
        parsed.providerAccountId ?? route.providerAccountId?.trim(),
      )
    )
      continue;
    const rawChannelId = parsed.chatJid.slice(3);
    if (!rawChannelId) continue;
    const timeline = { rawChannelId, rawThreadId: parsed.threadId ?? null };
    result.set(JSON.stringify(timeline), timeline);
  }
  return result;
}

interface Scan {
  timeline: SlackTimeline;
  upper: string;
  expected?: string;
  boundary?: string;
  last?: string;
  cursor?: string;
  seen: Set<string>;
  retryAt: number;
  failures: number;
}

function parsePage(body: unknown) {
  const page = asRecord(body);
  const metadata = asRecord(page?.response_metadata);
  const next = metadata?.next_cursor;
  if (
    page?.ok !== true ||
    !Array.isArray(page.messages) ||
    (page.has_more !== undefined && typeof page.has_more !== 'boolean') ||
    (page.response_metadata !== undefined && !metadata) ||
    (next !== undefined && (typeof next !== 'string' || next.trim() !== next))
  )
    throw new Error('invalid_page');
  return {
    messages: page.messages as unknown[],
    more: page.has_more === true,
    next,
  };
}

async function readPage(
  botToken: string,
  scan: Scan,
  expected: string,
  signal: AbortSignal,
  limited: Map<string, number>,
) {
  const { rawChannelId, rawThreadId } = scan.timeline;
  const method = rawThreadId
    ? 'conversations.replies'
    : 'conversations.history';
  const params = new URLSearchParams({
    channel: rawChannelId,
    inclusive: 'true',
    limit: '100',
    oldest: rawThreadId ? (scan.boundary ?? expected) : expected,
    latest: rawThreadId ? scan.upper : (scan.boundary ?? scan.upper),
  });
  if (rawThreadId) params.set('ts', rawThreadId);
  if (scan.cursor) params.set('cursor', scan.cursor);
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${botToken}` },
    body: params,
    signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]),
  });
  const seconds = Number(response.headers.get('retry-after'));
  if (response.status === 429 || seconds > 0)
    limited.set(method, nowMs() + (seconds > 0 ? seconds : 1) * 1000);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('request_failed');
  }
  const body: unknown = await response.json();
  if (asRecord(body)?.error === 'invalid_cursor') {
    scan.cursor = undefined;
    scan.boundary = undefined;
    scan.last = undefined;
    scan.seen.clear();
  }
  return parsePage(body);
}

async function savePage(
  page: ReturnType<typeof parsePage>,
  scan: Scan,
  expected: string,
  replay: SlackReplay,
  opts: ChannelOpts,
  checkActive: () => void,
) {
  const { rawChannelId, rawThreadId } = scan.timeline;
  let last: string | undefined;
  for (const value of page.messages) {
    const entry = asRecord(value);
    if (
      !entry ||
      typeof entry.type !== 'string' ||
      (entry.channel !== undefined && entry.channel !== rawChannelId)
    )
      throw new Error('invalid_message');
    const ts = timestamp(entry.ts);
    // replies can include the parent even outside the requested window.
    if (rawThreadId && ts === rawThreadId) continue;
    const thread =
      entry.thread_ts === undefined ? null : timestamp(entry.thread_ts);
    if (rawThreadId && thread !== rawThreadId) throw new Error('wrong_thread');
    if (compare(ts, expected) < 0 || compare(ts, scan.upper) > 0)
      throw new Error('outside_window');
    const prior = last ?? scan.last;
    if (prior) {
      const direction = compare(ts, prior) * (rawThreadId ? 1 : -1);
      if (direction < 0) throw new Error('invalid_order');
      if (direction === 0) {
        if (!last && ts === scan.boundary) continue;
        throw new Error('repeated_message');
      }
    }
    last = ts;
    if (
      compare(ts, expected) === 0 ||
      (!rawThreadId && thread && thread !== ts)
    )
      continue;
    if (
      entry.type !== 'message' ||
      entry.bot_id ||
      entry.subtype === 'bot_message'
    )
      continue;
    // Slack returns the current text on a create, even when it has been edited.
    const message = { ...entry };
    delete message.edited;
    if (rawThreadId && message.subtype === 'thread_broadcast')
      delete message.subtype;
    const classified = classifySlackEvent(
      { body: { event: { ...message, channel: rawChannelId } } },
      {
        providerId: 'slack',
        appId: opts.appId!,
        connectionId: opts.inboundConnectionId!,
      },
    );
    if (classified.outcome === 'unsupported') continue;
    if (
      classified.outcome !== 'supported' ||
      typeof message.user !== 'string' ||
      !message.user.trim() ||
      (typeof message.text !== 'string' && !Array.isArray(message.files)) ||
      (message.text !== undefined && typeof message.text !== 'string') ||
      (message.files !== undefined && !Array.isArray(message.files))
    )
      throw new Error('invalid_create');
    if (classified.event.control) continue;
    // A command found in history must never act on a later session.
    const text = typeof message.text === 'string' ? message.text.trim() : '';
    if (
      /[!/]/.test(text) &&
      (opts.inboundProviderAccountIds ?? [opts.providerAccountId]).some(
        (account) =>
          findConversationRoutesForChat(
            opts.conversationRoutes(),
            'sl:' + rawChannelId,
            thread,
            account,
          ).some(([, route]) =>
            isSessionCommandText(
              text.replace(/^<@[^>]+>[,:]?\s*/, () => route.trigger + ' '),
              buildTriggerPattern(route.trigger),
            ),
          ),
      )
    )
      continue;
    checkActive();
    const saved = await replay.save(scan.timeline, message);
    if (saved.outcome !== 'saved' && saved.outcome !== 'duplicate')
      throw new Error('save_failed');
  }
  if (scan.last && !last && page.messages.length)
    throw new Error('no_progress');
  if (!page.next && !page.more) return true;
  if (
    !last ||
    (page.next && scan.seen.has(page.next)) ||
    (!page.next &&
      (compare(last, scan.upper) === 0 || compare(last, expected) === 0))
  )
    throw new Error('invalid_continuation');
  scan.last = last;
  if (page.next) scan.seen.add(page.next);
  else scan.boundary = last;
  scan.cursor = page.next || undefined;
  return false;
}

export function createSlackReplay(
  opts: ChannelOpts,
  botToken: string,
  replay: SlackReplay,
) {
  let active: AbortController | undefined;
  let work = Promise.resolve();
  const limited = new Map<string, number>();

  async function run(signal: AbortSignal) {
    const pending = new Map<string, Scan>();
    let projection: Map<string, SlackTimeline> | undefined;
    let observed: string | undefined;
    let failures = 0;
    while (!signal.aborted) {
      const routes = timelines(opts);
      if (
        !projection ||
        projection.size !== routes.size ||
        [...routes.keys()].some((key) => !projection?.has(key))
      ) {
        // A storage retry must not move the first observation past missed input.
        const upper = (observed ??= (nowMs() / 1000).toFixed(6));
        try {
          await replay.reconcile([...routes.values()], upper);
          signal.throwIfAborted();
          for (const key of pending.keys())
            if (!routes.has(key)) pending.delete(key);
          for (const [key, timeline] of routes) {
            if (!projection?.has(key))
              pending.set(key, {
                timeline,
                upper,
                seen: new Set(),
                retryAt: 0,
                failures: 0,
              });
          }
          projection = routes;
          observed = undefined;
          failures = 0;
        } catch {
          signal.throwIfAborted();
          logger.warn(
            { operation: 'reconcile' },
            'Slack history recovery will retry.',
          );
          await delay(
            Math.min(maxBackoffMs, 1000 * 2 ** failures++),
            undefined,
            { signal },
          );
          continue;
        }
      }
      let wait = routeCheckMs;
      for (const [key, scan] of pending) {
        const method = scan.timeline.rawThreadId
          ? 'conversations.replies'
          : 'conversations.history';
        const remaining =
          Math.max(scan.retryAt, limited.get(method) ?? 0) - nowMs();
        if (remaining > 0) {
          wait = Math.min(wait, remaining);
          continue;
        }
        const checkActive = () => {
          signal.throwIfAborted();
          if (!timelines(opts).has(key)) throw new Error('route_removed');
        };
        try {
          checkActive();
          const expected = scan.expected ?? (await replay.read(scan.timeline));
          checkActive();
          if (!expected) throw new Error('missing_checkpoint');
          if (compare(expected, scan.upper) >= 0) {
            pending.delete(key);
            continue;
          }
          scan.expected = expected;
          const page = await readPage(
            botToken,
            scan,
            expected,
            signal,
            limited,
          );
          checkActive();
          if (await savePage(page, scan, expected, replay, opts, checkActive)) {
            checkActive();
            if (!(await replay.advance(scan.timeline, expected, scan.upper))) {
              scan.expected = undefined;
              throw new Error('advance_failed');
            }
            pending.delete(key);
          }
          scan.failures = 0;
        } catch {
          signal.throwIfAborted();
          scan.retryAt =
            nowMs() + Math.min(maxBackoffMs, 1000 * 2 ** scan.failures++);
          logger.warn(
            { operation: method },
            'Slack history recovery will retry. Check the app’s history access if this continues.',
          );
        }
        wait = 0;
      }
      if (wait) await delay(wait, undefined, { signal, ref: false });
    }
  }

  return {
    start() {
      if (active) return;
      active = new AbortController();
      const { signal } = active;
      work = work
        .then(() => run(signal))
        .catch(() => {
          if (!signal.aborted)
            logger.warn(
              { operation: 'replay' },
              'Slack history recovery stopped.',
            );
        });
    },
    stop() {
      active?.abort();
      active = undefined;
      return work;
    },
  };
}
