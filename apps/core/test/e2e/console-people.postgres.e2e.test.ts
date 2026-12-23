import path from 'node:path';

import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Response,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import type { AppId } from '@core/domain/app/app.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import {
  seedPeopleRoles,
  type PeopleRolesFixture,
} from '../harness/people-roles-seed.js';

const APP_ID = 'default' as AppId;
const PEOPLE_API_PATH = '/ui/api/people';
const LAST_PERSON_NAME = 'Zulu provider member U-people-last';

type DirectoryPage = {
  people: Array<{ id: string }>;
  nextCursor: string | null;
};

type SeededPeople = {
  lastPersonId: string;
  lastPersonName: string;
};

async function seedPeople(
  runtime: PostgresIntegrationRuntime,
): Promise<SeededPeople> {
  const people = new PostgresPersonIdentityRepository(runtime.service.db);
  for (let number = 0; number < 200; number += 1) {
    await people.resolveIdentity({
      appId: APP_ID,
      provider: 'app',
      externalUserId: `people-${String(number).padStart(3, '0')}`,
      displayName: `Recorded person ${String(number).padStart(3, '0')}`,
      evidenceType: 'web_user',
      createIfMissing: true,
    });
  }
  const last = await people.resolveIdentity({
    appId: APP_ID,
    provider: 'slack',
    providerAccountId: 'people-slack-account',
    externalUserId: 'U-people-last',
    displayName: LAST_PERSON_NAME,
    evidenceType: 'provider_user',
    createIfMissing: true,
  });
  if (!last.personId) throw new Error('The seeded last person has no id.');

  // Put all seeded people on a stable first-page boundary. Rows made later
  // (the role people, the AI employees' service rows and the local console
  // row from the browser sign-in) are newer. The People page hides the
  // service and local console rows, so the last person stays on page 2.
  await runtime.service.pool.query(
    `UPDATE users
        SET updated_at = CASE
          WHEN id = $1 THEN $2::timestamptz
          ELSE $3::timestamptz
        END
      WHERE app_id = $4`,
    [
      last.personId,
      '2019-01-01T00:00:00.000Z',
      '2020-01-01T00:00:00.000Z',
      APP_ID,
    ],
  );

  return { lastPersonId: last.personId, lastPersonName: LAST_PERSON_NAME };
}

/** The roles story seed, made after seedPeople so its people are newer. */
async function seedRoles(
  runtime: PostgresIntegrationRuntime,
): Promise<PeopleRolesFixture> {
  return seedPeopleRoles(runtime, { appId: APP_ID });
}

