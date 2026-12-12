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

// reason: The Console needs an isolated Postgres schema for local sign-in.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Connection popup (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let origin: string;

    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'connection_popup',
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
        token: 'popup-test',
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
      await page.goto(`${origin}/ui/diagnostics`);
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it('stays fixed inside the bottom-right corner without changing page height on desktop and phone', async () => {
      const run = page.getByRole('button', { name: 'Run checks' });
      const popup = page
        .getByRole('alert')
        .filter({ hasText: 'Connect Gantry to continue' });
      const close = popup.getByRole('button', { name: 'Close' });
      const pageHeight = () =>
        page.evaluate(() => document.documentElement.scrollHeight);

      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 375, height: 812 },
      ]) {
        await page.setViewportSize(viewport);
        await run.focus();
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        const before = await pageHeight();
        await page.keyboard.press('Enter');
        await close.waitFor();
        const box = await popup.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return {
            position: getComputedStyle(element).position,
            left: rect.left,
            top: rect.top,
            right: window.innerWidth - rect.right,
            bottom: window.innerHeight - rect.bottom,
          };
        });
        expect(box.position).toBe('fixed');
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.top).toBeGreaterThanOrEqual(0);
        for (const inset of [box.right, box.bottom]) {
          expect(inset).toBeGreaterThanOrEqual(0);
          expect(inset).toBeLessThanOrEqual(24);
        }
        expect(await pageHeight()).toBe(before);
        await close.press('Enter');
        await popup.waitFor({ state: 'hidden' });
      }
    });
  },
);
