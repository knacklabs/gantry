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

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import type {
  OnboardingSetupResponse,
  OnboardingStatusResponse,
} from '@core/control/server/routes/browser-onboarding-contract.js';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';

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
    throw new Error('Expected a painted page background.');
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
}

// W4 owns resuming server-authorized progress and read-only navigation. Screen
// forms and their complete Slack flow belong to the subsequent screen tasks.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding saved progress (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let origin: string;
    const moduleUrl = '/ui/src/features/onboarding/api.ts';

    beforeAll(async () => {
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'onboarding_controller',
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
        token: 'onboarding-controller-test',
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
      page = await browser.newPage({ viewport: { width: 1280, height: 812 } });
      page.setDefaultTimeout(5_000);
      const { createLocalAuthorizationUrl } =
        await import('@core/control/server/routes/browser-auth.js');
      await page.goto(
        await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
      );
      await page.waitForURL(`${origin}/ui`);
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it('resumes the last valid step without navigation writes and recovers safely from load failures', async () => {
      const statusPath = '**/ui/api/onboarding/status';
      await page.route(statusPath, async (route) => {
        await route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'UPSTREAM_FAILURE',
              // Only the server's public message may appear, never its details.
              message: '   ',
              details: {
                cause: 'SECRET_SENTINEL raw provider failure',
                token: 'PRIVATE_TOKEN',
              },
            },
          }),
        });
      });
      try {
        await page.goto(`${origin}/ui/onboarding`);
        await page
          .getByRole('heading', { name: 'Setup could not load', exact: true })
          .waitFor();
        expect(await page.getByRole('alert').textContent()).toBe(
          'Onboarding could not load or save this request. Please retry.',
        );
        await expectReadableText(page.getByRole('alert'));
        expect(await page.locator('body').textContent()).not.toContain(
          'SECRET_SENTINEL',
        );
        expect(await page.locator('body').textContent()).not.toContain(
          'PRIVATE_TOKEN',
        );
      } finally {
        await page.unroute(statusPath);
      }
      const retry = page.getByRole('button', { name: 'Retry', exact: true });
      await retry.focus();
      expect(
        await retry.evaluate((element) => element === document.activeElement),
      ).toBe(true);
      expect(
        await retry.evaluate((element) => getComputedStyle(element).boxShadow),
      ).not.toBe('none');
      await page.keyboard.press('Enter');
      await page
        .getByRole('heading', {
          name: 'Create your first AI employee',
          exact: true,
        })
        .waitFor();

      await page.goto(`${origin}/ui/onboarding`);
      await page
        .getByRole('heading', {
          name: 'Create your first AI employee',
          exact: true,
        })
        .waitFor();
      // Exercise the shipped browser client against the running API. Current
      // preflight checks local credential projection; no model request is faked.
      // A browser expression keeps Vitest from rewriting dynamic import for SSR.
      const saved = await page.evaluate<{
        first: OnboardingSetupResponse;
        repeated: OnboardingSetupResponse;
        conflict: string;
        status: OnboardingStatusResponse;
      }>(`(async () => {
        const { onboardingApi } = await import(${JSON.stringify(moduleUrl)});
        const checked = await onboardingApi.checkModel(
          {
            providerId: 'anthropic',
            authMode: 'api_key',
            modelAlias: 'sonnet',
            agentHarness: 'auto',
            credentialPayload: { apiKey: 'sk-ant-onboarding-browser-test' },
          },
          { idempotencyKey: 'controller-model-check' },
        );
        if (checked.status !== 'pass')
          throw new Error('Model access did not pass.');
        const choices = {
          name: 'Alex',
          jobTitle: 'Support',
          rolePrompt: 'Help the team.',
          providerId: 'anthropic',
          authMode: 'api_key',
          modelAlias: 'sonnet',
          agentHarness: 'auto',
        };
        const first = await onboardingApi.setup(choices, {
          idempotencyKey: 'controller-first-save',
        });
        const repeated = await onboardingApi.setup(choices, {
          idempotencyKey: 'controller-first-save',
        });
        let conflict;
        try {
          await onboardingApi.setup(
            { ...choices, name: 'Different employee' },
            {
              idempotencyKey: 'controller-first-save',
            },
          );
        } catch (error) {
          conflict = error instanceof Error ? error.message : '';
        }
        return {
          first,
          repeated,
          conflict,
          status: await onboardingApi.status(),
        };
      })()`);
      expect(saved.first).toEqual(saved.repeated);
      expect(saved.conflict).toBe(
        'Setup changed or this request key was already used. Reload and retry.',
      );
      expect(saved.status.step).toBe('workspace');
      expect(saved.status.agent?.name).toBe('Alex');

      // Returning from another tab fires visibilitychange in the visible window.
      async function refocus() {
        const response = page.waitForResponse(statusPath);
        await page.evaluate(() =>
          window.dispatchEvent(new Event('visibilitychange')),
        );
        const progress: OnboardingStatusResponse = await (
          await response
        ).json();
        expect(progress.step).toBe('workspace');
        return progress;
      }

      const writes: string[] = [];
      const recordWrite = (request: import('playwright-core').Request) => {
        if (
          request.url().includes('/ui/api/onboarding/') &&
          request.method() !== 'GET'
        )
          writes.push(request.url());
      };
      page.on('request', recordWrite);
      try {
        // Saved progress now resumes the working workspace form.
        await page.reload();
        await page
          .getByRole('heading', {
            name: 'Give Alex a place to work',
            exact: true,
          })
          .waitFor();
        await refocus();
        await page
          .getByRole('heading', { name: 'Give Alex a place to work' })
          .waitFor();
        await checkScreen(page, {
          name: 'onboarding-workspace',
          path: `${origin}/ui/onboarding`,
        });
        await page.screenshot({
          path: path.resolve('.tmp/onboarding-controller-desktop.png'),
        });
        const previous = page.getByRole('button', { name: /Create Employee/ });
        await previous.focus();
        await page.keyboard.press('Enter');
        await page
          .getByRole('heading', { name: 'Create Employee', exact: true })
          .waitFor();
        await page
          .getByRole('button', { name: 'Reload saved progress', exact: true })
          .click();
        await page
          .getByRole('heading', {
            name: 'Give Alex a place to work',
            exact: true,
          })
          .waitFor();
        await page.setViewportSize({ width: 375, height: 812 });
        await page.emulateMedia({
          colorScheme: 'dark',
          reducedMotion: 'reduce',
        });
        await page.reload();
        await page
          .getByRole('heading', {
            name: 'Give Alex a place to work',
            exact: true,
          })
          .waitFor();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: path.resolve('.tmp/onboarding-controller-phone.png'),
        });
        await expectReadableText(
          page.getByText(
            'Create a Slack app with everything preconfigured, then paste its two tokens here. Your employee will be ready for the channels you invite it to.',
            { exact: true },
          ),
        );
        const resumed =
          await page.evaluate<OnboardingStatusResponse>(`(async () => {
          const { onboardingApi } = await import(${JSON.stringify(moduleUrl)});
          return onboardingApi.status();
        })()`);
        expect(resumed.setup).toEqual(saved.status.setup);
        expect(writes).toEqual([]);
      } finally {
        page.off('request', recordWrite);
      }

      // Rechecking with a different key advances the version without changing
      // the saved step. A focus reload must not interrupt the earlier screen.
      await page.setViewportSize({ width: 820, height: 900 });
      await page.getByRole('button', { name: /Create Employee/ }).click();
      await page
        .getByLabel('Anthropic key', { exact: true })
        .fill('sk-ant-updated-test');
      await page
        .getByRole('button', { name: 'Validate configuration' })
        .click();
      await page
        .getByText('Configuration validated', { exact: true })
        .waitFor();
      const updated = await refocus();
      expect(updated.setup!.version).toBeGreaterThan(
        saved.status.setup!.version,
      );
      await page.getByRole('button', { name: 'Reload saved progress' }).click();
      await page
        .getByRole('heading', { name: 'Give Alex a place to work' })
        .waitFor();
    }, 60_000);
  },
);
