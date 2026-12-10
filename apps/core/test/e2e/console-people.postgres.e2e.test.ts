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

  // Put all seeded people on a stable first-page boundary. The local-console
  // administrator is created by the real browser sign-in after this and may
  // add one extra record without changing which seeded person is last.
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

    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_people',
      });
      seeded = await seedPeople(runtime);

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
      await page.waitForURL(
        (url) => url.origin === origin && url.pathname === '/ui',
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
          .getByText(`${total} of ${total} recorded identities shown`, {
            exact: true,
          })
          .waitFor();

        const search = page.getByRole('textbox', { name: 'Search people' });
        await search.fill(seeded.lastPersonName);
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        const lastPersonLink = page.getByRole('link', {
          name: new RegExp(seeded.lastPersonName),
        });
        await lastPersonLink.waitFor();
        await page
          .getByText(`1 of ${total} recorded identities shown`, { exact: true })
          .waitFor();

        await lastPersonLink.click();
        await page.waitForURL(
          `${origin}/ui/people/${encodeURIComponent(seeded.lastPersonId)}`,
        );
        await page
          .getByRole('heading', { name: seeded.lastPersonName, exact: true })
          .waitFor();
        await page
          .getByRole('heading', { name: 'Provider identities', exact: true })
          .waitFor();
        const providerIdentity = page
          .locator('article')
          .filter({ hasText: seeded.lastPersonName });
        await providerIdentity
          .getByText(seeded.lastPersonName, { exact: true })
          .waitFor();
        await providerIdentity.getByText('slack', { exact: true }).waitFor();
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
        await page.getByRole('link', { name: /Local console/ }).waitFor();
        expect(
          await page
            .getByText(/^\d+ of \d+ recorded identities shown$/)
            .count(),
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
        await page
          .getByText(/^\d+ of \d+ recorded identities shown$/)
          .waitFor();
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
  },
);
