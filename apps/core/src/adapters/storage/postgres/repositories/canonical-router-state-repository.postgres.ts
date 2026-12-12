import { eq, sql } from 'drizzle-orm';

import type { InboundStopScope } from '../../../../domain/ports/inbound-events.js';
import * as pgSchema from '../schema/schema.js';
import type {
  CanonicalDb,
  CanonicalExecutor,
} from './canonical-graph-repository.postgres.js';

export class PostgresCanonicalRouterStateRepository {
  constructor(private readonly db: CanonicalDb) {}

  async get(key: string): Promise<string | undefined> {
    const rows = await this.db
      .select({ value: pgSchema.routerStatePostgres.value })
      .from(pgSchema.routerStatePostgres)
      .where(eq(pgSchema.routerStatePostgres.key, key))
      .limit(1);
    return rows[0]?.value;
  }

  async set(key: string, value: string): Promise<void> {
    await this.db
      .insert(pgSchema.routerStatePostgres)
      .values({ key, value })
      .onConflictDoUpdate({
        target: pgSchema.routerStatePostgres.key,
        set: { value: sql`excluded.value` },
      });
  }
}

// Shared by stop recording and admission; receipt expiry never expires a cutoff.
export function makeInboundStopCutoffKey(scope: InboundStopScope): string {
  return JSON.stringify([
    'inbound-stop-cutoff',
    scope.appId,
    scope.providerId,
    scope.connectionId,
    scope.rawChannelId,
    scope.rawThreadId,
    scope.conversationId,
    scope.threadId,
    scope.providerAccountId,
    scope.agentId,
  ]);
}

// The caller holds the app admission lock shared with stop recording.
export async function readInboundStopCutoff(
  tx: CanonicalExecutor,
  scope: InboundStopScope,
): Promise<number | undefined> {
  const [row] = await tx
    .select({ value: pgSchema.routerStatePostgres.value })
    .from(pgSchema.routerStatePostgres)
    .where(
      eq(pgSchema.routerStatePostgres.key, makeInboundStopCutoffKey(scope)),
    );
  if (!row) return undefined;
  const cutoff = Number(row.value);
  if (!Number.isSafeInteger(cutoff) || cutoff < 0)
    throw new Error('Invalid inbound stop cutoff');
  return cutoff;
}

// The caller holds the same admission lock as handoff and waiting cancellation.
export async function advanceInboundStopCutoff(
  tx: CanonicalExecutor,
  scope: InboundStopScope,
  seq: number,
): Promise<void> {
  await tx
    .insert(pgSchema.routerStatePostgres)
    .values({ key: makeInboundStopCutoffKey(scope), value: String(seq) })
    .onConflictDoUpdate({
      target: pgSchema.routerStatePostgres.key,
      set: {
        value: sql`greatest(${pgSchema.routerStatePostgres.value}::bigint, excluded.value::bigint)::text`,
      },
    });
}
