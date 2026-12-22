// Test audit: Done when 1 and 2 of the tool list in the connect and Duplicate
// dialog, through the real Console and the real preview and connect routes.
// The only edge fake is the MCP fixture server at its loopback http URL; the
// "nothing listening" address is a loopback port that was freed. New; closest
// console-mcp-connect (connect and attach, no tool list) and
// console-mcp-allowed-tools (the server page's tool list).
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

const appId = 'default';
const employeeName = 'Sums reviewer';
const screens = path.resolve('.forge/screens');

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console tool list when connecting (Postgres)',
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
    let deadUrl: string;
    let employeeId: string;
    const outbound: string[] = [];

    beforeAll(async () => {
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_mcp_connect_tools',
      });
      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const { createDefaultRuntimeSettings, saveRuntimeSettings } =
        await import('@core/config/settings/runtime-settings.js');
      const port = await reserveControlPort();
      origin = `http://127.0.0.1:${port}`;
      deadUrl = `http://127.0.0.1:${await reserveControlPort()}/mcp`;
      const settings = createDefaultRuntimeSettings();
      settings.authentication.canonicalOrigin = origin;
      saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
      const { getDefaultRuntimeApp } =
        await import('@core/app/bootstrap/runtime-app.js');
      runtimeApp = getDefaultRuntimeApp();
      api = await startTestControlServer({
        token: 'console-mcp-connect-tools-test',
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
        const csrf = (await setup.context().cookies()).find(
          (cookie) => cookie.name === 'gantry_csrf',
        )!.value;
        const created = await setup.request.post(`${origin}/ui/api/agents`, {
          headers: { origin, 'x-csrf-token': csrf },
          data: { name: employeeName },
        });
        expect(created.status(), await created.text()).toBe(201);
        employeeId = (await created.json()).agent.id;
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

    async function openPage(): Promise<Page> {
      const page = await browser.newPage({ storageState: session });
      page.setDefaultTimeout(15_000);
      page.on('request', (request) => {
        const { hostname } = new URL(request.url());
        if (hostname !== '127.0.0.1') outbound.push(request.url());
      });
      return page;
    }

    async function openConnect(page: Page): Promise<Locator> {
      await page.goto(`${origin}/ui/mcp-servers`);
      await page.getByRole('button', { name: 'Connect MCP server' }).click();
      const form = page.getByRole('dialog', { name: 'Connect MCP server' });
      await form.waitFor();
      return form;
    }

    /** Connects, skips the attach step and returns the stored server. */
    async function connectAndSkipAttach(page: Page, form: Locator) {
      await form.getByRole('button', { name: 'Connect server' }).click();
      const picker = page.getByRole('dialog', { name: 'Attach AI employees' });
      await picker.waitFor();
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
    }

    async function storedTools(name: string) {
      const servers = await runtime.repositories.mcpServers.listServers({
        appId: appId as never,
        limit: 500,
      });
      const server = servers.find((row) => row.name === name);
      expect(server, `${name} is stored`).toBeDefined();
      return server!;
    }

    /** The server page's Allowed tools list, after a reload. */
    async function allowedOnServerPage(page: Page, serverId: string) {
      await page.goto(
        `${origin}/ui/mcp-servers?server=${encodeURIComponent(serverId)}&tab=overview`,
      );
      const section = page.getByRole('region', { name: 'Allowed tools' });
      await section.waitFor();
      await expect
        .poll(() => section.getByRole('listitem').allTextContents())
        .not.toEqual([]);
      return section.getByRole('listitem').allTextContents();
    }

    it("lists a new server's tools all checked and connects with exactly the checked tools, so an employee attached next can call them", async () => {
      const page = await openPage();
      try {
        const form = await openConnect(page);
        await form.getByLabel('Source name').fill('sum-picked');
        await form.getByLabel('Server URL').fill(fixture.url);
        const getSum = form.getByRole('checkbox', { name: 'get-sum' });
        const echo = form.getByRole('checkbox', { name: 'echo' });
        await expect.poll(() => getSum.isChecked()).toBe(true);
        await expect.poll(() => echo.isChecked()).toBe(true);
        await page.screenshot({
          path: path.join(screens, 'mcp-connect-tools-listed.png'),
        });

        await echo.press('Space');
        await expect.poll(() => echo.isChecked()).toBe(false);
        await form.getByRole('button', { name: 'Connect server' }).click();
        const picker = page.getByRole('dialog', {
          name: 'Attach AI employees',
        });
        await picker.getByText('Attaching grants access to get-sum.').waitFor();
        await picker
          .getByRole('row')
          .filter({ hasText: employeeName })
          .getByRole('checkbox', { name: `Select ${employeeName}` })
          .click();
        await picker
          .getByRole('button', { name: 'Attach 1 AI employee' })
          .click();
        await picker.waitFor({ state: 'hidden' });

        const server = await storedTools('sum-picked');
        expect(server.allowedToolPatterns).toEqual(['get-sum']);
        expect(await allowedOnServerPage(page, server.id)).toEqual(['get-sum']);

        const { McpToolProxy } =
          await import('@core/application/mcp/mcp-tool-proxy.js');
        const proxy = new McpToolProxy(runtime.repositories.mcpServers, {
          tools: runtime.repositories.tools,
          skills: runtime.repositories.skills,
        });
        const call = (toolName: string, args: Record<string, unknown>) =>
          proxy.callTool({
            appId: appId as never,
            agentId: employeeId as never,
            serverName: server.name,
            toolName,
            arguments: args,
          });
        const result = (await call('get-sum', { a: 20, b: 22 })) as {
          content: Array<{ type: string; text: string }>;
        };
        expect(result.content[0]).toMatchObject({ type: 'text', text: '42' });
        await expect(call('echo', { value: 'no' })).rejects.toThrow(
          /not approved/,
        );

        // Duplicate lists the tools again, every one checked.
        const detail = page.getByRole('dialog', { name: 'sum-picked' });
        await detail.getByRole('button', { name: 'Duplicate' }).click();
        const copyForm = page.getByRole('dialog', {
          name: 'Duplicate MCP server',
        });
        const copyGetSum = copyForm.getByRole('checkbox', {
          name: 'get-sum',
        });
        const copyEcho = copyForm.getByRole('checkbox', { name: 'echo' });
        await expect.poll(() => copyGetSum.isChecked()).toBe(true);
        await expect.poll(() => copyEcho.isChecked()).toBe(true);

        const url = copyForm.getByLabel('Server URL');
        await url.fill(deadUrl);
        await expect.poll(() => copyGetSum.count()).toBe(0);
        await copyForm
          .getByText(
            'Gantry could not reach this server to list its tools. Check the address, or type the tool names.',
          )
          .waitFor();
        await copyForm.getByRole('button', { name: 'Try again' }).waitFor();
        await page.screenshot({
          path: path.join(screens, 'mcp-connect-tools-unreachable.png'),
        });

        await url.fill(fixture.url);
        await expect.poll(() => copyGetSum.isChecked()).toBe(true);
        await expect.poll(() => copyEcho.isChecked()).toBe(true);
        await copyForm.getByRole('button', { name: 'Connect server' }).click();
        const copyPicker = page.getByRole('dialog', {
          name: 'Attach AI employees',
        });
        await copyPicker.waitFor();
        await page.keyboard.press('Escape');
        await copyPicker.waitFor({ state: 'hidden' });
        await waitForToast(page, 'sum-picked-copy connected', 'success');

        const copied = await storedTools('sum-picked-copy');
        expect(copied.allowedToolPatterns).toEqual(['echo', 'get-sum']);
        expect(await allowedOnServerPage(page, copied.id)).toEqual([
          'echo',
          'get-sum',
        ]);
        expect(outbound).toEqual([]);
      } finally {
        await page.close();
      }
    }, 90_000);

    it('explains why tools cannot be listed and connects with typed tool names', async () => {
      const page = await openPage();
      try {
        // Local process: nothing is listed and nothing runs.
        let form = await openConnect(page);
        await form.getByRole('button', { name: 'Local process' }).click();
        await form.getByLabel('Source name').fill('local-sum');
        await form
          .getByLabel('npm package (npx)')
          .fill('@modelcontextprotocol/server-github');
        await form.getByLabel('Sandbox profile').fill('mcp-stdio');
        await form
          .getByText(
            "Gantry cannot list a local-process server's tools before it runs. Type the tool names.",
          )
          .waitFor();
        await form.getByLabel('Type tool names').fill('get-sum');
        await connectAndSkipAttach(page, form);
        const local = await storedTools('local-sum');
        expect(await allowedOnServerPage(page, local.id)).toEqual(['get-sum']);

        // Login needed: a credential mapping added after the address.
        form = await openConnect(page);
        await form.getByLabel('Source name').fill('login-sum');
        await form.getByLabel('Server URL').fill(fixture.url);
        await form.getByRole('checkbox', { name: 'get-sum' }).waitFor();
        await form.getByText('Advanced', { exact: true }).click();
        await form
          .getByRole('button', { name: 'Add credential mapping' })
          .click();
        await form.getByLabel('Credential name').fill('RECORDS_TOKEN');
        await form
          .getByLabel('Credential target', { exact: true })
          .selectOption('header');
        await form.getByLabel('Credential target key').fill('Authorization');
        await form
          .getByText(
            'This server needs a login, so Gantry cannot list its tools before it is connected.',
            { exact: false },
          )
          .waitFor();
        expect(
          await form.getByRole('checkbox', { name: 'get-sum' }).count(),
        ).toBe(0);
        await form.getByLabel('Type tool names').fill('get-sum');
        await connectAndSkipAttach(page, form);
        const login = await storedTools('login-sum');
        expect(await allowedOnServerPage(page, login.id)).toEqual(['get-sum']);

        // Unreachable: nothing listens at the address.
        form = await openConnect(page);
        await form.getByLabel('Source name').fill('quiet-sum');
        await form.getByLabel('Server URL').fill(deadUrl);
        await form
          .getByText(
            'Gantry could not reach this server to list its tools. Check the address, or type the tool names.',
          )
          .waitFor();
        await form.getByLabel('Type tool names').fill('echo');
        await connectAndSkipAttach(page, form);
        expect((await storedTools('quiet-sum')).allowedToolPatterns).toEqual([
          'echo',
        ]);
        expect(outbound).toEqual([]);
      } finally {
        await page.close();
      }
    }, 90_000);
  },
);
