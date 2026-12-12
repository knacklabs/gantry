import path from 'node:path';

import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console shell (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let origin: string;

    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_shell',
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
        token: 'console-shell-test',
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
      page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.setDefaultTimeout(5_000);
      const { createLocalAuthorizationUrl } =
        await import('@core/control/server/routes/browser-auth.js');
      await page.goto(
        await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
      );
      await page.waitForURL(`${origin}/ui`);
      await page.goto(`${origin}/ui/overview`);
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it('item 1 shows grouped navigation, collapse, full screen and theme changes', async () => {
      const sidebar = page.getByRole('complementary', {
        name: 'Primary navigation',
      });
      await sidebar.waitFor();

      await expect
        .poll(() =>
          sidebar
            .locator('nav')
            .evaluateAll((groups) =>
              groups
                .map((group) => group.getAttribute('aria-label'))
                .filter((label) => label !== 'Account'),
            ),
        )
        .toEqual(['Today', 'Employees', 'Workspace', 'Runtime']);

      const navigation = [
        ['Today', ['Overview', 'Waiting on you', 'Conversations']],
        ['Employees', ['Roster', 'Skills']],
        ['Workspace', ['People', 'Model providers', 'Tools']],
        ['Runtime', ['Jobs', 'Diagnostics', 'Models', 'Guardrails']],
        ['Account', ['Profile', 'Authentication & Access']],
      ] as const;
      for (const [groupName, labels] of navigation) {
        const group = sidebar.getByRole('navigation', { name: groupName });
        await expect
          .poll(async () => {
            const linkTexts = await group.getByRole('link').allInnerTexts();
            return linkTexts.map((text) => text.replace(/\s*\d+\s*$/, ''));
          })
          .toEqual(labels);
      }
      const account = sidebar.getByRole('navigation', { name: 'Account' });

      const header = page.getByRole('banner');
      await expect
        .poll(() =>
          header.evaluate((element) =>
            Math.round(element.getBoundingClientRect().height),
          ),
        )
        .toBe(52);
      await expect
        .poll(() =>
          sidebar.evaluate((element) =>
            Math.round(element.getBoundingClientRect().width),
          ),
        )
        .toBe(232);

      const runtimeStatus = page.getByLabel(/Runtime connection:/);
      await runtimeStatus.waitFor();
      expect(
        await runtimeStatus.evaluate((element) =>
          Boolean(element.closest('.sr-only')),
        ),
      ).toBe(true);
      expect(await runtimeStatus.getAttribute('aria-live')).toBe('polite');

      await page.getByRole('button', { name: 'Collapse navigation' }).click();
      await expect
        .poll(() =>
          sidebar.evaluate((element) =>
            Math.round(element.getBoundingClientRect().width),
          ),
        )
        .toBe(58);
      const collapsedLink = sidebar.getByRole('link', {
        name: 'Waiting on you',
        exact: true,
      });
      await collapsedLink.focus();
      const tooltip = page.getByRole('tooltip');
      await tooltip.waitFor();
      await expect
        .poll(() =>
          tooltip.getByText('Waiting on you', { exact: true }).isVisible(),
        )
        .toBe(true);

      await page.getByRole('button', { name: 'Expand navigation' }).click();
      await expect
        .poll(() =>
          sidebar.evaluate((element) =>
            Math.round(element.getBoundingClientRect().width),
          ),
        )
        .toBe(232);

      await page.getByRole('button', { name: 'Enter full screen' }).click();
      await expect
        .poll(() =>
          page.evaluate(
            () => document.fullscreenElement === document.documentElement,
          ),
        )
        .toBe(true);
      await page.getByRole('button', { name: 'Exit full screen' }).click();
      await expect
        .poll(() => page.evaluate(() => !document.fullscreenElement))
        .toBe(true);

      await account.getByRole('link', { name: 'Profile', exact: true }).click();
      await page.waitForURL((url) => url.pathname === '/ui/profile');
      await page
        .getByRole('heading', { name: 'Profile', exact: true })
        .waitFor();

      await checkScreen(page, {
        name: 'console-shell',
        path: `${origin}/ui/overview`,
      });

      const theme = await page.locator('html').getAttribute('data-theme');
      const nextTheme = theme === 'dark' ? 'light' : 'dark';
      await page
        .getByRole('button', { name: `Switch to ${nextTheme} theme` })
        .click();
      await expect
        .poll(() => page.locator('html').getAttribute('data-theme'))
        .toBe(nextTheme);
    });

    it('item 1 keeps routes that leave the menu available by URL', async () => {
      const routes = [
        ['/chat', 'Chat'],
        ['/memory', 'What I remember'],
        ['/channel-accounts', 'Channel accounts'],
        ['/runtime/memory', 'Memory engine'],
        ['/runtime/capacity', 'Capacity'],
        ['/activity', 'Activity'],
        ['/workflows', 'Workflows'],
        ['/workflows/external', 'External systems'],
      ] as const;

      for (const [route, heading] of routes) {
        await page.goto(`${origin}/ui${route}`);
        await page
          .getByRole('heading', { name: heading, exact: true })
          .waitFor();
        expect(new URL(page.url()).pathname).toBe(`/ui${route}`);
      }
    });
  },
);
