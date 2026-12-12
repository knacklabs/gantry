import { randomBytes } from 'node:crypto';
import path from 'node:path';

import {
  chromium,
  type Browser,
  type Locator,
  type Page,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { PostgresOnboardingVerificationRepository } from '@core/adapters/storage/postgres/repositories/onboarding/verification-repository.postgres.js';
import type { OnboardingStatusResponse } from '@core/control/server/routes/browser-onboarding-contract.js';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';

async function expectKeyboardFocus(control: Locator) {
  await control.focus();
  expect(
    await control.evaluate((element) => element === document.activeElement),
  ).toBe(true);
  expect(
    await control.evaluate((element) => getComputedStyle(element).boxShadow),
  ).not.toBe('none');
}

async function expectReadableText(locator: Locator) {
  const contrast = await locator.evaluate((element) => {
    const luminance = (color: string) => {
      const channels = color
        .match(/[\d.]+/g)
        ?.slice(0, 3)
        .map(Number);
      if (!channels || channels.length !== 3)
        throw new Error('Expected an RGB text color.');
      const linear = channels.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      });
      return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
    };
    let background: Element | null = element;
    while (background) {
      const color = getComputedStyle(background).backgroundColor;
      if (color !== 'transparent' && !color.endsWith(', 0)')) {
        const values = [
          luminance(getComputedStyle(element).color),
          luminance(color),
        ];
        return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
      }
      background = background.parentElement;
    }
    throw new Error('Expected a painted reminder background.');
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
}

async function inspectReminder(
  page: Page,
  reminder: Locator,
  screenshot: string,
) {
  const resume = reminder.getByRole('link', {
    name: 'Resume setup',
    exact: true,
  });
  await resume.waitFor();
  for (const text of [
    reminder.getByRole('heading', {
      name: 'Finish employee setup',
      exact: true,
    }),
    reminder.getByText(
      'Your AI employee setup is not finished. Pick up where you left off.',
      { exact: true },
    ),
    resume,
    reminder.getByRole('button', {
      name: 'Dismiss setup reminder',
      exact: true,
    }),
  ])
    await expectReadableText(text);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: path.resolve('.tmp', screenshot) });
}

