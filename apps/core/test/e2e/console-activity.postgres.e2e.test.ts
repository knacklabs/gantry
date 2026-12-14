import path from 'node:path';

import { eq } from 'drizzle-orm';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { pendingInteractionsPostgres } from '@core/adapters/storage/postgres/schema/worker-coordination.js';
import { beginDurableQuestionInteraction } from '@core/application/interactions/durable-interaction-handler.js';
import {
  configurePendingInteractionDurability,
  recordDurableQuestionAnswerProgress,
} from '@core/application/interactions/pending-interaction-durability.js';
import {
  createDefaultRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import type { AppId } from '@core/domain/app/app.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const appId = 'default' as AppId;
const targetRequestId = 'console-question-release-plan';
const otherRequestId = 'console-question-review-window';
const targetAgentFolder = 'console-question-reader';
const otherAgentFolder = 'console-question-reviewer';
const savedQuestion = 'Which deployment ring should go first?';
const unansweredQuestion = 'Which checks should run?';
const otherQuestion = 'When should the review happen?';

async function seedWaitingQuestions() {
  const question = (text: string, labels: string[], multiSelect = false) => ({
    question: text,
    header: 'Release plan',
    options: labels.map((label) => ({ label, description: '' })),
    multiSelect,
  });
  for (const request of [
    {
      requestId: otherRequestId,
      sourceAgentFolder: otherAgentFolder,
      questions: [question(otherQuestion, ['Today', 'Tomorrow'])],
    },
    {
      requestId: targetRequestId,
      sourceAgentFolder: targetAgentFolder,
      questions: [
        question(savedQuestion, ['Canary', 'Stable']),
        question(
          unansweredQuestion,
          ['Smoke test', 'Alert coverage', 'Migration check'],
          true,
        ),
      ],
    },
  ]) {
    await beginDurableQuestionInteraction({
      request: { ...request, appId },
      sourceAgentFolder: request.sourceAgentFolder,
    });
  }
  await recordDurableQuestionAnswerProgress({
    requestId: targetRequestId,
    sourceAgentFolder: targetAgentFolder,
    appId,
    answers: { [savedQuestion]: 'Canary' },
  });
}

async function withSignedInConsole(
  run: (input: {
    page: Page;
    runtime: PostgresIntegrationRuntime;
    origin: string;
  }) => Promise<void>,
) {
  const runtime = await createPostgresIntegrationRuntime({
    schemaPrefix: 'console_activity',
  });
  let api: Awaited<ReturnType<typeof startTestControlServer>> | undefined;
  let web: ViteDevServer | undefined;
  let browser: Browser | undefined;
  try {
    // Binding the server storage also configures question durability for this database.
    _setRuntimeStorageForTest(runtime.storageRuntime);
    const port = await reserveControlPort();
    const origin = `http://127.0.0.1:${port}`;
    const settings = createDefaultRuntimeSettings();
    settings.authentication.canonicalOrigin = origin;
    saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
    api = await startTestControlServer({
      token: 'console-activity-test',
      appId,
      scopes: ['memory:read'],
    });
    vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
    web = await createServer({
      configFile: path.resolve('apps/web/vite.config.ts'),
      root: path.resolve('apps/web'),
      server: { host: '127.0.0.1', port, strictPort: true },
    });
    await web.listen();
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    context.setDefaultTimeout(10_000);
    const { createLocalAuthorizationUrl } =
      await import('@core/control/server/routes/browser-auth.js');
    await page.goto(
      await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
    );
    await page.waitForURL(`${origin}/ui`);
    await run({ page, runtime, origin });
  } finally {
    configurePendingInteractionDurability(null);
    await browser?.close();
    await web?.close();
    await api?.close();
    vi.unstubAllEnvs();
    await runtime.cleanup();
  }
}

// reason: the signed-in Console needs a real isolated Postgres database.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console activity (Postgres)',
  () => {
    it(
      'Waiting on you saves the selected answer and removes the answered question after reload',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          await seedWaitingQuestions();
          await page.goto(`${origin}/ui/overview`);
          await page
            .getByText('2 questions need an answer', { exact: true })
            .waitFor();

          const path = `${origin}/ui/interactions?kind=question`;
          const stalePage = await page.context().newPage();
          for (const tab of [page, stalePage]) {
            await tab.goto(path);
            await tab.getByText('2 pending', { exact: true }).waitFor();
            await tab.getByRole('button', { name: unansweredQuestion }).click();
            await tab.getByText('Canary', { exact: true }).waitFor();
          }
          await stalePage
            .getByRole('checkbox', { name: 'Migration check' })
            .check();
          await page.getByRole('checkbox', { name: 'Smoke test' }).check();
          await page.getByRole('checkbox', { name: 'Alert coverage' }).check();
          await page.getByRole('button', { name: 'Send answer' }).click();
          const success = 'Your answer was saved.';
          await page.getByText(success, { exact: true }).waitFor();
          await page.reload();
          await page.getByText('1 pending', { exact: true }).waitFor();
          await page.getByRole('button', { name: otherQuestion }).waitFor();
          expect(
            await page
              .getByRole('button', { name: unansweredQuestion })
              .count(),
          ).toBe(0);
          await page.goto(`${origin}/ui/overview`);
          await page
            .getByText('1 question needs an answer', { exact: true })
            .waitFor();

          // An older tab still offers the answered question. Its answer must not replace the saved one.
          await stalePage.getByRole('button', { name: 'Send answer' }).click();
          await stalePage
            .getByRole('alert')
            .filter({
              hasText:
                'Your answer could not be saved. The question list has been refreshed. Review your choices and try again.',
            })
            .waitFor();
          await stalePage.getByText('1 pending', { exact: true }).waitFor();
          await stalePage
            .getByRole('button', { name: otherQuestion })
            .waitFor();
          expect(
            await stalePage
              .getByRole('button', { name: unansweredQuestion })
              .count(),
          ).toBe(0);
          expect(
            await stalePage.getByText(success, { exact: true }).count(),
          ).toBe(0);

          const [row] = await runtime.service.db
            .select()
            .from(pendingInteractionsPostgres)
            .where(eq(pendingInteractionsPostgres.requestId, targetRequestId));
          expect(row).toMatchObject({
            appId,
            sourceAgentFolder: targetAgentFolder,
            status: 'resolved',
            approverRef: 'browser:local-console:default',
            resolutionJson: {
              answers: {
                [savedQuestion]: 'Canary',
                [unansweredQuestion]: ['Smoke test', 'Alert coverage'],
              },
            },
          });
          await checkScreen(page, { name: 'console-waiting-on-you', path });
        }),
      120_000,
    );

    it(
      'Jobs opens the selected job and shows only its runs',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const name = 'Daily stock review';
          const otherResult = 'Invoices sent';
          for (const job of [
            {
              id: 'stock:daily',
              name,
              results: ['Stock counted', 'Stock updated'],
            },
            { id: 'invoices', name: 'Send invoices', results: [otherResult] },
          ]) {
            await runtime.ops.upsertJob({
              id: job.id,
              name: job.name,
              prompt: job.name,
              schedule_type: 'cron',
              schedule_value: '0 9 * * *',
              workspace_key: 'warehouse',
              execution_context: {
                conversationJid: 'app:warehouse',
                threadId: null,
                workspaceKey: 'warehouse',
              },
            });
            for (const [day, result] of job.results.entries()) {
              const time = new Date(
                Date.UTC(2026, 6, day + 1, 9),
              ).toISOString();
              await runtime.ops.createJobRun({
                job_id: job.id,
                run_id: `${job.id}-${day}`,
                execution_provider_id: 'anthropic:claude-agent-sdk',
                scheduled_for: time,
                started_at: time,
                ended_at: time,
                status: 'completed',
                result_summary: result,
                error_summary: null,
                retry_count: 0,
                notified_at: null,
              });
            }
          }

          const path = `${origin}/ui/jobs`;
          await page.goto(path);
          await page.getByRole('link', { name: 'Send invoices' }).waitFor();
          await page.getByLabel('Search jobs').fill('stock');
          await page
            .getByRole('button', { name: 'Search', exact: true })
            .click();
          await page
            .getByRole('link', { name: 'Send invoices' })
            .waitFor({ state: 'hidden' });
          await page.getByRole('link', { name }).click();
          const heading = page.getByRole('heading', { name, exact: true });
          await heading.waitFor();
          const runs = page
            .getByRole('group', { name: 'Recent runs' })
            .getByRole('button');
          await page.getByText('Stock updated', { exact: true }).waitFor();
          expect(await runs.count()).toBe(2);
          await runs.nth(1).click();
          await page.getByText('Stock counted', { exact: true }).waitFor();
          expect(await page.getByText(otherResult).count()).toBe(0);
          await page.reload();
          await heading.waitFor();
          await page.getByText('Stock counted', { exact: true }).waitFor();
          expect(await runs.count()).toBe(2);
          await checkScreen(page, {
            name: 'console-job-history',
            path: page.url(),
          });
          await checkScreen(page, { name: 'console-jobs', path });
        }),
      120_000,
    );
  },
);
