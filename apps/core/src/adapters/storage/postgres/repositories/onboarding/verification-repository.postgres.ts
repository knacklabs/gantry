import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import type { OnboardingVerificationRepository } from '../../../../../domain/onboarding/ports.js';
import type {
  OnboardingVerification,
  OnboardingVerificationStatus,
} from '../../../../../domain/onboarding/types.js';
import {
  onboardingSetupsPostgres as setups,
  onboardingVerificationsPostgres as verifications,
} from '../../schema/onboarding.js';
import type { CanonicalExecutor } from '../canonical-graph-repository.postgres.js';

const transitions: Record<
  OnboardingVerificationStatus,
  OnboardingVerificationStatus[]
> = {
  pending: ['inbound_received', 'expired', 'invalidated'],
  inbound_received: ['satisfied', 'expired', 'invalidated'],
  satisfied: ['satisfied', 'completed', 'invalidated'],
  completed: [],
  expired: [],
  invalidated: [],
};

export class PostgresOnboardingVerificationRepository implements OnboardingVerificationRepository {
  constructor(private readonly db: CanonicalExecutor) {}

  async get(
    input: Parameters<OnboardingVerificationRepository['get']>[0],
  ): Promise<OnboardingVerification | null> {
    const [row] = await this.db
      .select({ verification: verifications })
      .from(verifications)
      .innerJoin(setups, eq(setups.id, verifications.setupId))
      .where(
        and(
          eq(setups.appId, input.appId),
          eq(verifications.setupId, input.setupId),
          eq(verifications.id, input.verificationId),
        ),
      );
    return row ? mapVerification(row.verification) : null;
  }

  async latest(
    input: Parameters<OnboardingVerificationRepository['latest']>[0],
  ): Promise<OnboardingVerification | null> {
    const [row] = await this.db
      .select({ verification: verifications })
      .from(verifications)
      .innerJoin(setups, eq(setups.id, verifications.setupId))
      .where(
        and(
          eq(setups.appId, input.appId),
          eq(verifications.setupId, input.setupId),
        ),
      )
      .orderBy(
        desc(verifications.setupVersion),
        desc(
          sql`${verifications.status} IN ('pending', 'inbound_received', 'satisfied', 'completed')`,
        ),
        desc(verifications.createdAt),
        desc(verifications.id),
      )
      .limit(1);
    return row ? mapVerification(row.verification) : null;
  }

  async create(
    input: Parameters<OnboardingVerificationRepository['create']>[0],
  ): Promise<OnboardingVerification | null> {
    if (
      input.verification.setupId !== input.setupId ||
      input.verification.setupVersion !== input.expectedVersion
    )
      return null;
    return this.db.transaction(async (tx) => {
      const [setup] = await tx
        .select()
        .from(setups)
        .where(
          and(
            eq(setups.id, input.setupId),
            eq(setups.appId, input.appId),
            eq(setups.version, input.expectedVersion),
          ),
        )
        .for('update');
      if (!setup || setup.agentId !== input.verification.agentId) return null;
      const [row] = await tx
        .insert(verifications)
        .values(input.verification)
        .returning();
      return mapVerification(row);
    });
  }

  async invalidateUnsatisfied(
    input: Parameters<
      OnboardingVerificationRepository['invalidateUnsatisfied']
    >[0],
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [setup] = await tx
        .select({ id: setups.id })
        .from(setups)
        .where(
          and(
            eq(setups.id, input.setupId),
            eq(setups.appId, input.appId),
            eq(setups.version, input.expectedVersion),
          ),
        )
        .for('update');
      if (!setup) return false;
      await tx
        .update(verifications)
        .set({ status: 'invalidated', updatedAt: input.now })
        .where(
          and(
            eq(verifications.setupId, input.setupId),
            eq(verifications.setupVersion, input.expectedVersion),
            inArray(verifications.status, ['pending', 'inbound_received']),
          ),
        );
      return true;
    });
  }

  async advance(
    input: Parameters<OnboardingVerificationRepository['advance']>[0],
  ): Promise<OnboardingVerification | null> {
    if (!transitions[input.expectedStatus].includes(input.changes.status))
      return null;
    if (
      input.changes.status === 'completed' &&
      input.changes.projectionStatus !== 'applied'
    )
      return null;
    return this.db.transaction(async (tx) => {
      const [setup] = await tx
        .select({ id: setups.id })
        .from(setups)
        .where(
          and(
            eq(setups.id, input.setupId),
            eq(setups.appId, input.appId),
            eq(setups.version, input.expectedVersion),
          ),
        )
        .for('update');
      if (!setup) return null;
      const [row] = await tx
        .update(verifications)
        .set({
          ...input.changes,
          satisfiedAt: sql`coalesce(${verifications.satisfiedAt}, ${input.changes.satisfiedAt}::timestamptz)`,
          projectedAt: sql`coalesce(${verifications.projectedAt}, ${input.changes.projectedAt}::timestamptz)`,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(verifications.id, input.verificationId),
            eq(verifications.setupId, input.setupId),
            eq(verifications.setupVersion, input.expectedVersion),
            eq(verifications.status, input.expectedStatus),
            input.changes.projectionStatus !== 'applied'
              ? sql`${verifications.projectionStatus} <> 'applied'`
              : undefined,
          ),
        )
        .returning();
      return row ? mapVerification(row) : null;
    });
  }
}

function mapVerification(
  row: typeof verifications.$inferSelect,
): OnboardingVerification {
  return {
    ...row,
    expiresAt: new Date(row.expiresAt).toISOString(),
    satisfiedAt: row.satisfiedAt
      ? new Date(row.satisfiedAt).toISOString()
      : null,
    projectedAt: row.projectedAt
      ? new Date(row.projectedAt).toISOString()
      : null,
    completedAt: row.completedAt
      ? new Date(row.completedAt).toISOString()
      : null,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