async function readDirectoryPage(response: Response): Promise<DirectoryPage> {
  return (await response.json()) as DirectoryPage;
}

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console people (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let origin: string;
    let seeded: SeededPeople;
    let roles: PeopleRolesFixture;

    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_people',
      });
      seeded = await seedPeople(runtime);
      roles = await seedRoles(runtime);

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
        token: 'console-people-test',
        appId: APP_ID,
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
    }, 90_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    async function openAuthenticatedPage(): Promise<{
      context: BrowserContext;
      page: Page;
    }> {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const { createLocalAuthorizationUrl } =
        await import('@core/control/server/routes/browser-auth.js');
      await page.goto(
        await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
      );
      // Sign-in lands on /ui/, which may move on to onboarding.
      await page.waitForURL(
        (url) => url.origin === origin && !url.pathname.startsWith('/ui/auth/'),
      );
      return { context, page };
    }

    it('item 6 shows a person beyond the first directory page and its linked provider identity', async () => {
      const { context, page } = await openAuthenticatedPage();
      try {
        const directoryRequests: URL[] = [];
        const directoryResponses: Response[] = [];
        page.on('request', (request) => {
          const url = new URL(request.url());
          if (request.method() === 'GET' && url.pathname === PEOPLE_API_PATH) {
            directoryRequests.push(url);
          }
        });
        page.on('response', (response) => {
          const url = new URL(response.url());
          if (
            response.request().method() === 'GET' &&
            url.pathname === PEOPLE_API_PATH
          ) {
            directoryResponses.push(response);
          }
        });

        await page.goto(`${origin}/ui/people`);
        await page
          .getByRole('heading', { name: 'People', exact: true })
          .waitFor();
        await expect
          .poll(() => directoryResponses.length, { timeout: 10_000 })
          .toBe(2);

        const firstPage = await readDirectoryPage(directoryResponses[0]!);
        const secondPage = await readDirectoryPage(directoryResponses[1]!);
        expect(firstPage.nextCursor).toBeTruthy();
        expect(secondPage.nextCursor).toBeNull();
        expect(
          directoryRequests.map((url) => url.searchParams.get('cursor')),
        ).toEqual([null, firstPage.nextCursor]);
        expect(
          firstPage.people.some((person) => person.id === seeded.lastPersonId),
        ).toBe(false);
        expect(
          secondPage.people.some((person) => person.id === seeded.lastPersonId),
        ).toBe(true);
        const total = firstPage.people.length + secondPage.people.length;
        await page
          .getByText(
            `${total} of ${total} people shown. Approvers answer an AI employee's approval requests in their channel.`,
            {
              exact: true,
            },
          )
          .waitFor();

        const search = page.getByRole('textbox', { name: 'Search people' });
        await search.fill(seeded.lastPersonName);
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        const lastPersonLink = page.getByRole('link', {
          name: new RegExp(seeded.lastPersonName),
        });
        await lastPersonLink.waitFor();
        await page
          .getByText(
            `1 of ${total} people shown. Approvers answer an AI employee's approval requests in their channel.`,
            { exact: true },
          )
          .waitFor();

        await lastPersonLink.click();
        await page.waitForURL(
          `${origin}/ui/people/${encodeURIComponent(seeded.lastPersonId)}`,
        );
        await page
          .getByRole('heading', { name: seeded.lastPersonName, exact: true })
          .waitFor();
        await page
          .getByRole('heading', { name: 'Accounts', exact: true })
          .waitFor();
        // The back button is a compact button, not a bar across the page.
        const widths = await page.getByRole('main').evaluate((main) => {
          const back = main.querySelector('a[href^="/ui/people"]');
          return {
            back: back!.getBoundingClientRect().width,
            main: main.getBoundingClientRect().width,
          };
        });
        expect(widths.back).toBeLessThan(widths.main / 4);
        const providerIdentity = page
          .locator('article')
          .filter({ hasText: seeded.lastPersonName });
        await providerIdentity
          .getByText(seeded.lastPersonName, { exact: true })
          .waitFor();
        await providerIdentity.getByText('Slack', { exact: true }).waitFor();
        await page
          .getByText(`Gantry person ID: ${seeded.lastPersonId}`, {
            exact: true,
          })
          .waitFor();

        await checkScreen(page, {
          name: 'console-people',
          path: `${origin}/ui/people`,
        });
        await checkScreen(page, {
          name: 'console-person',
          path: `${origin}/ui/people/${encodeURIComponent(seeded.lastPersonId)}`,
        });
      } finally {
        await context.close();
      }
    }, 90_000);

    it('item 6 stops a repeated directory cursor with an actionable partial-load alert and recovers on retry', async () => {
      const { context, page } = await openAuthenticatedPage();
      const routePattern = `${origin}${PEOPLE_API_PATH}**`;
      let corruptOneLaterPage = true;
      let repeatedCursor: string | null = null;
      let originalLaterNextCursor: string | null = null;
      try {
        const directoryRequests: URL[] = [];
        page.on('request', (request) => {
          const url = new URL(request.url());
          if (request.method() === 'GET' && url.pathname === PEOPLE_API_PATH) {
            directoryRequests.push(url);
          }
        });
        await page.route(routePattern, async (route) => {
          const requestUrl = new URL(route.request().url());
          const cursor = requestUrl.searchParams.get('cursor');
          if (!cursor || !corruptOneLaterPage) {
            await route.continue();
            return;
          }
          const response = await route.fetch();
          const pageBody = (await response.json()) as DirectoryPage;
          repeatedCursor = cursor;
          originalLaterNextCursor = pageBody.nextCursor;
          corruptOneLaterPage = false;
          await route.fulfill({
            response,
            json: { ...pageBody, nextCursor: cursor },
          });
        });

        await page.goto(`${origin}/ui/people`);
        const alert = page
          .getByRole('alert')
          .getByText('The directory could not be fully loaded', {
            exact: true,
          });
        await alert.waitFor();
        await page
          .getByRole('alert')
          .getByRole('button', { name: 'Retry', exact: true })
          .waitFor();
        // The local console row is no longer listed; wait for a seeded person.
        await page
          .getByRole('link', { name: /Recorded person/ })
          .first()
          .waitFor();
        expect(
          await page.getByText(/^\d+ of \d+ people shown\. /).count(),
        ).toBe(0);
        expect(directoryRequests).toHaveLength(2);
        expect(repeatedCursor).not.toBeNull();
        expect(originalLaterNextCursor).not.toBe(repeatedCursor);
        expect(
          directoryRequests.map((url) => url.searchParams.get('cursor')),
        ).toEqual([null, repeatedCursor]);

        await page
          .getByRole('alert')
          .getByRole('button', { name: 'Retry', exact: true })
          .click();
        await page.getByText(/^\d+ of \d+ people shown\. /).waitFor();
        await alert.waitFor({ state: 'hidden' });
        expect(directoryRequests).toHaveLength(4);
        expect(
          directoryRequests
            .slice(2)
            .map((url) => url.searchParams.get('cursor')),
        ).toEqual([null, repeatedCursor]);

        const search = page.getByRole('textbox', { name: 'Search people' });
        await search.fill(seeded.lastPersonName);
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        await page
          .getByRole('link', { name: new RegExp(seeded.lastPersonName) })
          .waitFor();
      } finally {
        await page.unroute(routePattern);
        await context.close();
      }
    }, 90_000);

    async function searchPeople(page: Page, text: string) {
      const search = page.getByRole('textbox', { name: 'Search people' });
      const button = page.getByRole('button', { name: 'Search', exact: true });
      // The draft resyncs to the address after each search, so retry the
      // fill and submit until this query is in the address.
      await expect
        .poll(
          async () => {
            await search.fill(text);
            await button.click();
            return new URL(page.url()).searchParams.get('q');
          },
          { timeout: 10_000 },
        )
        .toBe(text);
      await page
        .getByText(new RegExp(`^\\d+ of \\d+ people shown\\. `))
        .waitFor();
    }

    function personLink(page: Page, name: string) {
      // Person links only: AI employee chips in the row link to /agents/.
      return page.locator('a[href*="/people/"]', { hasText: name });
    }

    function personRow(page: Page, name: string) {
      return page.getByRole('row').filter({
        has: page.locator('a[href*="/people/"]', { hasText: name }),
      });
    }

    it('item 1 lists only real people and hides AI employees, the console account and deleted employees', async () => {
      const { context, page } = await openAuthenticatedPage();
      try {
        const responses: Response[] = [];
        page.on('response', (response) => {
          if (new URL(response.url()).pathname === PEOPLE_API_PATH)
            responses.push(response);
        });
        await page.goto(`${origin}/ui/people`);
        await page.getByText(/^\d+ of \d+ people shown\. /).waitFor();

        for (const person of [roles.approver, roles.member, roles.hosted]) {
          await searchPeople(page, person.name);
          await expect
            .poll(() =>
              personLink(page, person.name).first().getAttribute('href'),
            )
            .toContain(`/people/${encodeURIComponent(person.id)}`);
        }
        for (const name of [
          ...roles.employees.map((employee) => employee.name),
          roles.deletedEmployee.name,
          'Local console',
        ]) {
          await searchPeople(page, name);
          expect(await personLink(page, name).count(), name).toBe(0);
        }

        const texts = await Promise.all(responses.map((r) => r.text()));
        for (const id of [...roles.servicePersonIds, 'local-console:default'])
          for (const text of texts) expect(text).not.toContain(`"${id}"`);
      } finally {
        await context.close();
      }
    }, 90_000);

    it('item 2 shows Approver for the employees the role applies to', async () => {
      const { context, page } = await openAuthenticatedPage();
      try {
        await page.goto(`${origin}/ui/people`);
        await searchPeople(page, roles.approver.name);
        const row = personRow(page, roles.approver.name);
        const [donna, harvey] = roles.employees;
        await row.getByText('Approver', { exact: true }).waitFor();
        await row
          .getByText(`for ${donna.name} and ${harvey.name}`, { exact: true })
          .waitFor();
        await row.getByRole('link', { name: harvey.name }).waitFor();
        await row.getByRole('link', { name: donna.name }).click();
        await page.waitForURL(
          (url) =>
            url.pathname === `/ui/agents/${encodeURIComponent(donna.id)}`,
        );
      } finally {
        await context.close();
      }
    }, 90_000);

    it('item 3 shows each channel with its provider and when the person was last active', async () => {
      const { context, page } = await openAuthenticatedPage();
      try {
        await page.goto(`${origin}/ui/people`);
        await searchPeople(page, roles.approver.name);
        const row = personRow(page, roles.approver.name);
        for (const channelName of [roles.channelName, 'Direct message']) {
          const channel = row
            .getByRole('listitem')
            .filter({ hasText: channelName });
          await channel.getByText('Slack', { exact: true }).waitFor();
          await channel
            .getByText(roles.workspaceName, { exact: true })
            .waitFor();
          await channel.getByText(channelName, { exact: true }).waitFor();
        }
        // The seed puts the newest message two whole hours before the run.
        await row.getByText('2 hours ago', { exact: true }).waitFor();
        const seededDate = new Intl.DateTimeFormat('en-GB', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }).format(new Date(roles.approverDirectAt));
        await row.getByText(seededDate, { exact: true }).waitFor();

        const unused = new URL(page.url());
        unused.searchParams.set('provider', 'telegram');
        await page.goto(unused.toString());
        await page
          .getByText('No people match these filters.', { exact: true })
          .waitFor();
        expect(await personLink(page, roles.approver.name).count()).toBe(0);

        await page.getByRole('combobox', { name: 'Channel provider' }).click();
        await page.getByRole('option', { name: 'Slack', exact: true }).click();
        await personLink(page, roles.approver.name).waitFor();
        expect(new URL(page.url()).searchParams.get('provider')).toBe('slack');
      } finally {
        await context.close();
      }
    }, 90_000);

    it('item 4 shows each approver role per employee and channel on the person page', async () => {
      const { context, page } = await openAuthenticatedPage();
      try {
        await page.goto(`${origin}/ui/people`);
        await searchPeople(page, roles.approver.name);
        await personLink(page, roles.approver.name).click();
        await page.waitForURL(
          `${origin}/ui/people/${encodeURIComponent(roles.approver.id)}`,
        );
        const [donna, harvey] = roles.employees;
        await page
          .getByRole('heading', { name: roles.approver.name, exact: true })
          .waitFor();
        await page
          .getByText(
            `Approver for ${donna.name} and ${harvey.name} · Last active 2 hours ago`,
            { exact: true },
          )
          .waitFor();
        await page
          .getByRole('heading', {
            name: 'AI employees and channels',
            exact: true,
          })
          .waitFor();
        const table = page.getByRole('table', {
          name: 'AI employees and channels',
        });
        for (const [employee, channelName, role] of [
          [donna, roles.channelName, 'Approver'],
          [harvey, roles.channelName, 'Approver'],
          [donna, 'Direct message', 'Member'],
        ] as const) {
          const row = table
            .getByRole('row')
            .filter({ hasText: employee.name })
            .filter({ hasText: channelName });
          await row.getByText(role, { exact: true }).waitFor();
          await row.getByText('Slack', { exact: true }).waitFor();
        }
        expect(await table.getByRole('row').count()).toBe(4);

        await page
          .getByRole('heading', { name: 'Accounts', exact: true })
          .waitFor();
        await page
          .locator('article')
          .filter({ hasText: roles.approver.name })
          .getByText('Slack', { exact: true })
          .waitFor();

        await table
          .getByRole('row')
          .filter({ hasText: roles.channelName })
          .getByRole('link', { name: donna.name })
          .click();
        await page.waitForURL(
          (url) =>
            url.pathname === `/ui/agents/${encodeURIComponent(donna.id)}`,
        );
      } finally {
        await context.close();
      }
    }, 90_000);

    it('item 5 shows a person who approves in no channel as Member', async () => {
      const { context, page } = await openAuthenticatedPage();
      try {
        await page.goto(`${origin}/ui/people`);
        await searchPeople(page, roles.member.name);
        const member = personRow(page, roles.member.name);
        await member.getByText('Member', { exact: true }).waitFor();
        await member
          .getByRole('link', { name: roles.employees[0].name })
          .waitFor();

        await searchPeople(page, roles.hosted.name);
        const hosted = personRow(page, roles.hosted.name);
        await hosted.getByText('Member', { exact: true }).waitFor();
        await hosted.getByText('None yet', { exact: true }).waitFor();
      } finally {
        await context.close();
      }
    }, 90_000);
  },
);
