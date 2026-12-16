import { expect, it } from 'vitest';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import type { AppId } from '@core/domain/app/app.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

// reason: these directories use the signed-in Postgres runtime.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'People fills the available height',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      const people = new PostgresPersonIdentityRepository(runtime.service.db);
      for (let i = 1; i <= 51; i++) {
        await people.resolveIdentity({
          appId: 'default' as AppId,
          provider: 'app',
          externalUserId: 'staff-' + i,
          displayName: 'Staff ' + String(i).padStart(2, '0'),
          evidenceType: 'web_user',
          createIfMissing: true,
        });
      }
      await page.goto(origin + '/ui/people?q=Staff');
      const region = page.getByRole('region', { name: 'People' });
      const links = region.getByRole('link');
      const button = (name: string) =>
        page.getByRole('button', { name, exact: true });
      const previous = button('Previous page');
      const next = button('Next page');
      const size = page.getByRole('combobox', { name: 'Rows per page' });
      const top = (el: typeof region) =>
        el.evaluate((node) => node.getBoundingClientRect().top);
      await region.getByText('Staff 01').waitFor();
      expect(await links.count()).toBe(10);
      expect(await previous.isDisabled()).toBe(true);
      for (const height of [1100, 1300]) {
        await page.setViewportSize({ width: 1440, height });
        await expect
          .poll(async () =>
            Math.abs(
              height -
                (await region.evaluate(
                  (node) => node.getBoundingClientRect().bottom,
                )) -
                (await page
                  .getByRole('navigation', { name: 'People pagination' })
                  .evaluate((node) => node.offsetHeight)),
            ),
          )
          .toBeLessThan(36);
      }
      await button('Page 3').click();
      await region.getByText('Staff 21').waitFor();
      await size.click();
      await page.getByRole('option', { name: '25' }).click();
      await region.getByText('Staff 01').waitFor();
      expect(await links.count()).toBe(25);
      const heading = region.getByRole('columnheader', { name: /Person/i });
      const before = [await top(heading), await top(next)];
      await region.focus();
      await page.keyboard.press('End');
      await expect
        .poll(() => region.evaluate((node) => node.scrollTop))
        .toBeGreaterThan(0);
      expect([await top(heading), await top(next)]).toEqual(before);
      await next.click();
      await region.getByText('Staff 26').waitFor();
      expect(await links.last().innerText()).toContain('Staff 50');
      await next.click();
      await region.getByText('Staff 51').waitFor();
      expect(await links.count()).toBe(1);
      expect(await next.isDisabled()).toBe(true);
      await previous.click();
      await region.getByText('Staff 26').waitFor();
      await heading.getByRole('button').click();
      await region.getByText('Staff 51').waitFor();
      await size.click();
      await page.getByRole('option', { name: '50' }).click();
      await region.getByText('Staff 02').waitFor();
      expect(await links.count()).toBe(50);
      expect(await links.first().innerText()).toContain('Staff 51');
      await page.setViewportSize({ width: 375, height: 620 });
      async function checkMinimum() {
        const dimensions = await region.evaluate((node) => {
          const root = document.documentElement;
          const styles = getComputedStyle(node);
          const rem = parseFloat(getComputedStyle(root).fontSize);
          return {
            height: node.clientHeight,
            minimum:
              rem *
              (10 * parseFloat(styles.getPropertyValue('--table-row-height')) +
                parseFloat(styles.getPropertyValue('--table-header-height'))),
            overflow: root.scrollWidth - root.clientWidth,
          };
        });
        expect(dimensions.height).toBeGreaterThanOrEqual(
          Math.floor(dimensions.minimum),
        );
        expect(dimensions.overflow).toBe(0);
      }
      await checkMinimum();
      const search = page.getByRole('textbox', { name: 'Search people' });
      await next.click();
      await region.getByText('Staff 01').waitFor();
      await search.fill('Staff ');
      await search.press('Enter');
      await region.getByText('Staff 51').waitFor();
      expect(await links.count()).toBe(50);
      await search.fill('no matching identity');
      await search.press('Enter');
      await region.getByText('No people match these filters.').waitFor();
      await checkMinimum();
      expect(await button('Page 1').getAttribute('aria-current')).toBe('page');
      expect(await previous.isDisabled()).toBe(true);
      expect(await next.isDisabled()).toBe(true);
      // The router omits the default page from the URL.
      expect(new URL(page.url()).searchParams.has('page')).toBe(false);
    }),
  60000,
);

// reason: the signed-in browser reads real empty directories from Postgres.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Jobs, Conversations and Archives keep their controls on empty pages',
  () =>
    withSignedInConsole(async ({ page, origin }) => {
      for (const [path, label, empty] of [
        ['jobs', 'Jobs', 'No jobs yet.'],
        ['conversations', 'Conversations', 'No conversations yet.'],
        ['settings/archives', 'Archives', 'No archived data'],
      ] as const) {
        await page.goto(origin + '/ui/' + path);
        await page
          .getByRole('region', { name: label })
          .getByText(empty)
          .waitFor();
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
