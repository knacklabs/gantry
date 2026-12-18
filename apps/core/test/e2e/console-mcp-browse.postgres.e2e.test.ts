import { randomBytes } from 'node:crypto';
import path from 'node:path';

import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console MCP browsing (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let origin: string;

    beforeAll(async () => {
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_mcp_browse',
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

      const { getDefaultRuntimeApp } =
        await import('@core/app/bootstrap/runtime-app.js');
      api = await startTestControlServer({
        token: 'console-mcp-browse-test',
        appId: 'default',
        scopes: ['mcp:read'],
        runtimeApp: getDefaultRuntimeApp(),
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
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it('item 5 finds MCP servers, restores dialog tabs from a link, and manages the reviewed source', async () => {
      const csrf = (await page.context().cookies()).find(
        (cookie) => cookie.name === 'gantry_csrf',
      )?.value;
      if (!csrf)
        throw new Error('The Console sign-in did not set a CSRF cookie.');
      const apiPath = `${origin}/ui/api/mcp-servers`;
      const headers = { origin, 'x-csrf-token': csrf };

      async function connect(name: string, transport: 'http' | 'sse') {
        const response = await page.request.post(apiPath, {
          headers,
          data: {
            name,
            transport,
            config: { transport, url: 'https://1.1.1.1/mcp' },
          },
        });
        expect(response.status(), await response.text()).toBe(201);
        return ((await response.json()) as { server: { id: string } }).server
          .id;
      }

      const cedar = await connect('cedar', 'http');
      const birch = await connect('birch', 'sse');
      const disabled = await page.request.post(
        `${apiPath}/${encodeURIComponent(birch)}/disable`,
        { headers, data: {} },
      );
      expect(disabled.ok(), await disabled.text()).toBe(true);

      const listUrl = `${origin}/ui/mcp-servers`;
      await page.goto(listUrl);
      const cedarLink = page.getByRole('link', { name: 'Manage cedar' });
      const birchLink = page.getByRole('link', { name: 'Manage birch' });
      await cedarLink.waitFor();
      await birchLink.waitFor();

      const search = page.getByRole('textbox', { name: 'Search servers' });
      await search.fill('  SSE  ');
      await cedarLink.waitFor({ state: 'hidden' });
      await birchLink.waitFor();
      await search.clear();
      await cedarLink.waitFor();

      const status = page.getByRole('combobox', { name: 'Status' });
      await status.click();
      await page.getByRole('option', { name: 'Disabled', exact: true }).click();
      await cedarLink.waitFor({ state: 'hidden' });
      await birchLink.waitFor();
      await status.click();
      await page.getByRole('option', { name: 'Active', exact: true }).click();
      await birchLink.waitFor({ state: 'hidden' });

      await cedarLink.focus();
      await cedarLink.press('Enter');
      const detail = page.getByRole('dialog', { name: 'cedar', exact: true });
      await detail
        .getByRole('tab', { name: 'Overview', selected: true })
        .waitFor();
      expect(new URL(page.url()).searchParams.get('server')).toBe(cedar);

      await detail.getByRole('tab', { name: 'Overview' }).press('ArrowRight');
      await detail
        .getByRole('tab', { name: /AI employees/, selected: true })
        .waitFor();
      expect(new URL(page.url()).searchParams.get('tab')).toBe('agents');
      await page.reload();
      await detail
        .getByRole('tabpanel', { name: /AI employees/ })
        .getByText('No AI employees are attached to this MCP server.')
        .waitFor();

      await page.keyboard.press('Escape');
      await detail.waitFor({ state: 'hidden' });
      expect(new URL(page.url()).searchParams.has('server')).toBe(false);
      expect(new URL(page.url()).searchParams.has('tab')).toBe(false);
      await expect
        .poll(() =>
          cedarLink.evaluate((link) => document.activeElement === link),
        )
        .toBe(true);
      await birchLink.waitFor({ state: 'hidden' });

      await cedarLink.click();
      await detail
        .getByRole('button', { name: 'Validate configuration' })
        .click();
      await detail.getByText(/Configuration is valid/).waitFor();

      await detail.getByRole('button', { name: 'Disable server' }).click();
      await page
        .getByRole('alertdialog', { name: 'Disable MCP server?' })
        .getByRole('button', { name: 'Disable server' })
        .click();
      await detail.getByText('Disabled', { exact: true }).waitFor();
      await page.reload();
      await detail
        .getByRole('button', { name: 'Revalidate & reconnect' })
        .click();
      await page
        .getByRole('alertdialog', { name: 'Revalidate and reconnect?' })
        .getByRole('button', { name: 'Reconnect source' })
        .click();
      await detail.getByText('Active', { exact: true }).waitFor();

      await detail
        .getByRole('button', { name: 'Replace configuration' })
        .click();
      const replacement = page.getByRole('dialog', {
        name: 'Replace MCP configuration',
      });
      await replacement
        .getByRole('textbox', { name: 'Source name' })
        .fill('maple');
      await replacement.getByRole('button', { name: 'Connect server' }).click();
      await page.getByText(/Replacement connected/).waitFor();
      await page.getByRole('link', { name: 'Manage maple' }).waitFor();
      await cedarLink.click();
      await detail.getByText('Active', { exact: true }).waitFor();

      await checkScreen(page, { name: 'console-mcp-servers', path: listUrl });
      await checkScreen(page, {
        name: 'console-mcp-server-overview',
        path: `${listUrl}?server=${encodeURIComponent(cedar)}&tab=overview`,
      });
    }, 60_000);
  },
);
