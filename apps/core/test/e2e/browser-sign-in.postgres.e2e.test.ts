// Fix: the-sign-in-screens-use-the-old-gold-acc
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

import { checkScreen } from '../../../../.forge/design/render-check.mjs';

describe('Browser sign-in (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  let api: Awaited<ReturnType<typeof startTestControlServer>>;
  let web: ViteDevServer;
  let browser: Browser;
  let page: Page;
  let origin: string;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'browser_sign_in',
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
      token: 'browser-sign-in',
      appId: 'default',
      scopes: ['memory:read'],
    });
    vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
    web = await createServer({
      configFile: path.resolve('apps/web/vite.config.ts'),
      root: path.resolve('apps/web'),
      // Replay mount effects through React while keeping the real router and server.
      plugins: [
        {
          name: 'strict-mode-entry',
          enforce: 'pre',
          transform(code, id) {
            if (!id.endsWith('/src/main.tsx')) return;
            if (!code.includes('<App />'))
              throw new Error('Cannot wrap the app in StrictMode');
            return (
              "import { StrictMode } from 'react';\n" +
              code.replace('<App />', '<StrictMode><App /></StrictMode>')
            );
          },
        },
      ],
      server: { host: '127.0.0.1', port, strictPort: true },
    });
    await web.listen();
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(5_000);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await api?.close();
    await runtime?.cleanup();
    vi.unstubAllEnvs();
  }, 60_000);

  it('shows the Google label and green accents on both screens in both themes', async () => {
    for (const [route, label] of [
      ['sign-in', 'CONSOLE ACCESS'],
      ['local', 'AUTHORIZE BROWSER'],
    ] as const) {
      await checkScreen(page, {
        name: 'auth-' + route,
        path: origin + '/ui/auth/' + route,
      });
      for (const [colorScheme, green] of [
        ['light', 'rgb(28, 92, 70)'],
        ['dark', 'rgb(95, 174, 140)'],
      ] as const) {
        await page.emulateMedia({ colorScheme });
        await expect
          .poll(() =>
            page
              .getByText(label, { exact: true })
              .evaluate((element) => getComputedStyle(element).color),
          )
          .toBe(green);
        if (route === 'sign-in') {
          const button = page.getByRole('button', {
            name: 'Sign in with Google',
          });
          expect(await button.innerText()).toBe('Sign in with Google');
        } else {
          await page
            .getByText(/link has expired.*gantry ui authorize/)
            .waitFor();
        }
      }
    }
  }, 60000);

  it('authorizes a ten-minute link once without showing expiry when effects repeat', async () => {
    const { createLocalAuthorizationUrl } =
      await import('@core/control/server/routes/browser-auth.js');
    const link = await createLocalAuthorizationUrl({ canonicalOrigin: origin });
    const { localAuthorizationCodesPostgres } =
      await import('@core/adapters/storage/postgres/schema/authentication.js');
    const [code] = await runtime.service.db
      .select()
      .from(localAuthorizationCodesPostgres);
    expect(Date.parse(code.expiresAt) - Date.parse(code.createdAt)).toBe(
      10 * 60 * 1000,
    );
    await page.goto('about:blank');
    let requests = 0;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const endpoint = '**/auth/local/authorize';
    await page.route(endpoint, async (route) => {
      requests++;
      await pending;
      await route.continue();
    });
    try {
      await Promise.all([page.waitForRequest(endpoint), page.goto(link)]);
      expect(new URL(page.url()).hash).toBe('');
      // Observe the painted state after React has replayed the effect.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
      );
      expect(await page.getByRole('main').innerText()).toContain(
        'Authorizing this browser…',
      );
      release();
      await page.waitForURL(origin + '/ui');
      expect(requests).toBe(1);
    } finally {
      release();
      await page.unroute(endpoint);
    }
  }, 60000);
});
