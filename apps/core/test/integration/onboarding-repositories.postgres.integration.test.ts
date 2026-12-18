import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { PostgresOnboardingOperationRepository } from '@core/adapters/storage/postgres/repositories/onboarding/operation-repository.postgres.js';
import { PostgresOnboardingVerificationRepository } from '@core/adapters/storage/postgres/repositories/onboarding/verification-repository.postgres.js';
import type { OnboardingSetupChoices } from '@core/domain/onboarding/ports.js';
import type { OnboardingVerification } from '@core/domain/onboarding/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const now = '2026-12-01T00:00:00.000Z';
const later = '2026-12-01T00:01:00.000Z';
const fence = { appId: 'app', setupId: 'setup', expectedVersion: 1 };
const choices: OnboardingSetupChoices = {
  modelChoiceFingerprint: 'model',
  modelValidationFingerprint: 'model',
  modelValidationVersion: 1,
  workspaceChoiceFingerprint: 'workspace',
  workspaceVersion: 1,
  providerAccountId: 'account',
  assignmentChoiceFingerprint: 'assignment',
  assignmentVersion: 1,
  conversationId: 'conversation',
  installationId: null,
  installationCreatedByOnboarding: false,
  approverPersonId: 'admin',
};
const verification = (id = 'verification'): OnboardingVerification => ({
  id,
  setupId: 'setup',
  setupVersion: 1,
  challengeHash: `hash-${id}`,
  agentId: 'agent',
  providerAccountId: 'account',
  conversationId: 'conversation',
  threadId: null,
  inboundMessageId: null,
  outboundMessageId: null,
  runId: null,
  status: 'pending',
  projectionStatus: 'pending',
  expiresAt: '2026-12-01T00:05:00.000Z',
  satisfiedAt: null,
  projectedAt: null,
  completedAt: null,
  createdAt: now,
  updatedAt: now,
});
const changes = (row: OnboardingVerification) => ({
  status: row.status,
  projectionStatus: row.projectionStatus,
  inboundMessageId: row.inboundMessageId,
  outboundMessageId: row.outboundMessageId,
  runId: row.runId,
  satisfiedAt: row.satisfiedAt,
  projectedAt: row.projectedAt,
  completedAt: row.completedAt,
});

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding repositories',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let setups: PostgresOnboardingSetupRepository;
    let operations: PostgresOnboardingOperationRepository;
    let verifications: PostgresOnboardingVerificationRepository;
    const query = (text: string, values: unknown[] = []) =>
      runtime.service.pool.query(text, values);
    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'onboarding_repos',
      });
      setups = new PostgresOnboardingSetupRepository(runtime.service.db);
      operations = new PostgresOnboardingOperationRepository(
        runtime.service.db,
      );
      verifications = new PostgresOnboardingVerificationRepository(
        runtime.service.db,
      );
      await query(
        `INSERT INTO providers (id, display_name) VALUES ('onboarding-test', 'Test')`,
      );
    });
    beforeEach(async () => {
      await query(`DELETE FROM apps WHERE id IN ('app', 'other')`);
      await query(
        `INSERT INTO apps (id, slug, name) VALUES ('app', 'app', 'App'), ('other', 'other', 'Other')`,
      );
      await query(
        `INSERT INTO agents (id, app_id, name) VALUES ('agent', 'app', 'Employee'), ('other-agent', 'other', 'Other')`,
      );
      await query(`INSERT INTO users (id, app_id) VALUES ('admin', 'app')`);
      await query(
        `INSERT INTO provider_accounts (id, app_id, agent_id, provider_id, label) VALUES ('account', 'app', 'agent', 'onboarding-test', 'Workspace')`,
      );
      await query(
        `INSERT INTO conversations (id, app_id, provider_account_id, kind) VALUES ('conversation', 'app', 'account', 'channel')`,
      );
      await setups.create({ id: 'setup', appId: 'app', agentId: 'agent', now });
    });
    afterAll(async () => {
      await runtime?.cleanup();
    });

    it('round-trips one setup per app and compare-and-swaps choices once', async () => {
      expect(await setups.getByAppId('missing')).toBeNull();
      expect(await setups.getByAppId('app')).toMatchObject({
        id: 'setup',
        version: 1,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      await expect(
        setups.create({ id: 'duplicate', appId: 'app', agentId: 'agent', now }),
      ).rejects.toThrow();
      expect(
        await setups.updateChoices({
          ...fence,
          appId: 'other',
          choices,
          now: later,
        }),
      ).toBeNull();
      await expect(
        setups.create({
          id: 'wrong-app',
          appId: 'other',
          agentId: 'agent',
          now,
        }),
      ).rejects.toThrow();
      await query(`INSERT INTO conversation_installs
        (id, app_id, agent_id, provider_account_id, conversation_id, display_name, memory_subject_json)
        VALUES ('installation', 'app', 'agent', 'account', 'conversation', 'Onboarding', '{}')`);
      const assignedChoices = {
        ...choices,
        installationId: 'installation',
        installationCreatedByOnboarding: true,
      };
      const results = await Promise.all([
        setups.updateChoices({
          ...fence,
          choices: assignedChoices,
          now: later,
        }),
        setups.updateChoices({
          ...fence,
          choices: assignedChoices,
          now: later,
        }),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await setups.getByAppId('app')).toMatchObject({
        ...assignedChoices,
        version: 2,
        createdAt: now,
        updatedAt: later,
      });
    });

    it('stores and replays one secret-free receipt and conflicts on a reused key with a changed payload', async () => {
      const input = {
        ...fence,
        idempotencyKey: 'save',
        requestHash: 'hash',
        resultJson: { setupId: 'setup', setupVersion: 1 },
        createdAt: now,
      };
      const results = await Promise.all([
        operations.record(input),
        operations.record(input),
      ]);
      expect(results.map((r) => r.outcome).sort()).toEqual([
        'replayed',
        'stored',
      ]);
      expect(
        await operations.record({
          ...input,
          requestHash: 'changed',
          resultJson: {},
        }),
      ).toEqual({ outcome: 'conflict' });
      expect(await operations.get(input)).toEqual({
        setupId: 'setup',
        idempotencyKey: 'save',
        requestHash: 'hash',
        resultJson: input.resultJson,
        createdAt: now,
      });
      expect(await operations.get({ ...input, appId: 'other' })).toBeNull();
      await expect(
        operations.record({ ...input, appId: 'other' }),
      ).rejects.toThrow();
      const withSecret = { setupId: 'setup', token: 'must-not-be-stored' };
      await operations.record({
        ...input,
        idempotencyKey: 'second',
        resultJson: withSecret,
      });
      expect(
        (await operations.get({ ...input, idempotencyKey: 'second' }))
          ?.resultJson,
      ).toEqual({ setupId: 'setup' });
      const competing = await Promise.all([
        operations.record({
          ...input,
          idempotencyKey: 'race',
          requestHash: 'one',
        }),
        operations.record({
          ...input,
          idempotencyKey: 'race',
          requestHash: 'two',
        }),
      ]);
      expect(competing.map((r) => r.outcome).sort()).toEqual([
        'conflict',
        'stored',
      ]);
    });

    it('round-trips verification references and reads latest with a stable tie break', async () => {
      expect(await verifications.latest(fence)).toBeNull();
      await query(
        `INSERT INTO conversation_threads (id, app_id, conversation_id) VALUES ('thread', 'app', 'conversation')`,
      );
      await query(`INSERT INTO messages (id, app_id, provider, provider_account_id, conversation_id, direction, trust, created_at)
        VALUES ('inbound', 'app', 'onboarding-test', 'account', 'conversation', 'inbound', 'trusted', now()),
        ('outbound', 'app', 'onboarding-test', 'account', 'conversation', 'outbound', 'trusted', now())`);
      await query(
        `INSERT INTO llm_profiles (id, app_id, purpose, model_alias) VALUES ('profile', 'app', 'chat', 'model')`,
      );
      await query(`INSERT INTO agent_config_versions (id, app_id, agent_id, version, prompt_profile_ref, llm_profile_id)
        VALUES ('config', 'app', 'agent', 1, 'prompt', 'profile')`);
      await query(`INSERT INTO agent_runs (id, app_id, agent_id, config_version_id, llm_profile_id, execution_provider_id, cause, status, created_at)
        VALUES ('run', 'app', 'agent', 'config', 'profile', 'test:model', 'message', 'completed', now())`);
      const first = {
        ...verification('a'),
        threadId: 'thread',
        inboundMessageId: 'inbound',
        outboundMessageId: 'outbound',
        runId: 'run',
      };
      expect(
        await verifications.create({ ...fence, verification: first }),
      ).toEqual(first);
      expect(
        await verifications.get({ ...fence, verificationId: 'a' }),
      ).toEqual(first);
      expect(
        await verifications.get({
          ...fence,
          appId: 'other',
          verificationId: 'a',
        }),
      ).toBeNull();
      expect(
        await verifications.latest({ ...fence, appId: 'other' }),
      ).toBeNull();
      expect(
        await verifications.invalidateUnsatisfied({
          ...fence,
          appId: 'other',
          now: later,
        }),
      ).toBe(false);
      expect(
        await verifications.invalidateUnsatisfied({ ...fence, now: later }),
      ).toBe(true);
      const second = verification('b');
      expect(
        await verifications.create({ ...fence, verification: second }),
      ).toEqual(second);
      expect(await verifications.latest(fence)).toEqual(second);
      expect(
        await verifications.create({
          ...fence,
          verification: { ...verification('c'), setupId: 'different' },
        }),
      ).toBeNull();
      expect(
        await verifications.create({
          ...fence,
          verification: { ...verification('c'), setupVersion: 2 },
        }),
      ).toBeNull();
    });

    it('preserves satisfaction through projection retries and completes only with an applied projection', async () => {
      const row = verification();
      await verifications.create({ ...fence, verification: row });
      const advance = (
        expectedStatus: OnboardingVerification['status'],
        patch: Partial<ReturnType<typeof changes>>,
      ) =>
        verifications.advance({
          ...fence,
          verificationId: row.id,
          expectedStatus,
          changes: { ...changes(row), ...patch },
          now: later,
        });
      expect(
        await setups.complete({ ...fence, verificationId: row.id, now: later }),
      ).toBeNull();
      expect(
        await advance('pending', { status: 'satisfied', satisfiedAt: later }),
      ).toBeNull();
      expect(
        await advance('pending', { status: 'inbound_received' }),
      ).toMatchObject({ status: 'inbound_received' });
      expect(await advance('pending', { status: 'expired' })).toBeNull();
      expect(
        await advance('inbound_received', {
          status: 'satisfied',
          satisfiedAt: later,
        }),
      ).toMatchObject({ status: 'satisfied', satisfiedAt: later });
      expect(
        await verifications.invalidateUnsatisfied({ ...fence, now: later }),
      ).toBe(true);
      expect(await advance('satisfied', { status: 'pending' })).toBeNull();
      expect(
        await advance('satisfied', {
          status: 'satisfied',
          projectionStatus: 'failed',
        }),
      ).toMatchObject({
        status: 'satisfied',
        projectionStatus: 'failed',
        satisfiedAt: later,
      });
      expect(
        await setups.complete({ ...fence, verificationId: row.id, now: later }),
      ).toBeNull();
      expect(
        await advance('satisfied', {
          status: 'satisfied',
          projectionStatus: 'applied',
          projectedAt: later,
        }),
      ).toMatchObject({
        projectionStatus: 'applied',
        satisfiedAt: later,
        projectedAt: later,
      });
      expect(
        await advance('satisfied', {
          status: 'satisfied',
          projectionStatus: 'failed',
        }),
      ).toBeNull();
      expect(
        await setups.complete({
          ...fence,
          appId: 'other',
          verificationId: row.id,
          now: later,
        }),
      ).toBeNull();
      expect(
        await setups.complete({ ...fence, verificationId: row.id, now: later }),
      ).toMatchObject({ completedAt: later, version: 1 });
      expect(
        await verifications.get({ ...fence, verificationId: row.id }),
      ).toMatchObject({ status: 'completed', completedAt: later });
      await setups.updateChoices({ ...fence, choices, now: later });
      expect(await setups.getByAppId('app')).toMatchObject({
        completedAt: null,
        version: 2,
      });
    });

    it('fences stale verification writes after a choice change', async () => {
      await verifications.create({ ...fence, verification: verification() });
      await setups.updateChoices({ ...fence, choices, now: later });
      expect(
        await verifications.create({
          ...fence,
          verification: verification('old'),
        }),
      ).toBeNull();
      // An active older record isolates version fencing from challenge retirement.
      await query(
        `UPDATE onboarding_verifications SET status = 'pending' WHERE id = 'verification'`,
      );
      expect(
        await verifications.advance({
          ...fence,
          verificationId: 'verification',
          expectedStatus: 'pending',
          changes: { ...changes(verification()), status: 'inbound_received' },
          now: later,
        }),
      ).toBeNull();
      expect(
        await verifications.advance({
          ...fence,
          expectedVersion: 2,
          verificationId: 'verification',
          expectedStatus: 'pending',
          changes: { ...changes(verification()), status: 'inbound_received' },
          now: later,
        }),
      ).toBeNull();
      expect(
        await verifications.invalidateUnsatisfied({ ...fence, now: later }),
      ).toBe(false);
      await query(
        `UPDATE onboarding_verifications SET status = 'invalidated' WHERE id = 'verification'`,
      );
      const next = { ...verification('new'), setupVersion: 2 };
      expect(
        await verifications.create({
          ...fence,
          expectedVersion: 2,
          verification: next,
        }),
      ).toEqual(next);
    });

    it('a verification from an older setup version cannot complete', async () => {
      const proof = verification();
      await verifications.create({ ...fence, verification: proof });
      await verifications.advance({
        ...fence,
        verificationId: proof.id,
        expectedStatus: 'pending',
        changes: { ...changes(proof), status: 'inbound_received' },
        now: later,
      });
      await verifications.advance({
        ...fence,
        verificationId: proof.id,
        expectedStatus: 'inbound_received',
        changes: {
          ...changes(proof),
          status: 'satisfied',
          satisfiedAt: later,
          projectionStatus: 'applied',
          projectedAt: later,
        },
        now: later,
      });
      await setups.updateChoices({ ...fence, choices, now: later });
      expect(
        await verifications.get({ ...fence, verificationId: proof.id }),
      ).toMatchObject({ status: 'invalidated' });
      // Even an otherwise valid historical proof must fail the version fence.
      await query(
        `UPDATE onboarding_verifications SET status = 'satisfied' WHERE id = 'verification'`,
      );
      expect(
        await setups.complete({
          ...fence,
          verificationId: proof.id,
          now: later,
        }),
      ).toBeNull();
      expect(
        await setups.complete({
          ...fence,
          expectedVersion: 2,
          verificationId: proof.id,
          now: later,
        }),
      ).toBeNull();
      expect(await setups.getByAppId('app')).toMatchObject({
        version: 2,
        completedAt: null,
      });
      expect(
        await verifications.get({ ...fence, verificationId: proof.id }),
      ).toMatchObject({
        status: 'satisfied',
        satisfiedAt: later,
        projectionStatus: 'applied',
      });
    });

    it('serializes verification creation with upstream choice updates', async () => {
      const results = await Promise.all([
        verifications.create({ ...fence, verification: verification() }),
        setups.updateChoices({ ...fence, choices, now: later }),
      ]);
      expect(results[1]).toMatchObject({ version: 2 });
      const latest = await verifications.latest(fence);
      expect(latest === null || latest.status === 'invalidated').toBe(true);
    });

    it('binds all repositories to the caller transaction and rolls back together', async () => {
      await expect(
        runtime.service.db.transaction(async (tx) => {
          await new PostgresOnboardingSetupRepository(tx).updateChoices({
            ...fence,
            choices,
            now: later,
          });
          await new PostgresOnboardingOperationRepository(tx).record({
            ...fence,
            idempotencyKey: 'transaction',
            requestHash: 'hash',
            resultJson: {},
            createdAt: now,
          });
          await new PostgresOnboardingVerificationRepository(tx).create({
            ...fence,
            expectedVersion: 2,
            verification: { ...verification(), setupVersion: 2 },
          });
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');
      expect(await setups.getByAppId('app')).toMatchObject({ version: 1 });
      expect(
        await operations.get({ ...fence, idempotencyKey: 'transaction' }),
      ).toBeNull();
      expect(await verifications.latest(fence)).toBeNull();
    });
  },
);
