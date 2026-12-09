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
// Completion proof is missing until the workspace and verification routes stop
// returning 501 and expose the real Slack verification/completion flow.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding Console reminder (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let origin: string;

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
      browser = await chromium.launch({ channel: 'chrome', headless: true });
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it('keeps dismissal in one browser, shows new saved setup, resumes it and retries unavailable status or storage', async () => {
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
      } finally {
        await first.close();
        await second.close();
      }
    }, 60_000);
  },
);
