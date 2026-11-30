import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// The real migration owns these persistence constraints; no repository fake can prove them.
describe.skipIf(!hasPostgresIntegrationDatabase)('onboarding schema', () => {
  let runtime: PostgresIntegrationRuntime;
  const query = (text: string, values: unknown[] = []) =>
    runtime.service.pool.query(text, values);

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'onboarding',
    });
    await query(
      `INSERT INTO providers (id, display_name) VALUES ('slack-test', 'Slack')`,
    );
  });
  beforeEach(async () => {
    await query(
      `DELETE FROM onboarding_setups WHERE app_id IN ('app', 'other')`,
    );
    await query(`DELETE FROM apps WHERE id IN ('app', 'other')`);
    await query(
      `INSERT INTO apps (id, slug, name) VALUES ('app', 'app', 'App'), ('other', 'other', 'Other')`,
    );
    await query(
      `INSERT INTO agents (id, app_id, name) VALUES ('agent', 'app', 'Employee'), ('other-agent', 'other', 'Other employee')`,
    );
    await query(
      `INSERT INTO users (id, app_id) VALUES ('admin', 'app'), ('another-admin', 'app')`,
    );
    await query(
      `INSERT INTO provider_accounts (id, app_id, agent_id, provider_id, label) VALUES ('account', 'app', 'agent', 'slack-test', 'Workspace')`,
    );
    await query(
      `INSERT INTO conversations (id, app_id, provider_account_id, kind) VALUES ('conversation', 'app', 'account', 'channel')`,
    );
    await setup('single');
    await setup('other-setup', 'other');
  });
  afterAll(async () => {
    await runtime?.cleanup();
  });

  const setup = (id: string, appId = 'app') =>
    query(
      `INSERT INTO onboarding_setups (id, app_id, agent_id) VALUES ($1, $2, $3)`,
      [id, appId, appId === 'app' ? 'agent' : 'other-agent'],
    );
  const challenge = (
    id: string,
    setupId: string,
    hash: string,
    createdAt: string,
  ) =>
    query(
      `INSERT INTO onboarding_verifications
      (id, setup_id, setup_version, challenge_hash, agent_id, provider_account_id, conversation_id, expires_at, created_at)
     VALUES ($1, $2, 1, $3, 'agent', 'account', 'conversation', '2030-01-01', $4)`,
      [id, setupId, hash, createdAt],
    );

  it('allows only one setup per app, including after completion', async () => {
    await expect(setup('duplicate')).rejects.toMatchObject({ code: '23505' });
    await query(
      `UPDATE onboarding_setups SET completed_at = now() WHERE id = 'single'`,
    );
    await expect(setup('duplicate-completed')).rejects.toMatchObject({
      code: '23505',
    });
  });

  it('enforces versions, paired choice references, and durable operation keys', async () => {
    for (const statement of [
      `UPDATE onboarding_setups SET version = 0 WHERE id = 'single'`,
      `UPDATE onboarding_setups SET model_validation_version = 2, model_validation_fingerprint = 'model' WHERE id = 'single'`,
      `UPDATE onboarding_setups SET model_validation_version = 1 WHERE id = 'single'`,
      `UPDATE onboarding_setups SET workspace_version = 0, workspace_choice_fingerprint = 'workspace' WHERE id = 'single'`,
      `UPDATE onboarding_setups SET assignment_version = 2, assignment_choice_fingerprint = 'assignment' WHERE id = 'single'`,
    ])
      await expect(query(statement)).rejects.toMatchObject({ code: '23514' });
    await query(
      `UPDATE onboarding_setups SET version = 2, model_choice_fingerprint = 'model', model_validation_version = 1, model_validation_fingerprint = 'model' WHERE id = 'single'`,
    );
    await query(
      `INSERT INTO onboarding_operations (setup_id, idempotency_key, request_hash, result_json) VALUES ('single', 'save', 'hash', '{"setupId":"single"}')`,
    );
    await expect(
      query(
        `INSERT INTO onboarding_operations (setup_id, idempotency_key, request_hash, result_json) VALUES ('single', 'save', 'changed', '{}')`,
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await query(
      `INSERT INTO onboarding_operations (setup_id, idempotency_key, request_hash, result_json) VALUES ('other-setup', 'save', 'hash', '{}')`,
    );
    await expect(
      query(
        `INSERT INTO onboarding_operations (setup_id, idempotency_key, request_hash, result_json) VALUES ('single', 'array', 'hash', '[]')`,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      query(
        `INSERT INTO onboarding_operations (setup_id, idempotency_key, request_hash, result_json) VALUES ('absent', 'save', 'hash', '{}')`,
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('keeps one active challenge and a globally unique challenge hash', async () => {
    await challenge('first', 'single', 'first-hash', '2026-01-01');
    await expect(
      challenge('second', 'single', 'second-hash', '2026-01-02'),
    ).rejects.toMatchObject({ code: '23505' });
    await query(
      `UPDATE onboarding_verifications SET status = 'invalidated' WHERE id = 'first'`,
    );
    await challenge('second', 'single', 'second-hash', '2026-01-02');
    await query(
      `UPDATE onboarding_verifications SET status = 'satisfied' WHERE id = 'second'`,
    );
    await expect(
      challenge('third', 'single', 'third-hash', '2026-01-03'),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      challenge('replayed', 'other-setup', 'first-hash', '2026-01-03'),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      query(
        `UPDATE onboarding_verifications SET status = 'unknown' WHERE id = 'second'`,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      query(
        `UPDATE onboarding_verifications SET setup_version = 0 WHERE id = 'second'`,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      query(
        `UPDATE onboarding_verifications SET expires_at = created_at WHERE id = 'second'`,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('indexes latest verification by setup and descending creation with a stable tie break', async () => {
    await challenge('first', 'single', 'first-hash', '2026-01-01');
    await query(
      `UPDATE onboarding_verifications SET status = 'invalidated' WHERE id = 'first'`,
    );
    await challenge('second', 'single', 'second-hash', '2026-01-02');
    const indexes = await query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = 'idx_onboarding_verifications_latest'`,
      [runtime.schemaName],
    );
    expect(indexes.rows[0]?.indexdef).toMatch(
      /\(setup_id, created_at DESC(?: NULLS LAST)?, id DESC(?: NULLS LAST)?\)/,
    );
    await query(
      `UPDATE onboarding_verifications SET status = 'invalidated' WHERE id = 'second'`,
    );
    await challenge('third', 'single', 'third-hash', '2026-01-02');
    const latest = await query(
      `SELECT id FROM onboarding_verifications WHERE setup_id = 'single' ORDER BY created_at DESC, id DESC LIMIT 1`,
    );
    expect(latest.rows).toEqual([{ id: 'third' }]);
  });

  it('stores reminder dismissal per person and adds nullable message run correlation', async () => {
    await query(
      `INSERT INTO onboarding_reminder_dismissals (setup_id, person_id, dismissed_at) VALUES ('single', 'admin', now()), ('single', 'another-admin', now())`,
    );
    await expect(
      query(
        `INSERT INTO onboarding_reminder_dismissals (setup_id, person_id, dismissed_at) VALUES ('single', 'admin', now())`,
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      query(
        `INSERT INTO onboarding_reminder_dismissals (setup_id, person_id, dismissed_at) VALUES ('single', 'absent', now())`,
      ),
    ).rejects.toMatchObject({ code: '23503' });
    await query(
      `INSERT INTO messages (id, app_id, provider, provider_account_id, conversation_id, direction, trust, created_at) VALUES ('message', 'app', 'slack-test', 'account', 'conversation', 'outbound', 'trusted', now())`,
    );
    expect(
      (await query(`SELECT run_id FROM messages WHERE id = 'message'`)).rows,
    ).toEqual([{ run_id: null }]);
    await query(
      `UPDATE messages SET run_id = 'run-correlation' WHERE id = 'message'`,
    );
    expect(
      (await query(`SELECT run_id FROM messages WHERE id = 'message'`)).rows,
    ).toEqual([{ run_id: 'run-correlation' }]);
  });
});
