import path from 'node:path';

import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createPostgresIntegrationRuntime,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';

// One browser owner for item 9: both framework error owners must offer the same
// safe recovery. Faults are added by Vite only; the shipped app has no test seam.
const databaseDescribe = process.env.GANTRY_TEST_DATABASE_URL?.trim()
  ? describe
  : describe.skip;

databaseDescribe('web error recovery (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  let api: Awaited<ReturnType<typeof startTestControlServer>>;
  let web: ViteDevServer;
  let browser: Browser;
  let page: Page;
  let origin: string;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'web_error_recovery',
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
      token: 'web-error-recovery-test',
      appId: 'default',
      scopes: ['memory:read'],
    });
    vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
    web = await createServer({
      configFile: path.resolve('apps/web/vite.config.ts'),
      root: path.resolve('apps/web'),
      plugins: [
        {
          name: 'browser-render-fault',
          enforce: 'pre',
          transform(source, id) {
            const file = id.split('?')[0].replaceAll('\\', '/');
            const fault = file.endsWith('/preferences-route.tsx')
              ? ['route', 'export function PreferencesRoute() {']
              : file.endsWith('/preferences-provider.tsx')
                ? [
                    'app',
                    'export function PreferencesProvider({ children }: { children: ReactNode }) {',
                  ]
                : undefined;
            if (!fault) return;
            if (!source.includes(fault[1])) {
              throw new Error(
                'The browser fault must run inside its render component.',
              );
            }
            return source.replace(
              fault[1],
              `${fault[1]}
            if (sessionStorage.getItem('recovery-fault') === '${fault[0]}') {
              const error = new Error('SECRET_SENTINEL raw upstream body <html>PRIVATE_BODY</html>');
              error.stack = 'STACK_SENTINEL at private-provider.ts:42';
              throw error;
            }
          `,
            );
          },
        },
      ],
      server: { host: '127.0.0.1', port, strictPort: true },
    });
    await web.listen();
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    const { createLocalAuthorizationUrl } =
      await import('@core/control/server/routes/browser-auth.js');
    await page.goto(
      await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
    );
    await page.waitForURL(`${origin}/ui`);
    await page.goto(`${origin}/ui/profile`);
    await page.getByRole('heading', { name: 'Profile', exact: true }).waitFor();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await api?.close();
    await runtime?.cleanup();
    vi.unstubAllEnvs();
  }, 60_000);

  it('replaces routed and app render failures with safe keyboard-accessible Retry and Reload', async () => {
    for (const [owner, theme, reducedMotion, width] of [
      ['route', 'light', 'no-preference', 1280],
      ['route', 'dark', 'reduce', 375],
      ['app', 'dark', 'reduce', 375],
    ] as const) {
      await page.setViewportSize({ width, height: 812 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion });
      // Use the real preferences controls before failing so the recovery keeps
      // the same browser appearance as the page the administrator was using.
      await page
        .getByRole('radio', {
          name: theme === 'light' ? 'Light' : 'Dark',
          exact: true,
        })
        .click();
      await page.evaluate(
        (fault) => sessionStorage.setItem('recovery-fault', fault),
        owner,
      );
      await page.reload();
      await page
        .getByRole('heading', { name: 'Something went wrong', exact: true })
        .waitFor();
      expect(
        await page
          .getByText(
            'Gantry could not display this page. Retry, or reload the page if the problem continues.',
            { exact: true },
          )
          .isVisible(),
      ).toBe(true);
      const pageText = await page.locator('body').textContent();
      for (const detail of [
        'SECRET_SENTINEL',
        'PRIVATE_BODY',
        'STACK_SENTINEL',
        'private-provider.ts',
        'raw upstream body',
      ]) {
        expect(pageText).not.toContain(detail);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      const retry = page.getByRole('button', { name: 'Retry', exact: true });
      const reload = page.getByRole('button', { name: 'Reload', exact: true });
      await retry.focus();
      expect(
        await retry.evaluate((element) => element === document.activeElement),
      ).toBe(true);
      await page.keyboard.press('Tab');
      expect(
        await reload.evaluate((element) => element === document.activeElement),
      ).toBe(true);
      await page.keyboard.press('Shift+Tab');
      expect(
        await retry.evaluate((element) => element === document.activeElement),
      ).toBe(true);
      expect(
        await retry.evaluate((element) => getComputedStyle(element).boxShadow),
      ).not.toBe('none');
      const screenshot = `recovery-${owner}-${theme}.png`;
      await page.screenshot({
        path: path.join(runtime.artifactRoot, screenshot),
        fullPage: true,
      });
      await page.evaluate(() => {
        sessionStorage.removeItem('recovery-fault');
        document.documentElement.dataset.recoveryDocument = 'same-document';
      });
      await page.keyboard.press('Enter');
      await page
        .getByRole('heading', { name: 'Profile', exact: true })
        .waitFor();
      expect(page.url()).toBe(`${origin}/ui/profile`);
      expect(
        await page.evaluate(
          () => document.documentElement.dataset.recoveryDocument,
        ),
      ).toBe('same-document');

      await page.evaluate(
        (fault) => sessionStorage.setItem('recovery-fault', fault),
        owner,
      );
      await page.reload();
      await page
        .getByRole('heading', { name: 'Something went wrong', exact: true })
        .waitFor();
      await page.evaluate(() => {
        sessionStorage.removeItem('recovery-fault');
        document.documentElement.dataset.recoveryDocument = 'old-document';
      });
      await reload.focus();
      await Promise.all([
        page.waitForEvent(
          'framenavigated',
          (frame) => frame === page.mainFrame(),
        ),
        page.keyboard.press('Enter'),
      ]);
      await page
        .getByRole('heading', { name: 'Profile', exact: true })
        .waitFor();
      expect(page.url()).toBe(`${origin}/ui/profile`);
      expect(
        await page.evaluate(
          () => document.documentElement.dataset.recoveryDocument,
        ),
      ).toBeUndefined();
    }
  }, 60_000);
});
