import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '@core/adapters/storage/postgres/schema/schema.js';
import { PostgresSettingsRevisionRepository } from '@core/adapters/storage/postgres/repositories/settings-revision-repository.postgres.js';
import { CURRENT_SETTINGS_READER_VERSION } from '@core/config/settings/settings-import-service.js';
import { settingsToRevisionDocument } from '@core/config/settings/settings-revision-document.js';
import { PostgresOnboardingSetupStore } from '@core/adapters/storage/postgres/repositories/onboarding/setup-store.postgres.js';
import { OnboardingSetupService } from '@core/application/onboarding/setup-service.js';
import { parseRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// The service boundary owns atomic first-save behavior; browser wiring is W5's proof.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding first save',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let service: OnboardingSetupService;
    const context = {
      appId: 'app',
      actorId: 'admin',
      idempotencyKey: 'first-save',
    };
    const choice = {
      name: 'Alex',
      jobTitle: 'Developer',
      rolePrompt: 'Build useful software.',
      modelAlias: 'sonnet',
      agentHarness: 'auto' as const,
    };
    const query = (text: string, values: unknown[] = []) =>
      runtime.service.pool.query(text, values);
    const counts = async () => {
      const result: Record<string, number> = {};
      for (const table of [
        'agents',
        'users',
        'custom_roles',
        'llm_profiles',
        'agent_config_versions',
        'settings_revisions',
        'runtime_events',
        'event_bus_outbox',
        'onboarding_setups',
      ]) {
        const { rows } = await query(
          `SELECT count(*)::integer AS count FROM ${table} WHERE app_id = 'app'`,
        );
        result[table] = rows[0].count;
      }
      result.onboarding_operations = (
        await query(
          `SELECT count(*)::integer AS count FROM onboarding_operations o JOIN onboarding_setups s ON s.id = o.setup_id WHERE s.app_id = 'app'`,
        )
      ).rows[0].count;
      return result;
    };
    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'onboarding_save',
      });
      service = new OnboardingSetupService(
        new PostgresOnboardingSetupStore(
          runtime.service.db,
          settingsToRevisionDocument(parseRuntimeSettings('')),
          CURRENT_SETTINGS_READER_VERSION,
        ),
      );
    });
    beforeEach(async () => {
      await query(`DELETE FROM apps WHERE id = 'app'`);
      await query(
        `INSERT INTO apps (id, slug, name) VALUES ('app', 'app', 'App')`,
      );
    });
    afterAll(async () => {
      await runtime?.cleanup();
    });

    it('creates one setup atomically and replays an identical retry', async () => {
      const validatedContext = {
        ...context,
        validatedModel: {
          modelChoiceFingerprint: 'checked-model-choice',
          modelValidationFingerprint: 'checked-model-validation',
        },
      };
      const validatedChoice = {
        ...choice,
        providerId: 'anthropic',
        authMode: 'api_key',
      };
      // A real database rejection at the final receipt write must undo every preceding write.
      await query(
        `ALTER TABLE onboarding_operations ADD CONSTRAINT reject_first_save CHECK (idempotency_key <> 'first-save')`,
      );
      try {
        await expect(
          service.create(validatedContext, validatedChoice),
        ).rejects.toThrow();
        expect(
          Object.values(await counts()).every((count) => count === 0),
        ).toBe(true);
      } finally {
        await query(
          `ALTER TABLE onboarding_operations DROP CONSTRAINT reject_first_save`,
        );
      }
      const results = await Promise.all([
        service.create(validatedContext, validatedChoice),
        service.create(validatedContext, validatedChoice),
      ]);
      expect(results[0]).toEqual(results[1]);
      expect(
        await service.create(
          {
            ...validatedContext,
            validatedModel: {
              ...validatedContext.validatedModel,
              modelValidationFingerprint: 'refreshed-validation',
            },
          },
          { ...validatedChoice },
        ),
      ).toEqual(results[0]);
      for (const patch of [{ providerId: 'openai' }, { authMode: 'oauth' }]) {
        await expect(
          service.create(validatedContext, { ...validatedChoice, ...patch }),
        ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      }
      const persistedCounts = await counts();
      expect(Object.values(persistedCounts).every((count) => count === 1)).toBe(
        true,
      );
      const { rows: setups } = await query(
        `SELECT * FROM onboarding_setups WHERE app_id = 'app'`,
      );
      expect(setups[0]).toMatchObject({
        id: results[0].setupId,
        agent_id: results[0].agentId,
        version: 1,
        model_choice_fingerprint: 'checked-model-choice',
        model_validation_fingerprint: 'checked-model-validation',
        model_validation_version: 1,
      });
      const { rows: people } = await query(
        `SELECT * FROM users WHERE app_id = 'app'`,
      );
      expect(people[0]).toMatchObject({
        kind: 'service',
        agent_id: results[0].agentId,
        display_name: 'Alex',
      });
      const { rows: configs } = await query(
        `SELECT * FROM agent_config_versions WHERE app_id = 'app'`,
      );
      expect(configs[0]).toMatchObject({
        role_display_name: 'Developer',
        role_prompt: choice.rolePrompt,
        model_alias_snapshot: 'sonnet',
      });
      const { rows: revisions } = await query(
        `SELECT settings_document_json FROM settings_revisions WHERE app_id = 'app'`,
      );
      expect(
        revisions[0].settings_document_json.agents[
          results[0].agentId!.slice('agent:'.length)
        ],
      ).toMatchObject({ name: 'Alex', model: 'sonnet', agent_harness: 'auto' });
      const { rows: receipts } = await query(
        `SELECT result_json FROM onboarding_operations`,
      );
      expect(receipts[0].result_json).toEqual(results[0]);
      const { rows: audits } = await query(
        `SELECT payload_json FROM runtime_events WHERE app_id = 'app'`,
      );
      expect(JSON.stringify(audits)).not.toContain(choice.rolePrompt);
      await expect(
        service.create({ ...context, idempotencyKey: 'another-click' }, choice),
      ).rejects.toMatchObject({ code: 'ONBOARDING_SETUP_EXISTS' });
      expect(await counts()).toEqual(persistedCounts);
    });

    it('creates the setup without borrowing another database connection', async () => {
      const pool = new Pool({
        ...runtime.service.pool.options,
        max: 1,
        connectionTimeoutMillis: 1000,
      });
      try {
        const singleConnection = new OnboardingSetupService(
          new PostgresOnboardingSetupStore(
            drizzle(pool, { schema }),
            settingsToRevisionDocument(parseRuntimeSettings('')),
            CURRENT_SETTINGS_READER_VERSION,
          ),
        );
        const saved = await singleConnection.create(context, choice);
        const { rows } = await query(
          `SELECT id FROM onboarding_setups WHERE app_id = 'app'`,
        );
        expect(rows).toEqual([{ id: saved.setupId }]);
      } finally {
        await pool.end();
      }
    });

    it('preserves current desired state when creating the first setup', async () => {
      const revisions = new PostgresSettingsRevisionRepository(
        runtime.service.db,
      );
      const current = settingsToRevisionDocument(
        parseRuntimeSettings('agent:\n  name: Deployment employee\n'),
      );
      await revisions.appendSettingsRevision({
        appId: 'app',
        settingsDocument: current,
        minReaderVersion: 0,
        createdBy: 'admin',
        expectedRevision: 0,
      });
      const result = await service.create(context, choice);
      const latest = await revisions.getLatestSettingsRevision('app');
      expect(latest?.revision).toBe(2);
      expect(latest?.settingsDocument.agent).toEqual(current.agent);
      expect(latest?.settingsDocument.agents).toMatchObject({
        [result.agentId!.slice('agent:'.length)]: {
          name: choice.name,
          model: choice.modelAlias,
          agent_harness: choice.agentHarness,
        },
      });
    });

    it('conflicts on a reused key with a changed payload', async () => {
      const saved = await service.create(context, choice);
      const before = await counts();
      for (const patch of [
        { name: 'Sam' },
        { jobTitle: 'Analyst' },
        { rolePrompt: 'Analyze data.' },
        { modelAlias: 'opus' },
        { agentHarness: 'deepagents' as const },
      ]) {
        await expect(
          service.create(context, { ...choice, ...patch }),
        ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      }
      expect(await service.create(context, choice)).toEqual(saved);
      expect(await counts()).toEqual(before);
      await expect(
        service.create({ ...context, idempotencyKey: '' }, choice),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
      await query(
        `INSERT INTO apps (id, slug, name) VALUES ('other', 'other', 'Other')`,
      );
      try {
        const other = await service.create(
          { ...context, appId: 'other' },
          choice,
        );
        expect(other.setupId).not.toBe(saved.setupId);
      } finally {
        await query(`DELETE FROM apps WHERE id = 'other'`);
      }
    });
  },
);
