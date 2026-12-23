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
    let failSecondPage = false;
    let usersListAllowed = true;
    let failMemberPages = false;
    let firstPageGate: Promise<void> | undefined;
    // Who Slack lists. Robin and Robert both match a search for "rob".
    const slackPeople: Record<string, { name: string; image?: string }> = {
      U12345678: {
        name: 'Alex Morgan',
        image: 'https://avatars.slack-edge.com/fake/alex.png',
      },
      U22222222: { name: 'Robin Lee' },
      U33333333: { name: 'Robert Chen' },
      U44444444: { name: 'Sam Rivera' },
    };
    const pixel = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAMAAABEpIrGAAAADFBMVEXC3tJKaXvcnnU4KiIilHdnAAAAb0lEQVR4nM3SQQ6AIAxE0Q5z/zsbAkjRDo3GhV24+S81gmY/G/bJuhLkXpB7QbLUkWKAYTa9m+eglFW8A+7x/Svs+hXBQY0zEmBZIW7LgajPHfkfo7pZ26AqgAYAxNmBG0EwWfci7lOofooM6F7FAeMhA3IxnYG7AAAAAElFTkSuQmCC',
      'base64',
    );
    const cursors: (string | null)[] = [];
    const joins: string[] = [];
    const room = (number: number) => ({
      id: `C${String(number).padStart(8, '0')}`,
      name: `engineering-room-${String(number).padStart(2, '0')}`,
      is_member: true,
    });
    const rooms = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, index) => room(from + index));
    // Slack's pages. A search for "project" is only matched on the third.
    const slackPages = (): Record<
      string,
      { channels: object[]; next: string }
    > => ({
      first: {
        channels: [
          room(1),
          { id: 'C00000099', name: 'unjoined-room', is_member: joined },
          ...rooms(3, 25),
        ],
        next: 'later-2',
      },
      'later-2': { channels: rooms(26, 40), next: 'later-3' },
      'later-3': {
        channels: [
          { id: 'C00000050', name: 'project-roadmap', is_member: true },
          ...rooms(41, 44),
        ],
        next: '',
      },
    });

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
          if (!cursor) await firstPageGate;
          if (cursor === 'later-2' && failSecondPage) {
            failSecondPage = false;
            return new Response(
              JSON.stringify({ ok: false, error: 'token_revoked' }),
            );
          }
          const page = slackPages()[cursor ?? 'first']!;
          payload = {
            ok: true,
            channels: page.channels,
            response_metadata: { next_cursor: page.next },
          };
        } else if (url.pathname.endsWith('/conversations.info')) {
          const id = url.searchParams.get('channel')!;
          payload = {
            ok: true,
            channel: {
              id,
              name: 'unjoined-room',
              is_member: id === 'C00000099' ? joined : true,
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
        } else if (url.pathname.endsWith('/conversations.members')) {
          // The page request fails while the membership check (limit 1000) works.
          payload =
            failMemberPages && url.searchParams.get('limit') !== '1000'
              ? { ok: false, error: 'missing_scope' }
              : {
                  ok: true,
                  members: [...Object.keys(slackPeople), 'UBOTSELF1'],
                  response_metadata: { next_cursor: '' },
                };
        } else if (url.pathname.endsWith('/auth.test'))
          payload = { ok: true, user_id: 'UBOTSELF1' };
        else if (url.pathname.endsWith('/users.list'))
          payload = usersListAllowed
            ? {
                ok: true,
                members: [
                  ...Object.entries(slackPeople).map(([id, person]) => ({
                    id,
                    real_name: person.name,
                    profile: { image_72: person.image },
                  })),
                  { id: 'UBOTSELF1' },
                ],
                response_metadata: { next_cursor: '' },
              }
            : { ok: false, error: 'missing_scope' };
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

    it('item 1 searches conversations as pills and loads more as the pill area scrolls', async () => {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 700 },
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
        const firstGate = Promise.withResolvers<void>();
        firstPageGate = firstGate.promise;
        const next = dialog.getByRole('button', {
          name: 'Continue',
          exact: true,
        });
        await next.click();

        // The list opens as skeletons, then 20 pills, with no Discover button.
        const region = dialog.getByRole('region', {
          name: 'Conversation list',
        });
        const pills = region.locator('button[aria-pressed]');
        await region
          .getByRole('status', { name: 'Loading conversations' })
          .waitFor();
        expect(await region.locator('[data-slot="skeleton"]').count()).toBe(8);
        firstGate.resolve();
        await expect.poll(() => pills.count()).toBe(20);
        expect(
          await dialog
            .getByRole('button', { name: /Discover conversations|Load more/ })
            .count(),
        ).toBe(0);
        expect(cursors).toEqual([null]);

        // Scrolling the pill area loads the next 10 with no button pressed.
        await region.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await expect.poll(() => pills.count()).toBe(30);
        expect(cursors).toEqual([null, 'later-2']);

        // A search reads on through Slack until it finds the match.
        const search = dialog.getByRole('searchbox', {
          name: 'Search conversations',
        });
        await search.fill('project');
        await expect.poll(() => pills.count()).toBe(1);
        await region.getByRole('button', { name: /project-roadmap/ }).waitFor();
        expect(cursors.slice(2)).toEqual([null, 'later-2', 'later-3']);
        await search.fill('zzz');
        await region
          .getByText('No matching conversations. Try another name.')
          .waitFor();
        expect(await pills.count()).toBe(0);
        await search.fill('');
        await expect.poll(() => pills.count()).toBe(20);

        // A failed later page offers Retry and keeps the chosen pill.
        const chosen = region.getByRole('button', { name: /room-03/ });
        await chosen.click();
        expect(await chosen.getAttribute('aria-pressed')).toBe('true');
        failSecondPage = true;
        await region.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await dialog
          .getByRole('alert')
          .filter({ hasText: 'Reconnect Slack with a current bot token' })
          .waitFor();
        await dialog
          .getByRole('button', { name: 'Retry conversation page' })
          .click();
        await expect.poll(() => pills.count()).toBe(30);
        expect(await chosen.getAttribute('aria-pressed')).toBe('true');
        expect(await next.isEnabled()).toBe(true);

        // An unjoined public channel is joined when pressed. A refused join
        // shows Slack's reason under the pill and leaves nothing chosen.
        const unjoined = region.getByRole('button', { name: /unjoined-room/ });
        await unjoined.click();
        await unjoined.getByText('Failed').waitFor();
        await region.getByText(/channels:join/).waitFor();
        expect(await unjoined.getAttribute('aria-pressed')).toBe('false');
        expect(await next.isDisabled()).toBe(true);
        expect(joins).toEqual(['C00000099']);

        // After the join is allowed, pressing it again joins and chooses it.
        allowJoin = true;
        await unjoined.click();
        await unjoined.getByText('Joined').waitFor();
        await expect
          .poll(() => unjoined.getAttribute('aria-pressed'))
          .toBe('true');
        await expect.poll(() => next.isEnabled()).toBe(true);
        expect(joins).toEqual(['C00000099', 'C00000099']);

        // Discovery saved the conversation, so it is stored for the account.
        const stored = await page.request.get(`${origin}/ui/api/conversations`);
        expect(
          (await stored.json()).conversations.map(
            (item: { title: string }) => item.title,
          ),
        ).toContain('unjoined-room');

        await next.click();
        await dialog.getByRole('combobox', { name: 'Add approvers' }).click();
        await page.getByRole('option', { name: 'Alex Morgan' }).click();
        await page.getByRole('button', { name: 'Add (1)' }).click();
        await dialog
          .getByRole('button', { name: 'Remove Alex Morgan' })
          .waitFor();
        await next.click();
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
    }, 90_000);

    async function openDialog(label: string) {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      page.setDefaultTimeout(10_000);
      await page.route('https://avatars.slack-edge.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'image/png', body: pixel }),
      );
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
        data: { name: label },
      });
      const { agent } = await created.json();
      const connected = await page.request.post(
        `${origin}/ui/api/channel-accounts`,
        {
          headers,
          data: {
            agentId: agent.id,
            providerId: 'slack',
            label: `${label} workspace`,
            credentials: {
              bot_token: 'xoxb-fixture',
              app_token: 'xapp-fixture',
            },
          },
        },
      );
      const { account } = await connected.json();
      return { page, headers, agent, account, label };
    }

    async function startDialog(
      opened: Awaited<ReturnType<typeof openDialog>>,
      room: RegExp,
    ) {
      const { page, agent, label } = opened;
      await page.goto(
        `${origin}/ui/agents/${encodeURIComponent(agent.id)}?tab=conversations`,
      );
      await page
        .getByRole('button', { name: 'Connect a channel account', exact: true })
        .click();
      const dialog = page.getByRole('dialog');
      await dialog
        .getByRole('button', { name: new RegExp(`${label} workspace`) })
        .click();
      const next = dialog.getByRole('button', {
        name: 'Continue',
        exact: true,
      });
      await next.click();
      await dialog
        .getByRole('region', { name: 'Conversation list' })
        .getByRole('button', { name: room })
        .click();
      await next.click();
      await dialog.getByRole('heading', { name: 'Approvals' }).waitFor();
      return { dialog, next };
    }

    it('item 3 lists the selected conversation with its saved approvers by name', async () => {
      const opened = await openDialog('Named approvers');
      const { page, headers, account } = opened;
      try {
        // A saved approver, written through the same route the dialog uses.
        const found = await page.request.post(
          `${origin}/ui/api/channel-accounts/${encodeURIComponent(account.id)}/discover-conversations`,
          { headers, data: { limit: 50 } },
        );
        const { conversations } = await found.json();
        const saved = conversations.find(
          (item: { title: string }) => item.title === 'engineering-room-03',
        );
        const put = await page.request.put(
          `${origin}/ui/api/conversations/${encodeURIComponent(saved.id)}/approvers`,
          { headers, data: { userIds: ['U12345678'] } },
        );
        expect(put.status(), await put.text()).toBe(200);

        // Slack is not sharing names yet: the row shows the member code and a hint.
        usersListAllowed = false;
        const { dialog } = await startDialog(opened, /room-03/);
        const row = dialog.getByRole('region', {
          name: 'engineering-room-03',
        });
        await row.getByRole('button', { name: 'Remove U12345678' }).waitFor();
        const hint = dialog.getByRole('note');
        await hint
          .getByText('Slack is not sharing names with Gantry yet')
          .waitFor();
        expect(
          await dialog.getByRole('button', { name: 'Continue' }).isEnabled(),
        ).toBe(true);

        // After the permission is back, Check again shows the name and photo.
        usersListAllowed = true;
        await hint.getByRole('button', { name: 'Check again' }).click();
        await row.getByRole('button', { name: 'Remove Alex Morgan' }).waitFor();
        await hint.waitFor({ state: 'detached' });
        const photo = row.locator('img');
        expect(await photo.getAttribute('src')).toBe(
          'https://avatars.slack-edge.com/fake/alex.png',
        );
        await expect
          .poll(() =>
            photo.evaluate((image: HTMLImageElement) => image.naturalWidth),
          )
          .toBeGreaterThan(0);
      } finally {
        usersListAllowed = true;
        await page.close();
      }
    }, 90_000);

    it('item 4 adds approvers from a searchable checkbox dropdown and saves them for the conversation', async () => {
      const opened = await openDialog('Picked approvers');
      const { page, agent, account } = opened;
      let second: Awaited<ReturnType<typeof openDialog>> | undefined;
      try {
        const { dialog, next } = await startDialog(opened, /room-03/);
        const row = dialog.getByRole('region', {
          name: 'engineering-room-03',
        });
        await row.getByText('Needs an approver').waitFor();
        expect(await next.isDisabled()).toBe(true);

        // Search, tick two people and add them together.
        await row.getByRole('combobox', { name: 'Add approvers' }).click();
        await page
          .getByRole('combobox', { name: 'Search by name or @name' })
          .fill('rob');
        const robin = page.getByRole('option', { name: 'Robin Lee' });
        const robert = page.getByRole('option', { name: 'Robert Chen' });
        await robin.waitFor();
        expect(await page.getByRole('option').count()).toBe(2);
        expect(
          await page.getByRole('button', { name: 'Add (0)' }).isDisabled(),
        ).toBe(true);
        await robin.click();
        await robert.click();
        expect(await robin.getAttribute('aria-checked')).toBe('true');
        await page.getByRole('button', { name: 'Add (2)' }).click();
        await row.getByRole('button', { name: 'Remove Robin Lee' }).waitFor();
        await row.getByRole('button', { name: 'Remove Robert Chen' }).waitFor();

        // People already in the row show ticked and cannot be picked twice.
        await row.getByRole('combobox', { name: 'Add approvers' }).click();
        const taken = page.getByRole('option', { name: 'Robin Lee' });
        expect(await taken.getAttribute('aria-checked')).toBe('true');
        expect(await taken.getAttribute('aria-disabled')).toBe('true');
        await page.keyboard.press('Escape');

        // Remove one, then save: the kept person is stored by name.
        await row.getByRole('button', { name: 'Remove Robin Lee' }).click();
        await next.click();
        await dialog.getByRole('button', { name: 'Save installation' }).click();
        await dialog.waitFor({ state: 'hidden' });
        const stored = await page.request.get(`${origin}/ui/api/conversations`);
        const conversation = (await stored.json()).conversations.find(
          (item: { title: string; providerAccountId: string }) =>
            item.title === 'engineering-room-03' &&
            item.providerAccountId === account.id,
        );
        const approvers = await page.request.get(
          `${origin}/ui/api/conversations/${encodeURIComponent(conversation.id)}/approvers`,
        );
        expect((await approvers.json()).approvers).toEqual([
          { externalUserId: 'U33333333', displayName: 'Robert Chen' },
        ]);
        expect(
          (
            await (
              await page.request.get(
                `${origin}/ui/api/agents/${encodeURIComponent(agent.id)}/conversation-installs`,
              )
            ).json()
          ).installs,
        ).toHaveLength(1);

        // When Slack cannot list members, a typed ID is checked before it is added.
        failMemberPages = true;
        second = await openDialog('Typed approvers');
        const typed = await startDialog(second, /room-04/);
        const typedRow = typed.dialog.getByRole('region', {
          name: 'engineering-room-04',
        });
        const field = typedRow.getByLabel('Approver member ID');
        await field.fill('U99999999');
        await typedRow
          .getByRole('button', { name: 'Add', exact: true })
          .click();
        await typedRow
          .getByRole('alert')
          .getByText(/Not in this conversation: U99999999/)
          .waitFor();
        expect(
          await typedRow.getByRole('button', { name: /^Remove/ }).count(),
        ).toBe(0);
        expect(await typed.next.isDisabled()).toBe(true);
        await field.fill('U22222222');
        await typedRow
          .getByRole('button', { name: 'Add', exact: true })
          .click();
        await typedRow
          .getByRole('button', { name: 'Remove U22222222' })
          .waitFor();
        expect(await typed.next.isEnabled()).toBe(true);
      } finally {
        failMemberPages = false;
        await page.close();
        await second?.page.close();
      }
    }, 120_000);
  },
);
