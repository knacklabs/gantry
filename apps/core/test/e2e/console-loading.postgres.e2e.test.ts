import type { Page } from 'playwright-core';
import { expect, it } from 'vitest';

import { checkTableScroll } from '../harness/console-table-scroll.js';
import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import type { AppId } from '@core/domain/app/app.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

async function checkDelayedRead(
  page: Page,
  matches: (url: URL) => boolean,
  open: () => Promise<unknown>,
  label: string,
  whilePending?: () => Promise<void>,
) {
  const gate = Promise.withResolvers<void>();
  await page.route(
    matches,
    async (route) => {
      await gate.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const busy = page.locator('[aria-busy="true"]').filter({
    has: page.getByText(label, { exact: true }),
  });
  try {
    await Promise.all([
      page.waitForRequest((request) => matches(new URL(request.url()))),
      open(),
    ]);
    await whilePending?.();
    await busy.getByText(label, { exact: true }).waitFor();
    await busy.locator('[data-slot="skeleton"]').first().waitFor();
  } finally {
    gate.resolve();
  }
  await busy.waitFor({ state: 'hidden' });
}

// reason: the signed-in browser needs an isolated Postgres database.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Delayed navigation keeps the same document',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      const { personId } = await new PostgresPersonIdentityRepository(
        runtime.service.db,
      ).resolveIdentity({
        appId: 'default' as AppId,
        provider: 'app',
        externalUserId: 'dispatch',
        displayName: 'Sam Lee',
        evidenceType: 'web_user',
        createIfMissing: true,
      });
      if (!personId) throw new Error('Dispatch contact was not created');

      await page.goto(`${origin}/ui/profile`);
      const people = page.getByRole('link', { name: 'People', exact: true });
      await people.waitFor();
      const documents: string[] = [];
      page.on('request', (request) => {
        if (
          request.resourceType() === 'document' &&
          request.frame() === page.mainFrame()
        ) {
          documents.push(request.url());
        }
      });
      await page.evaluate(() => Reflect.set(window, 'consoleMarker', true));
      async function checkStop(path: string, title: string) {
        await page
          .getByRole('heading', { level: 1, name: title, exact: true })
          .waitFor();
        expect(new URL(page.url()).pathname).toBe(path);
        expect(documents).toEqual([]);
        expect(
          await page.evaluate(() => Reflect.get(window, 'consoleMarker')),
        ).toBe(true);
      }

      const directory = page.getByRole('region', { name: 'People' });
      let pendingHeight = 0;
      await checkDelayedRead(
        page,
        (url) => url.pathname === '/ui/api/people',
        () => people.click(),
        'Loading people',
        async () => {
          await directory.getByText('Loading people').waitFor();
          pendingHeight = await directory.evaluate((node) => node.clientHeight);
          expect(await directory.getByText(/No people/).count()).toBe(0);
        },
      );
      const person = page.getByRole('link', { name: /Sam Lee/ });
      await person.waitFor();
      expect(await directory.evaluate((node) => node.clientHeight)).toBe(
        pendingHeight,
      );
      const search = page.getByRole('textbox', { name: 'Search people' });
      await search.fill('unknown contact');
      await search.press('Enter');
      await directory.getByText('No people match these filters.').waitFor();
      expect(await directory.evaluate((node) => node.clientHeight)).toBe(
        pendingHeight,
      );
      await search.fill('Sam Lee');
      await search.press('Enter');
      await person.waitFor();
      await checkStop('/ui/people', 'People');
      await person.click();
      await checkStop(`/ui/people/${encodeURIComponent(personId)}`, 'Sam Lee');

      await checkDelayedRead(
        page,
        (url) => url.pathname === '/ui/api/model-providers',
        () => page.getByRole('link', { name: 'Model providers' }).click(),
        'Loading providers',
      );
      await page.getByText('OpenAI', { exact: true }).waitFor();
      await checkStop('/ui/providers', 'Model providers');
    }),
  60_000,
);

