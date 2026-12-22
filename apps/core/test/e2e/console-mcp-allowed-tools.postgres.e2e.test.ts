// Test audit: Done when 3 and 4 through the real Console. The only edge fake
// is the MCP fixture server, connected at its loopback http URL through the
// real connect route. New; closest console-mcp-connect (connect and attach
// only) and mcp-client-loop (proxy call with a hand-seeded capability).
import { randomBytes } from 'node:crypto';
import path from 'node:path';

import {
  chromium,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { waitForToast } from '../harness/console-toasts.js';
import {
  startMcpTestServer,
  type McpTestServer,
} from '../agent-e2e/fixtures/mcp-test-server.js';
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
const screens = path.resolve('.forge/screens');

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console tool server allowed tools (Postgres)',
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
      method: 'POST' | 'PUT',
      pathname: string,
      data: unknown,
    ) => {
      const response = await request.fetch(`${origin}${pathname}`, {
        method,
        headers: { origin, 'x-csrf-token': csrf },
        data,
      });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };

    /** Connects the fixture with no allowed tools and attaches both employees. */
    async function connectAttached(request: APIRequestContext, name: string) {
      const { server } = await send(request, 'POST', '/ui/api/mcp-servers', {
        name,
        transport: 'http',
        config: { transport: 'http', url: fixture.url },
      });
      await send(
        request,
        'PUT',
        `/ui/api/mcp-servers/${encodeURIComponent(server.id)}/agents`,
        { agentIds: employees },
      );
      return server as { id: string; name: string };
    }

    beforeAll(async () => {
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_mcp_allowed',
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
        token: 'console-mcp-allowed-tools-test',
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
        for (const name of ['Records reader', 'Records backup']) {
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

    it('the owner picks allowed tools from the server tool list and an attached employee can call them without reattaching', async () => {
      const page = await browser.newPage({ storageState: session });
      page.setDefaultTimeout(10_000);
      try {
        const server = await connectAttached(page.request, 'sum-tools');
        const { OwnerAttentionService } =
          await import('@core/application/attention/owner-attention-service.js');
        await new OwnerAttentionService(() => runtime.repositories).record({
          appId: appId as never,
          agentId: employees[0]!,
          event: {
            kind: 'access_refused',
            refusal: 'no_allowed_tools',
            serverId: server.id,
            serverName: server.name,
            tools: ['get-sum'],
          },
        });
        const openItems = () =>
          runtime.repositories.ownerAttention.listOpen({
            appId: appId as never,
          });
        expect(await openItems()).toHaveLength(1);

        const serverUrl = `${origin}/ui/mcp-servers?server=${encodeURIComponent(server.id)}&tab=overview`;
        await page.goto(serverUrl);
        const detail = page.getByRole('dialog', { name: 'sum-tools' });
        await expect
          .poll(() =>
            detail
              .getByText('No tools allowed yet. Choose tools so employees')
              .isVisible(),
          )
          .toBe(true);
        await detail.getByRole('button', { name: 'Edit' }).click();
        const getSum = detail.getByRole('checkbox', { name: /get-sum/ });
        await getSum.waitFor();
        await expect
          .poll(() => detail.getByRole('checkbox', { name: /echo/ }).count())
          .toBe(1);
        await page.screenshot({
          path: path.join(screens, 'mcp-allowed-tools-editor.png'),
        });
        await getSum.click();
        await detail.getByRole('button', { name: 'Save' }).click();
        await waitForToast(page, 'Allowed tools saved', 'success');
        expect(await detail.getByText('Allowed tools saved').count()).toBe(0);

        await page.reload();
        await page
          .getByRole('dialog', { name: 'sum-tools' })
          .getByRole('listitem')
          .filter({ hasText: /^get-sum$/ })
          .waitFor();

        const { McpToolProxy } =
          await import('@core/application/mcp/mcp-tool-proxy.js');
        const proxy = new McpToolProxy(runtime.repositories.mcpServers, {
          tools: runtime.repositories.tools,
          skills: runtime.repositories.skills,
        });
        const call = (toolName: string, args: Record<string, unknown>) =>
          proxy.callTool({
            appId: appId as never,
            agentId: employees[0] as never,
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
        expect(await openItems()).toEqual([]);
        // Save updated this server in place: no second server was created.
        const stored = await runtime.repositories.mcpServers.listServers({
          appId: appId as never,
          limit: 500,
        });
        expect(
          stored.filter((row) => row.name.startsWith('sum-tools')),
        ).toHaveLength(1);
      } finally {
        await page.close();
      }
    }, 60_000);

    it("an attached server's tools show in the employee's Capabilities window and can be switched off and on for that employee", async () => {
      const page = await browser.newPage({ storageState: session });
      page.setDefaultTimeout(10_000);
      try {
        const server = await connectAttached(page.request, 'sum-access');
        const [first, second] = employees as [string, string];
        const setTools = (allowedToolPatterns: string[]) =>
          send(
            page.request,
            'PUT',
            `/ui/api/mcp-servers/${encodeURIComponent(server.id)}/allowed-tools`,
            { allowedToolPatterns },
          );
        const editor = page.getByRole('dialog', { name: 'Allow capabilities' });
        const row = editor
          .getByRole('listitem')
          .filter({ has: page.getByRole('heading', { name: 'sum-access' }) });
        const toggle = row.getByRole('switch', {
          name: 'Allow sum-access for Records reader',
        });
        const openEditor = async () => {
          await page.goto(
            `${origin}/ui/agents/${encodeURIComponent(first)}?tab=access`,
          );
          await page.getByRole('button', { name: 'Edit capabilities' }).click();
          await row.waitFor();
        };
        const saveEditor = async () => {
          await editor
            .getByRole('button', { name: 'Save capabilities' })
            .click();
          await editor.waitFor({ state: 'hidden' });
        };
        const grantedTo = async (agentId: string) => {
          const response = await page.request.get(
            `${origin}/ui/api/agents/${encodeURIComponent(agentId)}/capabilities`,
          );
          const body = (await response.json()) as {
            capabilities: { capabilities: Array<{ id: string }> };
            toolServers: Array<{
              serverId: string;
              capability: { id: string } | null;
            }>;
          };
          const capability = body.toolServers.find(
            (item) => item.serverId === server.id,
          )?.capability;
          return body.capabilities.capabilities.some(
            (item) => item.id === capability?.id,
          );
        };

        await openEditor();
        await row.getByText('No tools allowed yet.').waitFor();
        await row
          .getByRole('link', { name: 'Choose tools on the server page' })
          .waitFor();
        expect(await row.getByRole('switch').count()).toBe(0);

        await setTools(['get-sum']);
        await openEditor();
        await row.getByText('get-sum').waitFor();
        await expect.poll(() => toggle.isChecked()).toBe(true);
        await page.screenshot({
          path: path.join(screens, 'agent-capabilities-tool-servers.png'),
        });
        await toggle.click();
        await saveEditor();

        await openEditor();
        await expect.poll(() => toggle.isChecked()).toBe(false);
        expect(await grantedTo(second)).toBe(true);

        await setTools(['get-sum', 'echo']);
        await openEditor();
        await row.getByText('get-sum, echo').waitFor();
        await expect.poll(() => toggle.isChecked()).toBe(false);

        await toggle.click();
        await saveEditor();
        await openEditor();
        await expect.poll(() => toggle.isChecked()).toBe(true);
        expect(await grantedTo(first)).toBe(true);
      } finally {
        await page.close();
      }
    }, 90_000);
    it('a failed tool list followed by Save keeps the stored allowed tools', async () => {
      const page = await browser.newPage({ storageState: session });
      page.setDefaultTimeout(10_000);
      try {
        const server = await connectAttached(page.request, 'sum-kept');
        await send(
          page.request,
          'PUT',
          `/ui/api/mcp-servers/${encodeURIComponent(server.id)}/allowed-tools`,
          { allowedToolPatterns: ['get-sum'] },
        );
        // The tool list fails to load; the stored tools must survive Save.
        await page.route('**/ui/api/mcp-servers/*/tools', (route) =>
          route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({
              error: { message: 'Gantry could not reach this server.' },
            }),
          }),
        );
        await page.goto(
          `${origin}/ui/mcp-servers?server=${encodeURIComponent(server.id)}&tab=overview`,
        );
        const detail = page.getByRole('dialog', { name: 'sum-kept' });
        await detail.getByRole('button', { name: 'Edit' }).click();
        await detail.getByText('Gantry could not reach this server.').waitFor();
        expect(
          await detail
            .getByRole('textbox', { name: 'Type tool names' })
            .inputValue(),
        ).toBe('get-sum');
        await detail.getByRole('button', { name: 'Save' }).click();
        await waitForToast(page, 'Allowed tools saved', 'success');
        expect(await detail.getByText('Allowed tools saved').count()).toBe(0);
        const stored = await runtime.repositories.mcpServers.getServer(
          server.id as never,
        );
        expect(stored?.allowedToolPatterns).toEqual(['get-sum']);
      } finally {
        await page.close();
      }
    }, 60_000);
  },
);
