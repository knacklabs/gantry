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

import { checkTableScroll } from '../harness/console-table-scroll.js';
import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import { toasts, waitForToast } from '../harness/console-toasts.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console MCP attachments (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let runtimeApp: ReturnType<
      typeof import('@core/app/bootstrap/runtime-app.js').getDefaultRuntimeApp
    >;
    let web: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let origin: string;

    beforeAll(async () => {
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_mcp_attachments',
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
      runtimeApp = getDefaultRuntimeApp();
      api = await startTestControlServer({
        token: 'console-mcp-attachments-test',
        appId: 'default',
        scopes: ['mcp:read'],
        runtimeApp,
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
      await page.waitForURL((url) => !url.pathname.includes('/auth/'));
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtimeApp?.queue.shutdown(0);
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it('Server pages keep their context', async () => {
      const csrf = (await page.context().cookies()).find(
        (cookie) => cookie.name === 'gantry_csrf',
      )?.value;
      if (!csrf)
        throw new Error('The Console sign-in did not set a CSRF cookie.');
      const headers = { origin, 'x-csrf-token': csrf };
      const agentsPath = `${origin}/ui/api/agents`;
      const mcpPath = `${origin}/ui/api/mcp-servers`;

      async function createAgent(name: string) {
        const response = await page.request.post(agentsPath, {
          headers,
          data: { name },
        });
        expect(response.status(), await response.text()).toBe(201);
        return ((await response.json()) as { agent: { id: string } }).agent.id;
      }

      const attached = await createAgent('Cedar');
      const eligible = await createAgent('Maple');
      const unavailable = await createAgent('Willow');
      const disabled = await page.request.post(
        `${agentsPath}/${encodeURIComponent(unavailable)}/disable`,
        { headers, data: {} },
      );
      expect(disabled.ok(), await disabled.text()).toBe(true);

      const connected = await page.request.post(mcpPath, {
        headers,
        data: {
          name: 'research-tools',
          displayName: 'Research tools',
          transport: 'http',
          config: { transport: 'http', url: 'https://1.1.1.1/mcp' },
        },
      });
      expect(connected.status(), await connected.text()).toBe(201);
      const { server } = (await connected.json()) as { server: { id: string } };
      const serverId = encodeURIComponent(server.id);
      const attachmentPath = `${mcpPath}/${serverId}/agents`;
      const seeded = await page.request.put(attachmentPath, {
        headers,
        data: { agentIds: [attached] },
      });
      expect(seeded.ok(), await seeded.text()).toBe(true);

      const detailUrl = `${origin}/ui/mcp-servers?server=${serverId}&tab=agents`;
      const detail = page.getByRole('dialog', { name: 'Research tools' });
      const employees = detail.getByRole('tabpanel', { name: /AI employees/ });
      const attach = employees.getByRole('button', {
        name: 'Attach AI employees',
      });
      const picker = page.getByRole('dialog', { name: 'Attach AI employees' });
      const employeeRegion = picker.getByRole('region', {
        name: 'AI employees',
      });
      const row = (name: string) =>
        picker.getByRole('row').filter({ hasText: name });
      const checkbox = (name: string) =>
        row(name).getByRole('checkbox', { name: `Select ${name}` });

      async function checkPanel(
        panel: Locator,
        limit: number,
        action?: string,
      ) {
        for (const width of [320, 1440]) {
          await page.setViewportSize({
            width,
            height: width === 320 ? 640 : 900,
          });
          const box = await panel.evaluate(async (element) => {
            await document.fonts.ready;
            await Promise.all(
              element.getAnimations().map((animation) => animation.finished),
            );
            const rect = element.getBoundingClientRect();
            return {
              left: rect.left,
              right: rect.right,
              width: rect.width,
              radius: getComputedStyle(element).borderRadius,
              overflow: element.scrollWidth - element.clientWidth,
            };
          });
          expect(box.width).toBe(Math.min(width - 32, limit));
          expect(box.radius).toBe('11px');
          expect(box.overflow).toBeLessThanOrEqual(1);
          const title = await panel.getByRole('heading').first().boundingBox();
          // The shared inset is 1.25rem plus the panel border.
          expect(title!.x - box.left).toBeCloseTo(18.5);
          if (action) {
            const button = panel.getByRole('button', {
              name: action,
              exact: true,
            });
            await button.click({ trial: true });
            const end = await button.boundingBox();
            expect(box.right - end!.x - end!.width).toBeCloseTo(18.5);
          }
        }
      }

      // Use hosted browser error handling with the real local sign-in session.
      const sessionPath = `${origin}/ui/api/auth/session`;
      await page.route(sessionPath, async (route) => {
        const response = await route.fetch();
        const session = (await response.json()) as Record<string, unknown>;
        await route.fulfill({ response, json: { ...session, mode: 'hosted' } });
      });
      await page.goto(detailUrl);
      await employees.getByText('Cedar', { exact: true }).waitFor();
      await checkPanel(detail, 760);
      const employeePageGate = Promise.withResolvers<void>();
      await page.route(
        (url) => url.pathname.endsWith('/eligible-agents'),
        async (route) => {
          await employeePageGate.promise;
          await route.continue();
        },
        { times: 1 },
      );
      try {
        const [initialEmployeeRequest] = await Promise.all([
          page.waitForRequest((request) =>
            new URL(request.url()).pathname.endsWith('/eligible-agents'),
          ),
          attach.press('Enter'),
        ]);
        expect(
          new URL(initialEmployeeRequest.url()).searchParams.get('pageSize'),
        ).toBe('10');
        const loading = employeeRegion.getByRole('status', {
          name: 'Loading AI employees',
        });
        await loading.waitFor();
        expect(await loading.getAttribute('aria-busy')).toBe('true');
        await loading.locator('[data-slot="skeleton"]').first().waitFor();
        const rowsReserved = await employeeRegion.evaluate((node) => {
          const rowHeight = parseFloat(
            getComputedStyle(node).getPropertyValue('--table-row-height'),
          );
          const rem = parseFloat(
            getComputedStyle(document.documentElement).fontSize,
          );
          return node.clientHeight / (rowHeight * rem);
        });
        expect(rowsReserved).toBeGreaterThanOrEqual(10);
      } finally {
        employeePageGate.resolve();
      }
      await row('Cedar').getByText('Attached', { exact: true }).waitFor();
      await row('Maple').getByText('Eligible', { exact: true }).waitFor();
      await row('Willow')
        .getByText(/^Unavailable/)
        .waitFor();
      expect(await checkbox('Cedar').isDisabled()).toBe(true);
      expect(await checkbox('Willow').isDisabled()).toBe(true);
      expect(await checkbox('Maple').isEnabled()).toBe(true);

      const search = picker.getByRole('textbox', {
        name: 'Search AI employees',
      });
      await search.fill('Maple');
      await row('Cedar').waitFor({ state: 'hidden' });
      await checkbox('Maple').press('Space');
      await checkPanel(picker, 680, 'Attach 1 AI employee');

      await page.route(
        attachmentPath,
        async (route) => {
          await route.fulfill({
            status: 401,
            json: {
              error: {
                code: 'REAUTHENTICATION_REQUIRED',
                message: 'Sign in again to continue.',
              },
            },
          });
        },
        { times: 1 },
      );
      await picker
        .getByRole('button', { name: 'Attach 1 AI employee' })
        .click();
      const retry = picker.getByRole('button', { name: 'Retry', exact: true });
      await retry.waitFor();
      await picker
        .getByRole('alert')
        .filter({ hasText: 'Sign in again to continue.' })
        .waitFor();
      await row('Maple').getByText('Eligible', { exact: true }).waitFor();
      await page.unroute(sessionPath);

      await page.route(
        attachmentPath,
        async (route) => {
          const committed = await route.fetch();
          expect(committed.ok(), await committed.text()).toBe(true);
          expect(route.request().postDataJSON()).toEqual({
            agentIds: [eligible],
          });
          await route.abort('failed');
        },
        { times: 1 },
      );
      await retry.click();
      // The lost reply is confirmed by the picker's own recheck: one success
      // toast, no connection toast, and the picker closes by itself.
      await waitForToast(page, 'Added to 1 employee', 'success');
      expect(await toasts(page, "Can't reach Gantry").count()).toBe(0);
      await picker.waitFor({ state: 'hidden' });
      await expect
        .poll(() =>
          attach.evaluate((button) => document.activeElement === button),
        )
        .toBe(true);
      await employees.getByText('Maple', { exact: true }).waitFor();
      await page.reload();

      const maple = employees
        .getByRole('listitem')
        .filter({ hasText: 'Maple' });
      await maple.getByRole('button', { name: 'Detach' }).click();
      const confirm = page.getByRole('alertdialog', {
        name: 'Detach Research tools from Maple?',
      });
      await confirm.getByRole('button', { name: 'Cancel' }).waitFor();
      await checkPanel(confirm, 336, 'Detach source');
      await page.keyboard.press('Escape');
      await confirm.waitFor({ state: 'hidden' });
      await expect
        .poll(() =>
          maple
            .getByRole('button', { name: 'Detach' })
            .evaluate((button) => document.activeElement === button),
        )
        .toBe(true);
      await maple.getByRole('button', { name: 'Detach' }).click();
      await confirm.getByRole('button', { name: 'Detach source' }).click();
      await employees.getByText('Cedar', { exact: true }).waitFor();
      await maple.waitFor({ state: 'hidden' });
      await attach.click();
      await row('Maple').getByText('Eligible', { exact: true }).waitFor();
      await page.keyboard.press('Escape');

      await checkScreen(page, {
        name: 'console-mcp-server-ai-employees',
        path: detailUrl,
      });
      // The picker is a second dialog on the same URL.
      const pickerScreen = new Proxy(page, {
        get(target, key) {
          if (key === 'goto') {
            return async (url: string) => {
              const response = await page.goto(url);
              await attach.click();
              await row('Maple')
                .getByText('Eligible', { exact: true })
                .waitFor();
              return response;
            };
          }
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      await checkScreen(pickerScreen, {
        name: 'console-mcp-attach-ai-employees',
        path: detailUrl,
      });

      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      for (let index = 1; index <= 11; index++) {
        await createAgent('Paging employee ' + String(index).padStart(2, '0'));
      }
      await attach.click();
      const employeePager = page.getByRole('navigation', {
        name: 'AI employees pagination',
      });
      const first = checkbox('Paging employee 01');
      const last = checkbox('Paging employee 11');
      const nextPage = employeePager.getByRole('button', { name: 'Next page' });
      const previousPage = employeePager.getByRole('button', {
        name: 'Previous page',
      });
      await search.fill('Paging employee');
      await employeePager.getByText('Page 1 of 2 · 11 records').waitFor();
      const employeeSize = employeePager.getByRole('combobox', {
        name: 'Rows per page',
      });
      expect(await employeeSize.innerText()).toBe('10');
      expect(await previousPage.isDisabled()).toBe(true);
      await first.click();
      await nextPage.click();
      await employeePager.getByText('Page 2 of 2 · 11 records').waitFor();
      expect(await nextPage.isDisabled()).toBe(true);
      await last.click();
      await previousPage.click();
      expect(await first.isChecked()).toBe(true);
      await employeePager.getByRole('button', { name: 'Page 2' }).click();
      await employeePager.getByText('Page 2 of 2 · 11 records').waitFor();
      expect(await last.isChecked()).toBe(true);
      expect(await first.count()).toBe(0);

      const resizedRequest = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return (
          url.pathname.endsWith('/eligible-agents') &&
          url.searchParams.get('page') === '1' &&
          url.searchParams.get('pageSize') === '25'
        );
      });
      await employeeSize.click();
      await page.getByRole('option', { name: '25' }).click();
      await resizedRequest;
      await employeePager.getByText('Page 1 of 1 · 11 records').waitFor();
      expect(await previousPage.isDisabled()).toBe(true);
      expect(await nextPage.isDisabled()).toBe(true);
      expect(await first.isChecked()).toBe(true);
      expect(await last.isChecked()).toBe(true);

      await checkTableScroll(
        employeeRegion,
        employeePager,
        row('Paging employee 11'),
      );
      await search.fill('no matching employee');
      await employeeRegion.getByText('No matching AI employees.').waitFor();
      await picker
        .getByRole('button', { name: 'Attach 2 AI employees' })
        .waitFor();
      await search.fill('Paging employee');
      expect(await first.isChecked()).toBe(true);
      expect(await last.isChecked()).toBe(true);
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
    }, 60_000);
  },
);
