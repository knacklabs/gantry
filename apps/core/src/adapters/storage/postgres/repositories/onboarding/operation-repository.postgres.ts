import { and, eq } from 'drizzle-orm';

import type {
  OnboardingOperationRepository,
  OnboardingOperationWriteResult,
} from '../../../../../domain/onboarding/ports.js';
import type {
  OnboardingOperation,
  OnboardingOperationResult,
} from '../../../../../domain/onboarding/types.js';
import {
  onboardingOperationsPostgres as operations,
  onboardingSetupsPostgres as setups,
} from '../../schema/onboarding.js';
import type { CanonicalExecutor } from '../canonical-graph-repository.postgres.js';

export class PostgresOnboardingOperationRepository implements OnboardingOperationRepository {
  constructor(private readonly db: CanonicalExecutor) {}

  async get(
    input: Parameters<OnboardingOperationRepository['get']>[0],
  ): Promise<OnboardingOperation | null> {
    const [row] = await this.db
      .select({ operation: operations })
      .from(operations)
      .innerJoin(setups, eq(setups.id, operations.setupId))
      .where(
        and(
          eq(setups.appId, input.appId),
          eq(operations.setupId, input.setupId),
          eq(operations.idempotencyKey, input.idempotencyKey),
        ),
      );
    return row ? mapOperation(row.operation) : null;
  }

  async record(
    input: Parameters<OnboardingOperationRepository['record']>[0],
  ): Promise<OnboardingOperationWriteResult> {
    return this.db.transaction(async (tx) => {
      const [setup] = await tx
        .select({ id: setups.id })
        .from(setups)
        .where(and(eq(setups.id, input.setupId), eq(setups.appId, input.appId)))
        .for('update');
      if (!setup)
        throw new Error('Onboarding setup does not belong to this app');
      const [stored] = await tx
        .insert(operations)
        .values({
          setupId: input.setupId,
          idempotencyKey: input.idempotencyKey,
          requestHash: input.requestHash,
          resultJson: receipt(input.resultJson),
          createdAt: input.createdAt,
        })
        .onConflictDoNothing({
          target: [operations.setupId, operations.idempotencyKey],
        })
        .returning();
      if (stored) return { outcome: 'stored', operation: mapOperation(stored) };
      const [existing] = await tx
        .select()
        .from(operations)
        .where(
          and(
            eq(operations.setupId, input.setupId),
            eq(operations.idempotencyKey, input.idempotencyKey),
          ),
        );
      return existing.requestHash === input.requestHash
        ? { outcome: 'replayed', operation: mapOperation(existing) }
        : { outcome: 'conflict' };
    });
  }
}

// Rebuild the reference-only receipt: structural typing does not strip extra runtime fields.
function receipt(result: OnboardingOperationResult): OnboardingOperationResult {
  return {
    setupId: result.setupId,
    setupVersion: result.setupVersion,
    agentId: result.agentId,
    providerAccountId: result.providerAccountId,
    conversationId: result.conversationId,
    installationId: result.installationId,
    verificationId: result.verificationId,
    expiresAt: result.expiresAt,
  };
}
function mapOperation(
  row: typeof operations.$inferSelect,
): OnboardingOperation {
  return { ...row, createdAt: new Date(row.createdAt).toISOString() };
}
