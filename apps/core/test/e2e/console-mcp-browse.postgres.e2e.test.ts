import { randomBytes } from 'node:crypto';
import path from 'node:path';

import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import {
  startMcpTestServer,
  type McpTestServer,
} from '../agent-e2e/fixtures/mcp-test-server.js';
import { waitForToast } from '../harness/console-toasts.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import { pageScrollAfterRender, scrollPageTo } from './support/page-scroll.js';

const screens = path.resolve('.forge/screens');

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console MCP browsing (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let fixture: McpTestServer;
    let origin: string;

    beforeAll(async () => {
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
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
      fixture = await startMcpTestServer();

      browser = await chromium.launch({ headless: true });
      page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.setDefaultTimeout(5_000);
      const { createLocalAuthorizationUrl } =
        await import('@core/control/server/routes/browser-auth.js');
      await page.goto(
        await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
      );
      await page.waitForURL((url) => !url.pathname.includes('/auth/'));
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await fixture?.stop();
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

      async function connect(
        name: string,
        transport: 'http' | 'sse',
        url = 'https://1.1.1.1/mcp',
      ) {
        const response = await page.request.post(apiPath, {
          headers,
          data: { name, transport, config: { transport, url } },
        });
        expect(response.status(), await response.text()).toBe(201);
        return ((await response.json()) as { server: { id: string } }).server
          .id;
      }

      // Validate refuses a loopback address, so cedar keeps a public one. Its
      // private parameter keeps Duplicate from listing it; the owner types the
      // local fixture's address there instead, so no step leaves the machine.
      const cedar = await connect(
        'cedar',
        'http',
        'https://1.1.1.1/mcp?region=eu',
      );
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

      // Switching tabs keeps the reader where they scrolled to.
      await page.setViewportSize({ width: 1440, height: 300 });
      await scrollPageTo(page, 100);
      await detail.getByRole('tab', { name: 'Overview' }).click();
      await page.waitForURL(
        (url) => url.searchParams.get('tab') === 'overview',
      );
      expect(await pageScrollAfterRender(page)).toBe(100);
      await page.setViewportSize({ width: 1440, height: 900 });
      await detail.getByRole('tab', { name: /AI employees/ }).click();
      await page.waitForURL((url) => url.searchParams.get('tab') === 'agents');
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
      await waitForToast(page, /Configuration is valid/, 'success');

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

      // The old Replace flow is gone: Duplicate is the only way to copy.
      expect(
        await detail
          .getByRole('button', { name: /Replace configuration|Disable old/ })
          .count(),
      ).toBe(0);
      await detail.getByRole('button', { name: 'Duplicate' }).click();
      const duplicate = page.getByRole('dialog', {
        name: 'Duplicate MCP server',
      });
      const copyName = duplicate.getByRole('textbox', { name: 'Source name' });
      expect(await copyName.inputValue()).toBe('cedar-copy');
      await page.screenshot({
        path: path.join(screens, 'mcp-duplicate-dialog.png'),
      });
      await copyName.fill('maple');
      await duplicate
        .getByRole('textbox', { name: 'Server URL' })
        .fill(fixture.url);
      await duplicate.getByRole('checkbox', { name: 'get-sum' }).waitFor();
      await duplicate.getByRole('button', { name: 'Connect server' }).click();
      // A duplicate goes on to the attach step, like a new connect.
      const attach = page.getByRole('dialog', { name: 'Attach AI employees' });
      await attach.waitFor();
      await page.keyboard.press('Escape');
      await attach.waitFor({ state: 'hidden' });
      await waitForToast(page, 'maple connected', 'success');
      expect(
        await page.locator('main').getByText('maple connected').count(),
      ).toBe(0);
      await page.getByRole('link', { name: 'Manage maple' }).waitFor();
      expect(
        await page.getByRole('link', { name: /Manage cedar/ }).count(),
      ).toBe(1);
      expect(
        await page.getByRole('link', { name: /replacement/ }).count(),
      ).toBe(0);

      // A disabled server hides Edit and says how to change its tools.
      await status.click();
      await page.getByRole('option', { name: 'Disabled', exact: true }).click();
      await birchLink.click();
      const birchDetail = page.getByRole('dialog', {
        name: 'birch',
        exact: true,
      });
      await birchDetail.getByRole('button', { name: 'Duplicate' }).waitFor();
      await birchDetail
        .getByText('Turn the server back on to change its tools.')
        .waitFor();
      await page.screenshot({
        path: path.join(screens, 'mcp-disabled-server-tools-note.png'),
      });
      expect(
        await birchDetail
          .getByRole('region', { name: 'Allowed tools' })
          .getByRole('button', { name: 'Edit' })
          .count(),
      ).toBe(0);
      await page.keyboard.press('Escape');
      await birchDetail.waitFor({ state: 'hidden' });

      await checkScreen(page, { name: 'console-mcp-servers', path: listUrl });
      await checkScreen(page, {
        name: 'console-mcp-server-overview',
        path: `${listUrl}?server=${encodeURIComponent(cedar)}&tab=overview`,
      });
    }, 60_000);
  },
);
