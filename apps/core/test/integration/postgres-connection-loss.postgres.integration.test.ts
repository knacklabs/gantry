import { Pool } from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PostgresStorageService } from '@core/adapters/storage/postgres/storage-service.js';

import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;

maybeDescribe('Postgres connection loss', () => {
  const url = process.env.GANTRY_TEST_DATABASE_URL!;
  const schema = `conn_loss_${process.pid}_${Date.now()}`;
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown) => uncaught.push(err);
  let service: PostgresStorageService;
  let boss: PgBoss;
  let admin: Pool;
  const bossErrors: unknown[] = [];

  async function terminateOtherBackends(): Promise<void> {
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()`,
    );
  }

  beforeAll(async () => {
    process.on('uncaughtException', onUncaught);
    admin = new Pool({ connectionString: url, max: 1 });
    service = new PostgresStorageService(url, schema);
    await service.migrate();
    boss = new PgBoss({
      connectionString: url,
      schema: `pgboss_${schema}`.slice(0, 50),
      supervise: false,
      schedule: false,
    });
    boss.on('error', (err) => bossErrors.push(err));
    await boss.start();
    await boss.createQueue('conn-loss');
  }, 60_000);

  afterAll(async () => {
    process.off('uncaughtException', onUncaught);
    await boss?.stop({ graceful: false, close: true }).catch(() => {});
    await service?.pool.end().catch(() => {});
    await admin?.end().catch(() => {});
  });

  it('keeps running and serves storage and pg-boss again after every connection is terminated', async () => {
    await service.pool.query('SELECT 1');
    await boss.send('conn-loss', { n: 1 });

    await terminateOtherBackends();
    await new Promise((resolve) => setTimeout(resolve, 500));

    await expect
      .poll(
        async () => {
          try {
            await service.pool.query('SELECT 1');
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    await expect
      .poll(
        async () => {
          try {
            await boss.send('conn-loss', { n: 2 });
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    const jobs = await boss.fetch('conn-loss', { batchSize: 10 });
    expect(jobs.length).toBeGreaterThanOrEqual(1);
    expect(uncaught).toEqual([]);
  }, 60_000);
});
