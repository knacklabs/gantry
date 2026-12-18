import { and, eq, isNull, notInArray, sql } from 'drizzle-orm';

import type {
  LiveTurnCommand,
  LiveTurnCoordinationRepository,
  LiveTurnCommandAppendInput,
  LiveTurnCommandAppendResult,
  LiveTurnCommandNotifier,
  LiveTurnCommandStatus,
  LiveTurnCommandType,
} from '../../../../domain/ports/live-turns.js';
import { LIVE_TURN_TERMINAL_STATES } from '../../../../domain/ports/live-turns.js';
import { nowIso as currentIso } from '../../../../shared/time/datetime.js';
import * as pgSchema from '../schema/schema.js';
import type {
  CanonicalDb,
  CanonicalExecutor,
} from './canonical-graph-repository.postgres.js';
import { isUniqueViolation } from './worker-coordination-lease.postgres.js';
import { releaseInput } from './live-input.postgres.js';
import { activeRunLeaseFence } from './run-lease-fence.postgres.js';
import { consumeInputItem } from './live-admission-work-item-repository.postgres.js';

export type LiveTurnCommandRow =
  typeof pgSchema.liveTurnCommandsPostgres.$inferSelect;

export function toLiveTurnCommand(row: LiveTurnCommandRow): LiveTurnCommand {
  return {
    id: row.id,
    liveTurnId: row.liveTurnId,
    scopeKey: row.scopeKey,
    commandType: row.commandType as LiveTurnCommandType,
    seq: row.seq,
    idempotencyKey: row.idempotencyKey,
    payload: (row.payloadJson ?? {}) as Record<string, unknown>,
    status: row.status as LiveTurnCommandStatus,
    fencingVersion: row.fencingVersion,
    createdByWorkerId: row.createdByWorkerId,
    appliedByWorkerId: row.appliedByWorkerId,
    rejectedReason: row.rejectedReason,
    createdAt: row.createdAt,
    appliedAt: row.appliedAt,
  };
}

export async function findLiveTurnCommandByIdempotencyKey(
  db: CanonicalDb,
  input: {
    liveTurnId: string;
    idempotencyKey: string;
  },
): Promise<LiveTurnCommand | null> {
  const commands = pgSchema.liveTurnCommandsPostgres;
  const rows = await db
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.liveTurnId, input.liveTurnId),
        eq(commands.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? toLiveTurnCommand(row) : null;
}

const TERMINAL_STATES = [...LIVE_TURN_TERMINAL_STATES];

class AdmissionInputUnavailable extends Error {}

export async function appendLiveTurnCommand(
  db: CanonicalDb,
  commandNotifier: LiveTurnCommandNotifier | undefined,
  input: LiveTurnCommandAppendInput,
): Promise<LiveTurnCommandAppendResult> {
  const now = input.now ?? currentIso();
  const existing = await findLiveTurnCommandByIdempotencyKey(db, input);
  if (existing) {
    return notifyLiveTurnCommand(commandNotifier, {
      outcome: 'replayed',
      command: existing,
    });
  }
  try {
    const result = await db.transaction((tx) =>
      appendLiveTurnCommandInTransaction(tx, input, now),
    );
    return notifyLiveTurnCommand(commandNotifier, result);
  } catch (err) {
    if (err instanceof AdmissionInputUnavailable) {
      const winner = await findLiveTurnCommandByIdempotencyKey(db, input);
      return notifyLiveTurnCommand(
        commandNotifier,
        winner
          ? { outcome: 'replayed', command: winner }
          : { outcome: 'rejected', command: null },
      );
    }
    if (!isUniqueViolation(err)) throw err;
    const winner = await findLiveTurnCommandByIdempotencyKey(db, input);
    if (!winner) throw err;
    return notifyLiveTurnCommand(commandNotifier, {
      outcome: 'replayed',
      command: winner,
    });
  }
}

