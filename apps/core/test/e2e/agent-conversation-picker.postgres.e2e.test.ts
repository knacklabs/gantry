import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PostgresIntegrationRuntime } from '../harness/postgres-integration-runtime.js';

describe.skipIf(!process.env.GANTRY_TEST_DATABASE_URL)(
  'existing agent conversation picker (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<
      ReturnType<
        (typeof import('../harness/control-http-server.js'))['startTestControlServer']
      >
    >;
    let runtimeApp: ReturnType<
      (typeof import('@core/app/bootstrap/runtime-app.js'))['createRuntimeApp']
    >;
    let web: ViteDevServer;
    let browser: Browser;
    let home: string;
    let origin: string;
    let joined = false;
    let allowJoin = false;
    let allowNextPage = false;
    const cursors: (string | null)[] = [];
    const joins: string[] = [];

    beforeAll(async () => {
      home = fs.mkdtempSync(
        path.join(os.tmpdir(), 'gantry-conversation-picker-'),
      );
      vi.stubEnv('GANTRY_HOME', home);
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.resetModules();
      const { createPostgresIntegrationRuntime } =
        await import('../harness/postgres-integration-runtime.js');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'conversation_picker',
      });
      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const { reserveControlPort, startTestControlServer } =
        await import('../harness/control-http-server.js');
      const port = await reserveControlPort();
      origin = `http://127.0.0.1:${port}`;
      const { createDefaultRuntimeSettings, saveRuntimeSettings } =
        await import('@core/config/settings/runtime-settings.js');
      const settings = createDefaultRuntimeSettings();
      settings.authentication.canonicalOrigin = origin;
      saveRuntimeSettings(home, settings);
      const { createRuntimeApp } =
        await import('@core/app/bootstrap/runtime-app.js');
      runtimeApp = createRuntimeApp();
      api = await startTestControlServer({
        runtimeApp,
        token: 'picker-fixture',
        appId: 'default',
        scopes: ['agents:admin', 'providers:admin'],
      });
      vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
      web = await createServer({
        configFile: path.resolve('apps/web/vite.config.ts'),
        root: path.resolve('apps/web'),
        server: { host: '127.0.0.1', port, strictPort: true },
      });
      await web.listen();
      browser = await chromium.launch({ headless: true });
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.origin !== 'https://slack.com')
          throw new Error('Unexpected upstream in offline fixture.');
        let payload: unknown;
        if (url.pathname.endsWith('/conversations.list')) {
          const cursor = url.searchParams.get('cursor');
          cursors.push(cursor);
          if (cursor && !allowNextPage)
            return new Response(
              JSON.stringify({ ok: false, error: 'token_revoked' }),
            );
          payload = {
            ok: true,
            channels: [
              {
                id: cursor ? 'C87654321' : 'C12345678',
                name: cursor ? 'joined-later' : 'unjoined-room',
                is_member: cursor ? true : joined,
              },
            ],
            response_metadata: { next_cursor: cursor ? '' : 'later/page==' },
          };
        } else if (url.pathname.endsWith('/conversations.info')) {
          const id = url.searchParams.get('channel')!;
          payload = {
            ok: true,
            channel: {
              id,
              name: 'unjoined-room',
              is_member: id === 'C12345678' ? joined : true,
              is_private: false,
            },
          };
        } else if (url.pathname.endsWith('/conversations.join')) {
          const channel = JSON.parse(String(init?.body)).channel as string;
          joins.push(channel);
          if (allowJoin) joined = true;
          payload = allowJoin
            ? {
                ok: true,
                channel: {
                  id: channel,
                  name: 'unjoined-room',
                  is_member: true,
                },
              }
            : { ok: false, error: 'missing_scope' };
        } else if (url.pathname.endsWith('/conversations.members'))
          payload = {
            ok: true,
            members: ['U12345678'],
            response_metadata: { next_cursor: '' },
          };
        else if (url.pathname.endsWith('/users.info'))
          payload = {
            ok: true,
            user: {
              id: 'U12345678',
              real_name: 'Approver',
              profile: { display_name: 'Approver' },
            },
          };
        else throw new Error('Unexpected Slack method in fixture.');
        return new Response(JSON.stringify(payload));
      });
    }, 120_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtimeApp?.queue.shutdown(0);
      await runtime?.cleanup();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      if (home) fs.rmSync(home, { recursive: true, force: true });
    }, 60_000);

    it('shows Slack recovery guidance, preserves later-page choices, and requires a successful join', async () => {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
      });
      page.setDefaultTimeout(10_000);
      try {
        const { createLocalAuthorizationUrl } =
          await import('@core/control/server/routes/browser-auth.js');
        await page.goto(
          await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
        );
        await page.waitForURL((url) => /\/ui\/?$/.test(url.pathname));
        const csrf = (await page.context().cookies()).find(
          (cookie) => cookie.name === 'gantry_csrf',
        )!.value;
        const headers = { origin, 'x-csrf-token': csrf };
        const created = await page.request.post(`${origin}/ui/api/agents`, {
          headers,
          data: { name: 'Paged employee' },
        });
        expect(created.status(), await created.text()).toBe(201);
        const { agent } = await created.json();
        const connected = await page.request.post(
          `${origin}/ui/api/channel-accounts`,
          {
            headers,
            data: {
              agentId: agent.id,
              providerId: 'slack',
              label: 'Paged workspace',
              credentials: {
                bot_token: 'xoxb-fixture',
                app_token: 'xapp-fixture',
              },
            },
          },
        );
        expect(connected.status(), await connected.text()).toBe(201);
        await page.goto(
          `${origin}/ui/agents/${encodeURIComponent(agent.id)}?tab=conversations`,
        );
        await page
          .getByRole('button', {
            name: 'Connect a channel account',
            exact: true,
          })
          .click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: /Paged workspace/ }).click();
        await dialog
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
        await dialog
          .getByRole('button', { name: 'Discover conversations', exact: true })
          .click();
        const unjoined = dialog.getByRole('button', { name: /unjoined-room/ });
        await unjoined.click();
        await expect
          .poll(() =>
            dialog
              .getByRole('button', { name: 'Continue', exact: true })
              .isDisabled(),
          )
          .toBe(true);
        await dialog
          .getByRole('alert')
          .filter({ hasText: 'channels:join' })
          .waitFor();
        expect(joins).toEqual(['C12345678']);
        await dialog
          .getByRole('button', { name: 'Load more conversations' })
          .click();
        await dialog
          .getByRole('alert')
          .filter({ hasText: 'Reconnect Slack with a current bot token' })
          .waitFor();
        allowNextPage = true;
        await dialog
          .getByRole('button', { name: 'Load more conversations' })
          .click();
        await dialog.getByRole('button', { name: /joined-later/ }).waitFor();
        expect(cursors).toEqual([null, 'later/page==', 'later/page==']);
        expect(await unjoined.isVisible()).toBe(true);
        const before = await page.request.get(
          `${origin}/ui/api/agents/${encodeURIComponent(agent.id)}/conversation-installs`,
        );
        expect((await before.json()).installs).toEqual([]);
        const joinedChoice = dialog.getByRole('button', {
          name: /joined-later/,
        });
        await joinedChoice.click();
        expect(await joinedChoice.getAttribute('aria-pressed')).toBe('true');
        expect(joins).toHaveLength(1);
        allowJoin = true;
        await unjoined.click();
        await expect
          .poll(() => unjoined.getAttribute('aria-pressed'))
          .toBe('true');
        expect(joins).toEqual(['C12345678', 'C12345678']);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await page.goto(
          `${origin}/ui/agents/${encodeURIComponent(agent.id)}?tab=conversations`,
        );
        await page
          .getByRole('button', {
            name: 'Connect a channel account',
            exact: true,
          })
          .click();
        await dialog.getByRole('button', { name: /Paged workspace/ }).click();
        await dialog
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
        const stored = dialog.getByRole('button', { name: /unjoined-room/ });
        await stored.click();
        expect(await stored.getAttribute('aria-pressed')).toBe('true');
        expect(
          await dialog
            .getByRole('button', { name: 'Continue', exact: true })
            .isEnabled(),
        ).toBe(true);
        expect(joins).toHaveLength(2);
        await dialog
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
        await dialog
          .getByLabel('Provider member IDs', { exact: true })
          .fill('U12345678');
        await dialog.getByRole('button', { name: 'Verify member IDs' }).click();
        await dialog
          .getByText('All member IDs are verified.', { exact: true })
          .waitFor();
        await dialog
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
        await dialog.getByRole('button', { name: 'Save installation' }).click();
        await dialog.waitFor({ state: 'hidden' });
        const after = await page.request.get(
          `${origin}/ui/api/agents/${encodeURIComponent(agent.id)}/conversation-installs`,
        );
        expect((await after.json()).installs).toHaveLength(1);
        expect(joins).toHaveLength(2);
      } finally {
        await page.close();
      }
    }, 60_000);
  },
);
