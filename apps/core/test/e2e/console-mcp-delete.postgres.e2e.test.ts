// Test audit: Done when 5 and 6 through the real Console. The only edge fake
// is the MCP fixture server, connected at its loopback http URL through the
// real connect route. New; closest console-mcp-allowed-tools (server page)
// and console-mcp-connect (connect form and attach picker).
import { randomBytes } from 'node:crypto';
import path from 'node:path';

import {
  chromium,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  startMcpTestServer,
  type McpTestServer,
} from '../agent-e2e/fixtures/mcp-test-server.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import { waitForToast } from '../harness/console-toasts.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const appId = 'default';
const screens = path.resolve('.forge/screens');
const employeeNames = ['Donna', 'Ravi'];

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console tool server delete (Postgres)',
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
    let csrf: string;
    const employees: string[] = [];

    const send = async (
      request: APIRequestContext,
      method: 'POST' | 'PUT' | 'DELETE',
      pathname: string,
      data?: unknown,
    ) => {
      const response = await request.fetch(`${origin}${pathname}`, {
        method,
        headers: { origin, 'x-csrf-token': csrf },
        data,
      });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const serverPath = (id: string) =>
      `/ui/api/mcp-servers/${encodeURIComponent(id)}`;

    async function connect(
      request: APIRequestContext,
      name: string,
      agentIds: string[] = [],
    ) {
      const { server } = await send(request, 'POST', '/ui/api/mcp-servers', {
        name,
        transport: 'http',
        config: { transport: 'http', url: fixture.url },
        allowedToolPatterns: ['get-sum'],
      });
      if (agentIds.length) {
        await send(request, 'PUT', `${serverPath(server.id)}/agents`, {
          agentIds,
        });
      }
      return server as { id: string; name: string };
    }

    async function openServer(
      page: Page,
      server: { id: string; name: string },
    ) {
      await page.goto(
        `${origin}/ui/mcp-servers?server=${encodeURIComponent(server.id)}&tab=overview`,
      );
      const detail = page.getByRole('dialog', { name: server.name });
      await detail.getByRole('button', { name: 'Delete server' }).waitFor();
      return detail;
    }

    async function expectPlain(alert: Locator, sentence: string) {
      await alert.filter({ hasText: sentence }).waitFor();
      expect(await alert.innerText()).not.toMatch(/mcp:/);
    }

    beforeAll(async () => {
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_mcp_delete',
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
        token: 'console-mcp-delete-test',
        appId,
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
        csrf = (await setup.context().cookies()).find(
          (cookie) => cookie.name === 'gantry_csrf',
        )!.value;
        for (const name of employeeNames) {
          const { agent } = await send(
            setup.request,
            'POST',
            '/ui/api/agents',
            { name },
          );
          employees.push(agent.id);
        }
        session = await setup.context().storageState();
      } finally {
        await setup.close();
      }
    }, 90_000);

    afterAll(async () => {
      await browser?.close();
      await fixture?.stop();
      await web?.close();
      await api?.close();
      await runtimeApp?.queue.shutdown(0);
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it('deletes a tool server after a confirmation that names the employees who lose it', async () => {
      const page = await browser.newPage({ storageState: session });
      page.setDefaultTimeout(10_000);
      try {
        const server = await connect(page.request, 'ledger-tools', employees);
        const accessListsServer = async (agentId: string) => {
          const response = await page.request.get(
            `${origin}/ui/api/agents/${encodeURIComponent(agentId)}/capabilities`,
          );
          const body = (await response.json()) as {
            toolServers: Array<{ serverId: string }>;
          };
          return body.toolServers.some((item) => item.serverId === server.id);
        };
        for (const agentId of employees) {
          expect(await accessListsServer(agentId)).toBe(true);
        }

        const detail = await openServer(page, server);
        const confirm = page.getByRole('alertdialog', {
          name: 'Delete ledger-tools?',
        });
        await detail.getByRole('button', { name: 'Delete server' }).click();
        await confirm
          .getByText('Donna and Ravi will lose these tools.')
          .waitFor();
        await page.screenshot({
          path: path.join(screens, 'mcp-delete-confirm.png'),
        });

        await confirm.getByRole('button', { name: 'Cancel' }).click();
        await confirm.waitFor({ state: 'hidden' });
        await page.reload();
        await page.getByRole('dialog', { name: 'ledger-tools' }).waitFor();

        await page
          .getByRole('dialog', { name: 'ledger-tools' })
          .getByRole('button', { name: 'Delete server' })
          .click();
        await confirm.getByRole('button', { name: 'Delete server' }).click();
        await waitForToast(page, 'ledger-tools deleted', 'success');
        expect(
          await page.locator('main').getByText('ledger-tools deleted').count(),
        ).toBe(0);
        await vi.waitFor(async () =>
          expect(
            await page
              .getByRole('button', { name: 'Connect MCP server' })
              .evaluate((button) => button === document.activeElement),
          ).toBe(true),
        );
        await page.screenshot({
          path: path.join(screens, 'mcp-delete-notice.png'),
        });

        await page.goto(`${origin}/ui/mcp-servers`);
        await page.getByRole('heading', { name: 'MCP servers' }).waitFor();
        await page
          .getByText('No MCP servers connected')
          .or(page.getByRole('link', { name: /^Manage / }).first())
          .waitFor();
        expect(
          await page.getByRole('link', { name: 'Manage ledger-tools' }).count(),
        ).toBe(0);
        for (const agentId of employees) {
          expect(await accessListsServer(agentId)).toBe(false);
          await page.goto(
            `${origin}/ui/agents/${encodeURIComponent(agentId)}?tab=access`,
          );
          await page
            .getByRole('button', { name: 'Edit capabilities' })
            .waitFor();
          expect(await page.getByText('ledger-tools').count()).toBe(0);
        }
      } finally {
        await page.close();
      }
    }, 90_000);

    it('shows plain words and a next step when connecting, testing, attaching or deleting a tool server fails', async () => {
      const page = await browser.newPage({ storageState: session });
      page.setDefaultTimeout(10_000);
      try {
        // Connect: a name that is already taken.
        await connect(page.request, 'cedar');
        await page.goto(`${origin}/ui/mcp-servers`);
        await page.getByRole('button', { name: 'Connect MCP server' }).click();
        const form = page.getByRole('dialog', { name: 'Connect MCP server' });
        await form.getByLabel('Source name').fill('cedar');
        await form.getByLabel('Server URL').fill(fixture.url);
        await form.getByRole('checkbox', { name: 'get-sum' }).waitFor();
        await form.getByRole('button', { name: 'Connect server' }).click();
        await expectPlain(
          form.getByRole('alert'),
          'A tool server named cedar already exists. Open it from Tools, or choose another name.',
        );

        // Test: the server was turned off after the page loaded.
        const birch = await connect(page.request, 'birch');
        let detail = await openServer(page, birch);
        await send(page.request, 'POST', `${serverPath(birch.id)}/disable`, {});
        await detail
          .getByRole('button', { name: 'Validate configuration' })
          .click();
        await expectPlain(
          detail.getByRole('alert'),
          'This tool server is turned off. Turn it back on, then try again.',
        );

        // Attach: the server was deleted after the page loaded.
        const aspen = await connect(page.request, 'aspen');
        detail = await openServer(page, aspen);
        await page.getByRole('tab', { name: /AI employees/ }).click();
        await detail
          .getByRole('button', { name: 'Attach AI employees' })
          .click();
        const picker = page.getByRole('dialog', {
          name: 'Attach AI employees',
        });
        const checkbox = picker.getByRole('checkbox', {
          name: `Select ${employeeNames[0]}`,
        });
        await checkbox.waitFor();
        await send(page.request, 'DELETE', serverPath(aspen.id));
        await checkbox.press('Space');
        await picker
          .getByRole('button', { name: 'Attach 1 AI employee' })
          .click();
        await expectPlain(
          picker.getByRole('alert').or(picker.getByRole('status')),
          'This tool server no longer exists. Reload the page to see the current list.',
        );

        // Delete: the server is already gone.
        const elm = await connect(page.request, 'elm');
        detail = await openServer(page, elm);
        await send(page.request, 'DELETE', serverPath(elm.id));
        await detail.getByRole('button', { name: 'Delete server' }).click();
        const confirm = page.getByRole('alertdialog', { name: 'Delete elm?' });
        await confirm.getByText('No employees use this server.').waitFor();
        await confirm.getByRole('button', { name: 'Delete server' }).click();
        await expectPlain(
          confirm.getByRole('alert'),
          'This tool server no longer exists. Reload the page to see the current list.',
        );
        await page.screenshot({
          path: path.join(screens, 'mcp-delete-plain-error.png'),
        });
      } finally {
        await page.close();
      }
    }, 90_000);
  },
);