export async function appendLiveTurnCommandInTransaction(
  db: CanonicalExecutor,
  input: LiveTurnCommandAppendInput,
  now = input.now ?? currentIso(),
): Promise<LiveTurnCommandAppendResult> {
  const turns = pgSchema.liveTurnsPostgres;
  // Row-locking sequence allocation keeps concurrent append order stable.
  const turn = (
    await db
      .update(turns)
      .set({
        nextCommandSeq: sql`${turns.nextCommandSeq} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(turns.id, input.liveTurnId),
          notInArray(turns.state, TERMINAL_STATES),
        ),
      )
      .returning({
        nextCommandSeq: turns.nextCommandSeq,
        scopeKey: turns.scopeKey,
        fencingVersion: turns.fencingVersion,
        runId: turns.runId,
      })
  )[0];
  if (!turn) return { outcome: 'rejected', command: null };
  // Both raw and session stops take this turn lock. Retire only earlier
  // follow-ups still awaiting the model, before close or recovery can release them.
  if (input.commandType === 'stop' && turn.runId) {
    const items = pgSchema.liveAdmissionWorkItemsPostgres;
    const prefix = `turn:${turn.runId}/command:`;
    await db
      .update(items)
      .set({ consumedBy: 'stopped', updatedAt: now })
      .where(
        and(
          sql`starts_with(${items.consumedBy}, ${prefix})`,
          isNull(items.committedAt),
        ),
      );
  }
  if (input.admissionItemId) {
    if (
      !turn.runId ||
      !(await consumeInputItem(db, {
        id: input.admissionItemId,
        consumedBy: `turn:${turn.runId}/command:${input.id}`,
      }))
    ) {
      // Roll back the sequence allocation with the failed claim. A replay that
      // won the race is returned after the transaction has rolled back.
      throw new AdmissionInputUnavailable();
    }
  }
  const row: LiveTurnCommandRow = {
    id: input.id,
    liveTurnId: input.liveTurnId,
    scopeKey: turn.scopeKey,
    commandType: input.commandType,
    seq: turn.nextCommandSeq - 1,
    idempotencyKey: input.idempotencyKey,
    payloadJson: {
      ...(input.payload ?? {}),
      ...(input.admissionItemId
        ? { admissionItemId: input.admissionItemId }
        : {}),
    },
    status: 'pending',
    fencingVersion: turn.fencingVersion,
    createdByWorkerId: input.createdByWorkerId ?? null,
    appliedByWorkerId: null,
    rejectedReason: null,
    createdAt: now,
    appliedAt: null,
  };
  await db.insert(pgSchema.liveTurnCommandsPostgres).values(row);
  return { outcome: 'appended', command: toLiveTurnCommand(row) };
}

async function notifyLiveTurnCommand(
  commandNotifier: LiveTurnCommandNotifier | undefined,
  result: LiveTurnCommandAppendResult,
): Promise<LiveTurnCommandAppendResult> {
  if (result.command) {
    await commandNotifier?.notifyLiveTurnCommand({
      liveTurnId: result.command.liveTurnId,
      commandId: result.command.id,
    });
  }
  return result;
}

export function settleLiveTurnCommand(
  db: CanonicalDb,
  input:
    | Parameters<
        LiveTurnCoordinationRepository['markLiveTurnCommandRejected']
      >[0]
    | Parameters<
        LiveTurnCoordinationRepository['markLiveTurnCommandApplied']
      >[0],
) {
  const now = input.now ?? currentIso();
  const commands = pgSchema.liveTurnCommandsPostgres;
  const turns = pgSchema.liveTurnsPostgres;
  const runId = sql<string>`(SELECT ${turns.runId} FROM ${turns} WHERE ${turns.id} = ${commands.liveTurnId})`;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(commands)
      .set({
        ...('reason' in input
          ? { status: 'rejected', rejectedReason: input.reason }
          : {
              status: 'applied',
              appliedByWorkerId: input.appliedByWorkerId,
            }),
        appliedAt: now,
      })
      .where(
        and(
          eq(commands.id, input.id),
          eq(commands.status, 'pending'),
          input.fence
            ? activeRunLeaseFence({ runId, fence: input.fence, now })
            : undefined,
        ),
      )
      .returning({ runId, type: commands.commandType });
    if (!row) return false;
    if ('reason' in input && row.type === 'continuation' && row.runId) {
      await releaseInput(tx, {
        consumedBy: `turn:${row.runId}/command:${input.id}`,
      });
    }
    return true;
  });
}
