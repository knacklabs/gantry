import { and, eq, sql } from 'drizzle-orm';
import { slackReplayProviderId } from '../../../../channels/channel-provider.js';
import type {
  InboundConnectionScope,
  InboundSaveableEvent,
  SlackTimeline,
} from '../../../../domain/ports/inbound-events.js';
import { slackReplayCursorsPostgres as cursors } from '../schema/inbound-events.js';
import type {
  CanonicalDb,
  CanonicalTx,
} from './canonical-graph-repository.postgres.js';

export function lockConnection(tx: CanonicalTx, scope: InboundConnectionScope) {
  return tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['inbound-save', scope.appId, scope.providerId, scope.connectionId])}, 0))`,
  );
}

const slackTs = /^[0-9]{1,20}([.][0-9]{1,20})?$/;
function cursorKey(scope: InboundConnectionScope, timeline: SlackTimeline) {
  if (scope.providerId !== slackReplayProviderId || timeline.rawThreadId === '')
    throw new Error('Invalid replay scope');
  return and(
    eq(cursors.appId, scope.appId),
    eq(cursors.connectionId, scope.connectionId),
    eq(cursors.rawChannelId, timeline.rawChannelId),
    eq(cursors.rawThreadId, timeline.rawThreadId ?? ''),
  );
}

export async function reconcileSlackReplay(
  db: CanonicalDb,
  scope: InboundConnectionScope,
  timelines: readonly SlackTimeline[],
  seed: string,
) {
  if (scope.providerId !== slackReplayProviderId || !slackTs.test(seed))
    throw new Error('Invalid replay scope');
  const active = timelines.map(({ rawChannelId, rawThreadId }) => {
    if (rawThreadId === '') throw new Error('Invalid replay thread');
    return { channel: rawChannelId, thread: rawThreadId ?? '' };
  });
  await db.transaction(async (tx) => {
    await lockConnection(tx, scope);
    await tx.execute(sql`
        WITH active AS (
          SELECT * FROM jsonb_to_recordset(${JSON.stringify(active)}::jsonb) AS t(channel text, thread text)
        ), removed AS (
          DELETE FROM ${cursors} c
          WHERE c.app_id = ${scope.appId} AND c.connection_id = ${scope.connectionId}
            AND NOT EXISTS (SELECT FROM active WHERE channel=c.raw_channel_id AND thread=c.raw_thread_id)
        )
        INSERT INTO ${cursors} (app_id, connection_id, raw_channel_id, raw_thread_id, verified_ts)
        SELECT ${scope.appId}, ${scope.connectionId}, channel, thread, ${seed} FROM active
        ON CONFLICT DO NOTHING
      `);
  });
}

export async function readSlackReplay(
  db: CanonicalDb,
  scope: InboundConnectionScope,
  timeline: SlackTimeline,
) {
  const [row] = await db
    .select()
    .from(cursors)
    .where(cursorKey(scope, timeline));
  return row?.verifiedTs ?? null;
}

export async function advanceSlackReplay(
  db: CanonicalDb,
  scope: InboundConnectionScope,
  timeline: SlackTimeline,
  expected: string,
  next: string,
) {
  if (!slackTs.test(expected) || !slackTs.test(next)) return false;
  const updated = await db
    .update(cursors)
    .set({ verifiedTs: next })
    .where(
      and(
        cursorKey(scope, timeline),
        eq(cursors.verifiedTs, expected),
        sql`${cursors.verifiedTs}::numeric < ${next}::numeric`,
      ),
    );
  return updated.rowCount === 1;
}

export async function checkHistorySave(
  tx: CanonicalTx,
  event: InboundSaveableEvent,
  history: SlackTimeline,
) {
  const {
    rawMessageId: ts,
    rawThreadId: thread,
    rawChannelId: channel,
  } = event;
  if (
    event.providerId !== slackReplayProviderId ||
    event.kind !== 'message' ||
    !ts ||
    !slackTs.test(ts) ||
    channel !== history.rawChannelId ||
    (thread === ts ? null : thread) !== history.rawThreadId
  )
    return 'invalid' as const;
  const [cursor] = await tx
    .select({
      covered: sql<boolean>`${cursors.verifiedTs}::numeric >= ${ts}::numeric`,
    })
    .from(cursors)
    .where(cursorKey(event, history))
    .for('share');
  if (!cursor) return 'inactive' as const;
  if (cursor.covered) return 'covered' as const;
}

// A root can carry its own timestamp as thread_ts. Only replies
// depend on a separate thread cursor. Filter before LIMIT as well.
export const expirable = sql`NOT EXISTS (
      SELECT FROM ${cursors} c
      WHERE inbox.provider_id = ${slackReplayProviderId} AND inbox.kind = 'message'
        AND c.app_id = inbox.app_id AND c.connection_id = inbox.connection_id
        AND c.raw_channel_id = inbox.raw_channel_id
        AND c.raw_thread_id = coalesce(nullif(inbox.raw_thread_id, inbox.raw_message_id), '')
        AND CASE WHEN inbox.raw_message_id ~ ${slackTs.source}
          THEN inbox.raw_message_id::numeric > c.verified_ts::numeric ELSE false END
    )`;