// reason: built-in and custom roles come from the signed-in Postgres runtime.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Custom roles show loading, page server results and retain URL context',
  () =>
    withSignedInConsole(async ({ page, origin }) => {
      const pager = page.getByRole('navigation', {
        name: 'Custom roles pagination',
      });
      const customRoles = page.getByRole('region', { name: 'Custom roles' });
      const skeleton = customRoles.locator('[data-slot="skeleton"]').first();
      let loadingHeight = 0;
      const minimumFrameHeight = async () =>
        customRoles.evaluate((node) => {
          const root = document.documentElement;
          const styles = getComputedStyle(node);
          const rem = parseFloat(getComputedStyle(root).fontSize);
          return (
            rem *
            (10 * parseFloat(styles.getPropertyValue('--table-row-height')) +
              parseFloat(styles.getPropertyValue('--table-header-height')))
          );
        });
      await checkDelayedRead(
        page,
        (url) =>
          url.pathname === '/ui/api/roles' &&
          url.searchParams.get('kind') === 'custom',
        () => page.goto(`${origin}/ui/roles`),
        'Loading custom roles',
        async () => {
          await page
            .getByRole('button', { name: /Built-in Generalist/ })
            .waitFor();
          await customRoles.getByText('Loading custom roles').waitFor();
          await skeleton.waitFor({ state: 'visible' });
          expect(await pager.getByText(/0 records/).isVisible()).toBe(false);
          loadingHeight = await customRoles.evaluate(
            (node) => node.clientHeight,
          );
          expect(loadingHeight).toBeGreaterThanOrEqual(
            Math.floor(await minimumFrameHeight()),
          );
          expect(await page.getByText('No custom roles yet.').isVisible()).toBe(
            false,
          );
        },
      );
      await page.getByText('No custom roles yet.').waitFor();
      await skeleton.waitFor({ state: 'hidden' });
      expect(
        await pager
          .getByRole('button', { name: 'Page 1' })
          .getAttribute('aria-current'),
      ).toBe('page');
      expect(await customRoles.evaluate((node) => node.clientHeight)).toBe(
        loadingHeight,
      );
      const pageSize = pager.getByRole('combobox', { name: 'Rows per page' });
      expect(await pageSize.innerText()).toBe('10');

      const csrf = (await page.context().cookies()).find(
        (cookie) => cookie.name === 'gantry_csrf',
      )?.value;
      if (!csrf)
        throw new Error('The Console sign-in did not set a CSRF cookie.');
      const headers = { origin, 'x-csrf-token': csrf };
      const names = Array.from(
        { length: 21 },
        (_, index) =>
          (index < 10 ? 'Design ' : 'Support ') +
          String(index).padStart(2, '0'),
      );
      for (const name of names) {
        const response = await page.request.post(`${origin}/ui/api/roles`, {
          headers,
          data: { name, prompt: `Instructions for ${name}` },
        });
        expect(response.status(), await response.text()).toBe(201);
      }

      await page.reload();
      const roleNames = () =>
        expect.poll(
          () =>
            customRoles
              .getByRole('cell', { name: /^(Design|Support) / })
              .allTextContents(),
          { timeout: 10000 },
        );
      await roleNames().toEqual(names.slice(0, 10));

      await pager.getByRole('button', { name: 'Page 2' }).click();
      await roleNames().toEqual(names.slice(10, 20));
      await pager.getByRole('button', { name: 'Previous page' }).click();
      await roleNames().toEqual(names.slice(0, 10));
      await pager.getByRole('button', { name: 'Page 2' }).click();
      await roleNames().toEqual(names.slice(10, 20));
      await pager.getByRole('button', { name: 'Next page' }).click();
      await roleNames().toEqual(names.slice(20));
      expect(
        await pager.getByRole('button', { name: 'Next page' }).isDisabled(),
      ).toBe(true);

      await checkScreen(page, {
        name: 'console-custom-roles',
        path: `${origin}/ui/roles?page=3&pageSize=10`,
      });

      await pageSize.click();
      await page.getByRole('option', { name: '25', exact: true }).click();
      await roleNames().toEqual(names);
      await checkTableScroll(
        customRoles,
        pager,
        customRoles.getByRole('row').filter({ hasText: 'Support 20' }),
      );
      expect(new URL(page.url()).searchParams.get('page')).toBe('1');
      expect(new URL(page.url()).searchParams.get('pageSize')).toBe('25');

      await page.reload();
      await roleNames().toEqual(names);
      await pageSize.click();
      await page.getByRole('option', { name: '10', exact: true }).click();
      await pager.getByRole('button', { name: 'Page 3' }).click();
      const search = page.getByRole('textbox', { name: 'Search custom roles' });
      await search.fill('Support');
      await roleNames().toEqual(names.slice(10, 20));
      expect(new URL(page.url()).searchParams.get('page')).toBe('1');
      await pager.getByRole('button', { name: 'Page 2' }).click();
      await roleNames().toEqual(names.slice(20));
      expect(
        await page
          .getByRole('button', { name: /Built-in Generalist/ })
          .isVisible(),
      ).toBe(true);

      await customRoles
        .getByRole('button', { name: 'Actions for Support 20' })
        .click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      await page.getByRole('button', { name: 'Delete role' }).click();
      await roleNames().toEqual(names.slice(10, 20));
      expect(new URL(page.url()).searchParams.get('page')).toBe('1');

      await search.fill('nothing matches');
      await customRoles.getByText('No matching custom roles.').waitFor();
      expect(new URL(page.url()).searchParams.get('page')).toBe('1');
      expect(new URL(page.url()).searchParams.get('pageSize')).toBe('10');
      await page.reload();
      await customRoles.getByText('No matching custom roles.').waitFor();
      expect(await search.inputValue()).toBe('nothing matches');
      expect(new URL(page.url()).searchParams.get('pageSize')).toBe('10');
    }),
  60_000,
);

// reason: the signed-in browser reads real empty directories from Postgres.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Jobs, Conversations and Archives keep their controls on empty pages',
  () =>
    withSignedInConsole(async ({ page, origin }) => {
      for (const [path, label, loading, empty] of [
        ['jobs', 'Jobs', 'Loading jobs', 'No jobs yet.'],
        [
          'conversations',
          'Conversations',
          'Loading conversations',
          'No conversations yet.',
        ],
        [
          'settings/archives',
          'Archives',
          'Loading archived data',
          'No archived data',
        ],
      ] as const) {
        const directory = page.getByRole('region', { name: label });
        await checkDelayedRead(
          page,
          (url) => url.pathname === '/ui/api/' + label.toLowerCase(),
          () => page.goto(origin + '/ui/' + path),
          loading,
          async () => {
            await directory.getByText(loading).waitFor();
            expect(await directory.getByText(empty).count()).toBe(0);
          },
        );
        await directory.getByText(empty).waitFor();
        const pager = page.getByRole('navigation', {
          name: label + ' pagination',
        });
        expect(
          await pager
            .getByRole('combobox', { name: 'Rows per page' })
            .innerText(),
        ).toBe('10');
        expect(
          await pager.getByRole('button', { name: 'Next page' }).isDisabled(),
        ).toBe(true);
      }
    }),
  60000,
);
