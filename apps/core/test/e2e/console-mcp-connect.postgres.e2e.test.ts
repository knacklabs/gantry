import { randomBytes } from 'node:crypto';
import path from 'node:path';

import {
  chromium,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import {
  startMcpTestServer,
  type McpTestServer,
} from '../agent-e2e/fixtures/mcp-test-server.js';
import { toasts, waitForToast } from '../harness/console-toasts.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const inventoryPath = '/ui/api/mcp-servers';
const employeeName = 'Release reviewer';

function dialogScreen(page: Page, open: Page['goto']): Page {
  return new Proxy(page, {
    get(target, key) {
      if (key === 'goto') return open;
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function checkWrappedActions(
  panel: Locator,
  first: Locator,
  second: Locator,
) {
  await first.click({ trial: true });
  await second.click({ trial: true });
  const bounds = await panel.boundingBox();
  const boxes = [];
  for (const action of [first, second]) {
    const box = await action.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        readable:
          button.scrollWidth <= button.clientWidth &&
          button.scrollHeight <= button.clientHeight,
      };
    });
    expect(box.readable).toBe(true);
    expect(box.left).toBeGreaterThanOrEqual(bounds!.x);
    expect(box.right).toBeLessThanOrEqual(bounds!.x + bounds!.width);
    expect(box.top).toBeGreaterThanOrEqual(bounds!.y);
    expect(box.bottom).toBeLessThanOrEqual(bounds!.y + bounds!.height);
    boxes.push(box);
  }
  expect(boxes[1].top).toBeGreaterThanOrEqual(boxes[0].bottom);
}

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console MCP connect (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let runtimeApp: ReturnType<
      typeof import('@core/app/bootstrap/runtime-app.js').getDefaultRuntimeApp
    >;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let fixture: McpTestServer;
    let session: Awaited<ReturnType<BrowserContext['storageState']>>;
    let origin: string;
    let employeeId: string;

    beforeAll(async () => {
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_mcp_connect',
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
        token: 'console-mcp-connect-test',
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
      fixture = await startMcpTestServer();
      browser = await chromium.launch({ headless: true });
      const setup = await browser.newPage();
      try {
        const { createLocalAuthorizationUrl } =
          await import('@core/control/server/routes/browser-auth.js');
        await setup.goto(
          await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
        );
        await setup.waitForURL((url) => !url.pathname.includes('/auth/'));
        const csrf = (await setup.context().cookies()).find(
          (cookie) => cookie.name === 'gantry_csrf',
        );
        expect(csrf, 'The Console sign-in sets a CSRF cookie').toBeDefined();
        const created = await setup.request.post(`${origin}/ui/api/agents`, {
          headers: { origin, 'x-csrf-token': csrf!.value },
          data: { name: employeeName },
        });
        expect(created.status(), await created.text()).toBe(201);
        employeeId = (await created.json()).agent.id;
        session = await setup.context().storageState();
      } finally {
        await setup.close();
      }
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await fixture?.stop();
      await web?.close();
      await api?.close();
      await runtimeApp?.queue.shutdown(0);
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it.each([
      { scenario: 'attach', sourceName: 'release-tools' },
      { scenario: 'refused', sourceName: 'review-tools' },
      { scenario: 'lost', sourceName: 'report-tools' },
      { scenario: 'skip', sourceName: 'lookup-tools' },
    ])(
      'item 5 keeps one connected server with the confirmed attachments ($scenario). Advanced fields scroll and footer actions work',
      async ({ scenario, sourceName }) => {
        const page = await browser.newPage({ storageState: session });
        page.setDefaultTimeout(8_000);
        try {
          const listUrl = `${origin}/ui/mcp-servers`;
          const connect = page.getByRole('button', {
            name: 'Connect MCP server',
          });
          const form = page.getByRole('dialog', { name: 'Connect MCP server' });
          const picker = page.getByRole('dialog', {
            name: 'Attach AI employees',
          });
          const row = picker.getByRole('row').filter({ hasText: employeeName });
          const search = picker.getByRole('textbox', {
            name: 'Search AI employees',
          });
          const attachmentRequests: string[][] = [];
          let connections = 0;
          page.on('request', (request) => {
            const pathname = new URL(request.url()).pathname;
            if (request.method() === 'POST' && pathname === inventoryPath) {
              connections++;
            }
            if (
              request.method() === 'PUT' &&
              pathname.startsWith(`${inventoryPath}/`) &&
              pathname.endsWith('/agents')
            ) {
              attachmentRequests.push(request.postDataJSON().agentIds);
            }
          });

          const openForm: Page['goto'] = async (url) => {
            const response = await page.goto(url);
            await connect.press('Enter');
            await form.waitFor();
            return response;
          };
          if (scenario === 'attach') {
            await checkScreen(dialogScreen(page, openForm), {
              name: 'console-mcp-connect',
              path: listUrl,
            });
            await page.setViewportSize({ width: 720, height: 420 });
            expect((await form.boundingBox())?.width).toBe(560);
            await form.getByText('Advanced', { exact: true }).click();
            await page.setViewportSize({ width: 230, height: 420 });
            const lastField = form.getByLabel(/Expected network destinations/);
            const pageTop = await page.evaluate(() => window.scrollY);
            await form.evaluate((panel) => panel.scrollTo(0, 0));
            await lastField.scrollIntoViewIfNeeded();
            expect(
              await form.evaluate((panel) => panel.scrollTop),
            ).toBeGreaterThan(0);
            await lastField.fill('api.example.com:443');
            const submit = form.getByRole('button', { name: 'Connect server' });
            const close = form
              .locator('form')
              .getByRole('button', { name: 'Close' });
            for (const action of [submit, close]) {
              await page.keyboard.press('Tab');
              expect(
                await action.evaluate(
                  (button) => document.activeElement === button,
                ),
              ).toBe(true);
            }
            await checkWrappedActions(form, submit, close);
            expect(await page.evaluate(() => window.scrollY)).toBe(pageTop);
            await page.keyboard.press('Enter');
            await form.waitFor({ state: 'hidden' });
            await page.setViewportSize({ width: 375, height: 520 });
            await connect.press('Enter');
          } else {
            await openForm(listUrl);
          }
          await form.getByLabel('Source name').fill(sourceName);
          await form.getByLabel('Server URL').fill(fixture.url);
          const echo = form.getByRole('checkbox', { name: 'echo' });
          await expect.poll(() => echo.isChecked()).toBe(true);
          if (scenario !== 'skip') await echo.click();
          const create = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              new URL(response.url()).pathname === inventoryPath,
          );
          await form.getByRole('button', { name: 'Connect server' }).click();
          const created = await create;
          expect(created.status(), await created.text()).toBe(201);
          const { server } = (await created.json()) as {
            server: { id: string };
          };
          await picker.waitFor();
          await form.waitFor({ state: 'hidden' });
          await expect
            .poll(() =>
              search.evaluate((input) => input === document.activeElement),
            )
            .toBe(true);
          await row.getByText('Eligible', { exact: true }).waitFor();
          if (scenario === 'attach') {
            // Step two is reachable only after the server has been created.
            await checkScreen(
              dialogScreen(page, async () => null),
              {
                name: 'console-mcp-connect-attach',
                path: listUrl,
              },
            );
          }

          if (scenario === 'skip') {
            await picker
              .getByText('Attaching grants access to echo, get-sum.')
              .waitFor();
            await page.keyboard.press('Escape');
          } else {
            await picker
              .getByText('Attaching grants access to get-sum.')
              .waitFor();
            const attachmentUrl = `${origin}${inventoryPath}/${encodeURIComponent(server.id)}/agents`;
            if (scenario === 'refused' || scenario === 'lost') {
              await page.route(
                attachmentUrl,
                async (route) => {
                  if (scenario === 'refused') {
                    await route.fulfill({ status: 503, json: {} });
                  } else {
                    const committed = await route.fetch();
                    expect(committed.ok(), await committed.text()).toBe(true);
                    await route.abort('failed');
                  }
                },
                { times: 1 },
              );
            }
            await row
              .getByRole('checkbox', { name: `Select ${employeeName}` })
              .press('Space');
            const reconcile =
              scenario === 'refused' || scenario === 'lost'
                ? page.waitForResponse(
                    (response) =>
                      response.request().method() === 'GET' &&
                      new URL(response.url()).pathname === inventoryPath,
                  )
                : undefined;
            const save = picker.getByRole('button', {
              name: 'Attach 1 AI employee',
            });
            if (scenario === 'attach') {
              await page.setViewportSize({ width: 250, height: 520 });
              await checkWrappedActions(
                picker,
                picker.getByRole('button', { name: 'Cancel' }),
                save,
              );
            }
            await save.click();
            if (reconcile) {
              const inventory = await reconcile;
              expect(inventory.status(), await inventory.text()).toBe(200);
              const { servers } = await inventory.json();
              expect(servers).toContainEqual(
                expect.objectContaining({
                  id: server.id,
                  bindings:
                    scenario === 'lost'
                      ? [expect.objectContaining({ agentId: employeeId })]
                      : [],
                }),
              );
            }
            const retry = picker.getByRole('button', {
              name: 'Retry',
              exact: true,
            });
            if (scenario === 'refused') {
              await picker
                .getByRole('alert')
                .filter({ hasText: /Select Retry/ })
                .waitFor();
              await row.getByText('Eligible', { exact: true }).waitFor();
              await retry.click();
            }
          }
          await picker.waitFor({ state: 'hidden' });
          await page
            .getByRole('link', { name: `Manage ${sourceName}` })
            .waitFor();
          if (scenario !== 'skip') {
            // The picker raises the attach toast itself, once, and a lost
            // reply is confirmed by its recheck with no connection toast.
            await waitForToast(page, 'Added to 1 employee', 'success');
            expect(await toasts(page, 'Added to').count()).toBe(1);
            expect(await toasts(page, "Can't reach Gantry").count()).toBe(0);
          }
          await waitForToast(page, `${sourceName} connected`, 'success');
          expect(
            await page
              .locator('main')
              .getByText(`${sourceName} connected`)
              .count(),
          ).toBe(0);
          await expect
            .poll(() =>
              page
                .getByRole('button', { name: 'Connect MCP server' })
                .evaluate((button) => button === document.activeElement),
            )
            .toBe(true);
          const inventory = await page.request.get(`${origin}${inventoryPath}`);
          expect(inventory.status(), await inventory.text()).toBe(200);
          const { servers } = await inventory.json();
          expect(
            servers.filter((row: { name: string }) => row.name === sourceName),
          ).toEqual([
            expect.objectContaining({
              id: server.id,
              status: 'active',
              bindings:
                scenario === 'skip'
                  ? []
                  : [expect.objectContaining({ agentId: employeeId })],
            }),
          ]);
          expect(connections).toBe(1);
          expect(attachmentRequests).toEqual(
            scenario === 'skip'
              ? []
              : scenario === 'refused'
                ? [[employeeId], [employeeId]]
                : [[employeeId]],
          );
        } finally {
          await page.close();
        }
      },
      60_000,
    );
  },
);