// Item 8 owns reminder behavior at the browser boundary. Real persisted setup
// status must drive it; a fulfilled status mock would decide the result itself.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding Console reminder (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let origin: string;

    async function seedCompletedSetup(status: OnboardingStatusResponse) {
      const setup = status.setup;
      if (!setup) throw new Error('Expected a saved employee setup.');
      const setups = new PostgresOnboardingSetupRepository(runtime.service.db);
      const verifications = new PostgresOnboardingVerificationRepository(
        runtime.service.db,
      );
      const saved = await setups.getByAppId('default');
      if (!saved || saved.id !== setup.id)
        throw new Error('Expected the current saved employee setup.');
      const now = new Date().toISOString();
      const query = (text: string, values: unknown[] = []) =>
        runtime.service.pool.query(text, values);
      // W9 consumes completed status; reaching it through Slack belongs to B11/W8.
      await query(`INSERT INTO providers (id, display_name)
        VALUES ('slack', 'Slack') ON CONFLICT DO NOTHING`);
      await query(
        `INSERT INTO provider_accounts (id, app_id, agent_id, provider_id, label)
        VALUES ('reminder-account', 'default', $1, 'slack', 'Workspace')`,
        [setup.agentId],
      );
      await query(`INSERT INTO conversations (id, app_id, provider_account_id, kind, title)
        VALUES ('reminder-conversation', 'default', 'reminder-account', 'channel', 'Team')`);
      await query(
        `INSERT INTO conversation_installs
        (id, app_id, agent_id, provider_account_id, conversation_id, display_name, memory_subject_json)
        VALUES ('reminder-install', 'default', $1, 'reminder-account', 'reminder-conversation', 'Employee', '{}')`,
        [setup.agentId],
      );
      await query(`INSERT INTO users (id, app_id)
        VALUES ('reminder-approver', 'default')`);
      await query(`INSERT INTO conversation_approvers
        (id, app_id, conversation_id, person_id, external_user_id)
        VALUES ('reminder-approver-binding', 'default', 'reminder-conversation', 'reminder-approver', 'UREMINDER')`);
      const assigned = await setups.updateChoices({
        appId: saved.appId,
        setupId: saved.id,
        expectedVersion: saved.version,
        choices: {
          modelChoiceFingerprint: saved.modelChoiceFingerprint,
          modelValidationFingerprint: saved.modelValidationFingerprint,
          modelValidationVersion: saved.modelValidationVersion,
          providerAccountId: 'reminder-account',
          workspaceChoiceFingerprint: 'checked-workspace',
          workspaceVersion: saved.version + 1,
          conversationId: 'reminder-conversation',
          installationId: 'reminder-install',
          installationCreatedByOnboarding: true,
          approverPersonId: 'reminder-approver',
          assignmentChoiceFingerprint: 'checked-assignment',
          assignmentVersion: saved.version + 1,
        },
        now,
      });
      if (!assigned)
        throw new Error('Employee fixture choices were not saved.');
      const fence = {
        appId: assigned.appId,
        setupId: assigned.id,
        expectedVersion: assigned.version,
      };
      await verifications.create({
        ...fence,
        verification: {
          id: 'reminder-verification',
          setupId: assigned.id,
          setupVersion: assigned.version,
          agentId: assigned.agentId,
          providerAccountId: 'reminder-account',
          conversationId: 'reminder-conversation',
          challengeHash: 'reminder-challenge-hash',
          threadId: null,
          inboundMessageId: null,
          outboundMessageId: null,
          runId: null,
          status: 'completed',
          projectionStatus: 'applied',
          expiresAt: new Date(Date.parse(now) + 5 * 60_000).toISOString(),
          satisfiedAt: now,
          projectedAt: now,
          completedAt: now,
          createdAt: now,
          updatedAt: now,
        },
      });
      const completed = await setups.complete({
        ...fence,
        verificationId: 'reminder-verification',
        now,
      });
      if (!completed?.completedAt)
        throw new Error('Completed employee fixture was not saved.');
    }

    async function signIn(page: Page) {
      page.setDefaultTimeout(5_000);
      const { createLocalAuthorizationUrl } =
        await import('@core/control/server/routes/browser-auth.js');
      await page.goto(
        await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
      );
      await page.waitForURL(`${origin}/ui`);
      await page.goto(`${origin}/ui/overview`);
    }

    beforeAll(async () => {
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'onboarding_reminder',
      });
      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const { createDefaultRuntimeSettings, saveRuntimeSettings } =
        await import('@core/config/settings/runtime-settings.js');
      const port = await reserveControlPort();
      origin = `http://127.0.0.1:${port}`;
      const settings = createDefaultRuntimeSettings();
      settings.authentication.canonicalOrigin = origin;
      saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
      api = await startTestControlServer({
        token: 'onboarding-reminder-test',
        appId: 'default',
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
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it('keeps dismissal in one browser, resumes saved setup, recovers from failures and hides completed setup everywhere', async () => {
      const first = await browser.newContext({
        viewport: { width: 1280, height: 812 },
        colorScheme: 'light',
        reducedMotion: 'no-preference',
      });
      const second = await browser.newContext({
        viewport: { width: 375, height: 812 },
        colorScheme: 'dark',
        reducedMotion: 'reduce',
      });
      try {
        const page = await first.newPage();
        await signIn(page);
        const reminder = page.getByRole('region', {
          name: 'Finish employee setup',
          exact: true,
        });
        await reminder.waitFor();
        await inspectReminder(page, reminder, 'reminder-desktop.png');
        const dismiss = reminder.getByRole('button', {
          name: 'Dismiss setup reminder',
          exact: true,
        });
        await expectKeyboardFocus(dismiss);
        await page.keyboard.press('Enter');
        await reminder.waitFor({ state: 'hidden' });
        const reloaded = page.waitForResponse(
          (response) =>
            response.url().endsWith('/ui/api/onboarding/status') &&
            response.ok(),
        );
        await page.reload();
        await reloaded;
        await reminder.waitFor({ state: 'hidden' });

        const otherPage = await second.newPage();
        await signIn(otherPage);
        const otherReminder = otherPage.getByRole('region', {
          name: 'Finish employee setup',
          exact: true,
        });
        await otherReminder.waitFor();
        await inspectReminder(otherPage, otherReminder, 'reminder-phone.png');
        const status =
          await otherPage.evaluate<OnboardingStatusResponse>(`(async () => {
          const { onboardingApi } = await import('/ui/src/features/onboarding/api.ts');
          const checked = await onboardingApi.checkModel({
            providerId: 'anthropic', authMode: 'api_key', modelAlias: 'sonnet', agentHarness: 'auto',
            credentialPayload: { apiKey: 'sk-ant-onboarding-reminder-test' },
          }, { idempotencyKey: 'reminder-model-check' });
          if (checked.status !== 'pass') throw new Error('Model access did not pass.');
          await onboardingApi.setup({
            name: 'Alex', jobTitle: 'Support', rolePrompt: 'Help the team.',
            providerId: 'anthropic', authMode: 'api_key', modelAlias: 'sonnet', agentHarness: 'auto',
          }, { idempotencyKey: 'reminder-setup' });
          return onboardingApi.status();
        })()`);
        expect(status.step).toBe('workspace');
        expect(status.setup?.id).toBeTruthy();

        // A dismissal before any setup exists must not hide a newly saved setup.
        await page.reload();
        await reminder.waitFor();
        const resume = reminder.getByRole('link', {
          name: 'Resume setup',
          exact: true,
        });
        await expectKeyboardFocus(resume);
        await page.keyboard.press('Enter');
        await page.waitForURL(`${origin}/ui/onboarding`);
        await page
          .getByRole('heading', { name: 'Connect Workspace', exact: true })
          .waitFor();

        // A transport failure is real browser failure, never a fabricated success.
        const statusPath = '**/ui/api/onboarding/status';
        await page.route(statusPath, (route) => route.abort('failed'));
        await page.goto(`${origin}/ui/overview`);
        await reminder
          .getByText(
            'Setup status could not load. Retry to check your saved progress.',
            { exact: true },
          )
          .waitFor();
        await page.unroute(statusPath);
        const retry = reminder.getByRole('button', {
          name: 'Retry',
          exact: true,
        });
        await expectKeyboardFocus(retry);
        await expectReadableText(reminder.getByRole('alert'));
        await expectReadableText(retry);
        await page.screenshot({
          path: path.resolve('.tmp/reminder-status-failure.png'),
        });
        await page.keyboard.press('Enter');
        await reminder
          .getByRole('link', { name: 'Resume setup', exact: true })
          .waitFor();

        // Browsers may deny reads or writes separately. Neither denial dismisses.
        await otherPage.addInitScript(() => {
          Storage.prototype.setItem = () => {
            throw new DOMException('Storage unavailable', 'SecurityError');
          };
        });
        await otherPage.reload();
        await otherReminder.waitFor();
        await otherReminder
          .getByRole('button', { name: 'Dismiss setup reminder', exact: true })
          .click();
        // Let the click's React update paint before checking that a denied write
        // did not hide the reminder just for this document.
        await otherPage.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            ),
        );
        expect(await otherReminder.isVisible()).toBe(true);
        await otherPage.addInitScript(() => {
          Storage.prototype.getItem = () => {
            throw new DOMException('Storage unavailable', 'SecurityError');
          };
        });
        await otherPage.goto(`${origin}/ui/overview`);
        await otherReminder.waitFor();

        expect(await reminder.isVisible()).toBe(true);
        expect(await otherReminder.isVisible()).toBe(true);
        await seedCompletedSetup(status);
        for (const browserPage of [page, otherPage]) {
          const completedStatus = browserPage.waitForResponse(
            (response) =>
              response.url().endsWith('/ui/api/onboarding/status') &&
              response.ok(),
          );
          await browserPage.reload();
          expect(await (await completedStatus).json()).toMatchObject({
            step: 'complete',
            setup: { id: status.setup?.id, completedAt: expect.any(String) },
            verification: { status: 'completed', projectionStatus: 'applied' },
          });
          await browserPage
            .getByRole('region', { name: 'Finish employee setup', exact: true })
            .waitFor({ state: 'hidden' });
        }
      } finally {
        await first.close();
        await second.close();
      }
    }, 60_000);
  },
);
