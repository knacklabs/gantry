import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import {
  markDraining,
  _resetDrainingStateForTest,
} from '@core/app/bootstrap/draining-state.js';
import { ModelCredentialService } from '@core/application/model-credentials/model-credential-service.js';
import { listModelCatalogEntries } from '@core/shared/model-catalog.js';
import type { AppId } from '@core/domain/app/app.js';
import type { ConversationId } from '@core/domain/conversation/conversation.js';
import { RUNTIME_EVENT_TYPES } from '@core/domain/events/runtime-event-types.js';
import { systemPrincipal } from '@core/domain/identity/principal-ref.js';
import type { ProviderAccountId } from '@core/domain/provider/provider.js';
import { AppMemoryService } from '@core/memory/app-memory-service.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  seedHistoryAccount,
  withSignedInConsole,
} from '../harness/signed-in-console.js';

// reason: Each signed-in browser needs an isolated Postgres runtime.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console data (Postgres)',
  () => {
    it(
      'Overview shows the current check total and a saved conversation',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const now = new Date().toISOString();
          await seedHistoryAccount(runtime, now);
          await runtime.repositories.conversations.saveConversation({
            id: 'conversation:history:stock' as ConversationId,
            appId: 'default' as AppId,
            providerAccountId: 'history' as ProviderAccountId,
            kind: 'channel',
            title: 'Stock review',
            status: 'active',
            createdAt: now,
            updatedAt: now,
          });
          const path = origin + '/ui/overview';
          const [response] = await Promise.all([
            page.waitForResponse(origin + '/ui/api/diagnostics'),
            page.goto(path),
          ]);
          const { checks } = (await response.json()) as {
            checks: { status: string }[];
          };
          expect(checks.length).toBeGreaterThan(0);
          const passing = checks.filter(
            (check) => check.status === 'pass',
          ).length;
          await page
            .getByText(`${passing}/${checks.length} passing`, { exact: true })
            .waitFor();
          await page.getByRole('link', { name: /Stock review/ }).waitFor();
          await checkScreen(page, { name: 'console-overview-health', path });
        }),
      120_000,
    );

    it(
      'Diagnostics refreshes database and readiness checks',
      () =>
        withSignedInConsole(async ({ page, origin }) => {
          const path = origin + '/ui/diagnostics';
          const url = origin + '/ui/api/diagnostics';
          const [first] = await Promise.all([
            page.waitForResponse(url),
            page.goto(path),
          ]);
          expect(first.ok()).toBe(true);
          const database = page
            .getByRole('listitem')
            .filter({ hasText: 'Database' })
            .getByText('Pass', { exact: true });
          await database.waitFor();
          await page.getByText('Not draining', { exact: true }).waitFor();
          try {
            markDraining();
            const [next] = await Promise.all([
              page.waitForResponse(url),
              page.getByRole('button', { name: 'Refresh' }).click(),
            ]);
            expect(next.status()).toBe(200);
            await page.getByText('Draining', { exact: true }).waitFor();
            await page.getByText('Not ready', { exact: true }).waitFor();
            await database.waitFor();
            await page.getByText('Migrations', { exact: true }).waitFor();
            await checkScreen(page, { name: 'console-diagnostics', path });
          } finally {
            _resetDrainingStateForTest();
          }
        }),
      120_000,
    );

    it(
      'Models reflects a saved provider credential',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const entry = listModelCatalogEntries().find(
            (model) => model.modelRoute.id === 'anthropic',
          )!;
          // The table holds 10 rows a page, so filter to one provider to see all its models.
          const path =
            origin +
            '/ui/runtime/models?family=' +
            encodeURIComponent(entry.modelRoute.label);
          await page.goto(path);
          const model = page
            .getByRole('region', { name: 'Models' })
            .getByRole('row')
            .filter({
              has: page.getByText(entry.displayName, { exact: true }),
            });
          await model.getByText('Not configured', { exact: true }).waitFor();

          vi.stubEnv(
            'SECRET_ENCRYPTION_KEY',
            randomBytes(32).toString('base64'),
          );
          vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
          await new ModelCredentialService(
            runtime.repositories.modelCredentials,
          ).set({
            appId: 'default' as AppId,
            providerId: 'anthropic',
            authMode: 'api_key',
            payload: { apiKey: 'console-model-test-key' },
          });
          const [response] = await Promise.all([
            page.waitForResponse(origin + '/ui/api/models'),
            page.reload(),
          ]);
          expect(response.ok()).toBe(true);
          const { models } = await response.json();
          expect(models).toContainEqual({
            id: entry.id,
            displayName: entry.displayName,
            routeLabel: entry.modelRoute.label,
            available: true,
          });
          await model.getByText('Configured', { exact: true }).waitFor();
          await page.goto(origin + '/ui/runtime/models?family=OpenAI');
          await page
            .getByRole('region', { name: 'Models' })
            .getByRole('row')
            .filter({ has: page.getByText('OpenAI', { exact: true }) })
            .first()
            .getByText('Not configured', { exact: true })
            .waitFor();
          await checkScreen(page, { name: 'console-models', path });
        }),
      120_000,
    );

    it(
      'Guardrails shows configured counts and settings without revealing patterns',
      () =>
        withSignedInConsole(
          async ({ page, runtime, origin }) => {
            const path = origin + '/ui/runtime/guardrails';
            const url = origin + '/ui/api/guardrails';
            const [response] = await Promise.all([
              page.waitForResponse(url),
              page.goto(path),
            ]);
            expect(response.status()).toBe(200);
            // An exact allowlist also rules out raw patterns and folder paths.
            expect(await response.json()).toEqual({
              blockedHostCount: 3,
              blockedPatternCount: 2,
              trustedFolderCount: 4,
              autoApprove: false,
              sandboxProvider: 'sandbox_runtime',
              cpuSeconds: 45,
              memoryMb: 512,
              maxProcesses: 16,
            });
            for (const [label, value] of [
              ['Blocked outbound hosts', '3'],
              ['Blocked patterns', '2'],
              ['Trusted folders', '4'],
              ['Auto-approve', 'Off'],
              ['Sandbox type', 'Sandbox runtime'],
              ['CPU time (seconds)', '45'],
              ['Memory (MB)', '512'],
              ['Maximum processes', '16'],
            ]) {
              const row = page
                .locator('section, li')
                .filter({ has: page.getByText(label, { exact: true }) });
              await row.waitFor();
              expect((await row.innerText()).split(/\s*\n\s*/)).toContain(
                value,
              );
            }
            await checkScreen(page, { name: 'console-guardrails', path });
            await runtime.service.pool.query(
              "UPDATE console_access_grants SET role = 'viewer' WHERE app_id = $1",
              ['default'],
            );
            const [denied] = await Promise.all([
              page.waitForResponse(url),
              page.reload(),
            ]);
            expect(denied.status()).toBe(403);
            await page
              .getByText('Access restricted', { exact: true })
              .waitFor();
          },
          ({ permissions, runtime }) => {
            permissions.egress.denylist = [
              'one.example',
              'two.example',
              'three.example',
            ];
            permissions.yoloMode = {
              enabled: false,
              denylist: ['private-command *'],
              denylistPaths: ['private-path/**'],
            };
            permissions.trustedRoots = [1, 2, 3, 4].map((n) =>
              resolve(process.env.GANTRY_HOME!, 'trusted-' + n),
            );
            runtime.sandbox = {
              provider: 'sandbox_runtime',
              resourceLimits: {
                cpuSeconds: 45,
                memoryMb: 512,
                maxProcesses: 16,
              },
            };
          },
        ),
      120_000,
    );

    it(
      'Activity lists this app’s recorded events newest first, also for a viewer',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const appId = 'default' as AppId;
          const otherApp = 'app:other' as AppId;
          const now = new Date().toISOString();
          await runtime.repositories.apps.saveApp({
            id: otherApp,
            slug: 'other',
            name: 'Other workspace',
            status: 'active',
            createdAt: now,
            updatedAt: now,
          });
          // Insert out of time order so sorting by event ID alone would fail.
          for (const [workspace, eventType, source, age] of [
            [appId, RUNTIME_EVENT_TYPES.JOB_COMPLETED, 'reporter', 1000],
            [appId, RUNTIME_EVENT_TYPES.JOB_STARTED, 'scheduler', 2000],
            [otherApp, RUNTIME_EVENT_TYPES.JOB_FAILED, 'other-worker', 0],
          ] as const) {
            await runtime.repositories.runtimeEvents.appendRuntimeEvent({
              appId: workspace,
              eventType,
              actor: systemPrincipal(source),
              payload: {},
              createdAt: new Date(Date.parse(now) - age).toISOString(),
            });
          }

          const path = origin + '/ui/activity?page=1';
          const checkEvents = async () => {
            const table = page.getByRole('table');
            await table
              .getByRole('cell', { name: 'System · scheduler' })
              .waitFor();
            const rows = await table.getByRole('row').allInnerTexts();
            const events = rows.filter((row) =>
              /reporter|scheduler|other-worker/.test(row),
            );
            expect(events).toEqual([
              expect.stringMatching(/job\.completed.*System · reporter/),
              expect.stringMatching(/job\.started.*System · scheduler/),
            ]);
          };
          await page.goto(path);
          await checkEvents();
          const grant = await runtime.service.pool.query(
            "UPDATE console_access_grants SET role = 'viewer' WHERE app_id = $1",
            [appId],
          );
          expect(grant.rowCount).toBe(1);
          await page.reload();
          await checkEvents();
          await checkScreen(page, { name: 'console-activity', path });
        }),
      120_000,
    );

    it(
      'Capacity totals limits across healthy workers and counts each job once',
      () =>
        withSignedInConsole(
          async ({ page, runtime, origin }) => {
            const { pool } = runtime.service;
            await pool.query(`
              INSERT INTO worker_instances
                (id, boot_nonce, process_role, status, heartbeat_at, last_seen_at, created_at)
              VALUES
                ('mixed', 'a', 'all', 'healthy', now(), now(), now()),
                ('live', 'b', 'live-worker', 'healthy', now(), now(), now()),
                ('jobs', 'c', 'job-worker', 'healthy', now(), now(), now()),
                ('stale', 'd', 'job-worker', 'healthy', now() - interval '5 minutes', now(), now());

              INSERT INTO run_slots
                (slot_key, holder_id, worker_instance_id, acquired_at, expires_at)
              SELECT key, holder, worker, now(), now() + interval '5 minutes'
              FROM (VALUES
                ('workspace:default', 'job', 'jobs'),
                ('host:execution:jobs', 'job', 'jobs'),
                ('host:execution:jobs:background', 'job', 'jobs'),
                ('live:messages:live', 'turn', 'live'),
                ('host:execution:live:interactive', 'turn', 'live')
              ) AS slots(key, holder, worker);

              INSERT INTO live_admission_work_items
                (id, app_id, conversation_id, queue_jid, message_id, message_cursor,
                 idempotency_key, state, created_at, updated_at)
              VALUES ('waiting', 'default', 'room', 'room', 'message', 'cursor',
                      'waiting', 'queued', now() - interval '2 minutes', now());
            `);
            const path = origin + '/ui/runtime/capacity';
            await page.goto(path);
            for (const [label, detail] of [
              ['Live slots in use', 'Limit as configured: 10'],
              ['Job slots in use', 'Limit as configured: 14'],
              ['Messages waiting', 'Oldest wait: 2 min'],
            ]) {
              const tile = page.locator('section').filter({
                has: page.getByText(label, { exact: true }),
              });
              await tile.getByText('1', { exact: true }).waitFor();
              await tile.getByText(detail, { exact: true }).waitFor();
            }
            await checkScreen(page, { name: 'console-capacity', path });

            await pool.query(
              "UPDATE worker_instances SET status = 'draining' WHERE process_role IN ('all', 'job-worker')",
            );
            await page.reload();
            await page.getByText('No job workers are reporting').waitFor();
            await page
              .getByText('Limit as configured: 5', { exact: true })
              .waitFor();
          },
          ({ runtime }) => {
            runtime.queue.maxMessageRuns = 5;
            runtime.queue.maxJobRuns = 7;
          },
        ),
      120_000,
    );

    it(
      'Memory engine shows a saved maintenance run for an app agent',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const path = origin + '/ui/runtime/memory';
          await page.goto(path);
          await page.getByText('No maintenance runs yet').waitFor();

          await seedHistoryAccount(runtime, new Date().toISOString());
          const startedAt = '2026-05-12T08:00:00.000Z';
          const completedAt = '2026-05-12T08:04:00.000Z';
          await runtime.service.pool.query(
            `INSERT INTO memory_dream_runs
               (id, app_id, agent_id, subject_type, subject_id, phase, status,
                summary_json, started_at, completed_at, lease_expires_at)
             SELECT id, app_id, agent_id, 'user', 'private-person', 'light',
                    'completed', '{"note":"private summary"}', $1, $2, $2
             FROM (VALUES
               ('saved', 'default', 'agent:reader'),
               ('outside', 'other', 'agent:reader'),
               ('unlisted', 'default', 'agent:unlisted')
             ) AS runs(id, app_id, agent_id)`,
            [startedAt, completedAt],
          );
          const [response] = await Promise.all([
            page.waitForResponse(origin + '/ui/api/memory-engine'),
            page.reload(),
          ]);
          // Only the employee and maintenance metadata can reach the browser.
          expect(await response.json()).toEqual({
            enabled: true,
            runs: [
              {
                agentName: 'History reader',
                status: 'completed',
                startedAt,
                completedAt,
              },
            ],
          });
          await page.getByText('Memory is on').waitFor();
          const run = page
            .getByRole('listitem')
            .filter({ hasText: 'History reader' });
          await run.getByText('Completed', { exact: true }).waitFor();
          const [start, end] = await page.evaluate(
            (times) => times.map((time) => new Date(time).toLocaleString()),
            [startedAt, completedAt],
          );
          await run.getByText(`Started ${start}`).waitFor();
          await run.getByText(`Ended ${end}`).waitFor();
          await checkScreen(page, { name: 'console-memory-engine', path });
        }),
      120_000,
    );

    it(
      'What I remember shows only shared statements from this app',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const path = origin + '/ui/memory';
          await page.goto(path);
          await page.getByText('No shared memories yet').waitFor();

          await seedHistoryAccount(runtime, new Date().toISOString());
          await runtime.service.pool.query(
            `INSERT INTO users (id, app_id) VALUES ('reader', 'default');
             INSERT INTO apps (id, slug, name) VALUES ('other', 'other', 'Other')`,
          );
          const memory = new AppMemoryService(runtime.service.db);
          const shared = {
            appId: 'default',
            agentId: 'agent:reader',
            subjectType: 'common',
            isAdminWrite: true,
            key: 'delivery',
            value: 'Send the weekly report on Friday.',
            kind: 'decision',
            confidence: 0.875,
          } as const;
          await memory.save(shared);
          await memory.save({
            ...shared,
            subjectType: 'user',
            userId: 'reader',
            value: 'I prefer a printed copy.',
          });
          await memory.save({
            ...shared,
            appId: 'other',
            value: 'Send the report on Monday.',
          });

          const [response] = await Promise.all([
            page.waitForResponse(origin + '/ui/api/memories'),
            page.reload(),
          ]);
          expect(await response.json()).toEqual({
            enabled: true,
            memories: [
              {
                agentName: 'History reader',
                value: shared.value,
                kind: 'decision',
                confidence: 0.875,
              },
            ],
          });
          await page
            .getByRole('heading', { name: 'What I remember' })
            .waitFor();
          await page
            .getByRole('heading', {
              name: 'Recent memories shared across the workspace',
            })
            .waitFor();
          const row = page
            .getByRole('listitem')
            .filter({ hasText: shared.value });
          await row.getByText('History reader').waitFor();
          await row.getByText('Confidence 0.875').waitFor();
          await row.getByText('decision', { exact: true }).waitFor();
          await checkScreen(page, { name: 'console-shared-memories', path });

          await page.getByRole('combobox', { name: 'Kind' }).click();
          await page.getByRole('option', { name: 'Fact' }).click();
          await page.getByText('No matching memories').waitFor();
          expect(await row.count()).toBe(0);
        }),
      120_000,
    );
  },
);
