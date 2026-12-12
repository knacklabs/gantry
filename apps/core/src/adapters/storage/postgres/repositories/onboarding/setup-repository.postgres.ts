import { and, eq, inArray, sql } from 'drizzle-orm';

import type { OnboardingSetupRepository } from '../../../../../domain/onboarding/ports.js';
import type { OnboardingSetup } from '../../../../../domain/onboarding/types.js';
import { agentsPostgres } from '../../schema/agents.js';
import {
  onboardingSetupsPostgres as setups,
  onboardingVerificationsPostgres as verifications,
} from '../../schema/onboarding.js';
import type { CanonicalExecutor } from '../canonical-graph-repository.postgres.js';

export class PostgresOnboardingSetupRepository implements OnboardingSetupRepository {
  constructor(private readonly db: CanonicalExecutor) {}

  async getByAppId(appId: string): Promise<OnboardingSetup | null> {
    const [row] = await this.db
      .select()
      .from(setups)
      .where(eq(setups.appId, appId));
    return row ? mapSetup(row) : null;
  }

  async create(
    input: Parameters<OnboardingSetupRepository['create']>[0],
  ): Promise<OnboardingSetup> {
    const [agent] = await this.db
      .select({ id: agentsPostgres.id })
      .from(agentsPostgres)
      .where(
        and(
          eq(agentsPostgres.id, input.agentId),
          eq(agentsPostgres.appId, input.appId),
        ),
      );
    if (!agent) throw new Error('Onboarding agent does not belong to this app');
    const [row] = await this.db
      .insert(setups)
      .values({
        id: input.id,
        appId: input.appId,
        agentId: input.agentId,
        modelChoiceFingerprint: input.modelChoiceFingerprint,
        modelValidationFingerprint: input.modelValidationFingerprint,
        modelValidationVersion: input.modelValidationFingerprint
          ? 1
          : undefined,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .returning();
    return mapSetup(row);
  }

  async updateChoices(
    input: Parameters<OnboardingSetupRepository['updateChoices']>[0],
  ): Promise<OnboardingSetup | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(setups)
        .set({
          ...input.choices,
          version: sql`${setups.version} + 1`,
          completedAt: null,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(setups.id, input.setupId),
            eq(setups.appId, input.appId),
            eq(setups.version, input.expectedVersion),
          ),
        )
        .returning();
      if (!row) return null;
      // Retire the old proof under the same setup lock so it cannot block a new challenge.
      await tx
        .update(verifications)
        .set({ status: 'invalidated', updatedAt: input.now })
        .where(
          and(
            eq(verifications.setupId, input.setupId),
            inArray(verifications.status, [
              'pending',
              'inbound_received',
              'satisfied',
            ]),
          ),
        );
      return mapSetup(row);
    });
  }

  async complete(
    input: Parameters<OnboardingSetupRepository['complete']>[0],
  ): Promise<OnboardingSetup | null> {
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
      if (!setup) return null;
      const [proof] = await tx
        .update(verifications)
        .set({
          status: 'completed',
          completedAt: sql`coalesce(${verifications.completedAt}, ${input.now}::timestamptz)`,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(verifications.id, input.verificationId),
            eq(verifications.setupId, input.setupId),
            eq(verifications.setupVersion, input.expectedVersion),
            inArray(verifications.status, ['satisfied', 'completed']),
            eq(verifications.projectionStatus, 'applied'),
          ),
        )
        .returning();
      if (!proof) return null;
      const [row] = await tx
        .update(setups)
        .set({
          completedAt: setup.completedAt ?? input.now,
          updatedAt: input.now,
        })
        .where(eq(setups.id, input.setupId))
        .returning();
      return mapSetup(row);
    });
  }
}

function mapSetup(row: typeof setups.$inferSelect): OnboardingSetup {
  return {
    ...row,
    completedAt: row.completedAt
      ? new Date(row.completedAt).toISOString()
      : null,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
