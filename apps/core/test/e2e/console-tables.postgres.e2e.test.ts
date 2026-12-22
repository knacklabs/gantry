import { expect, it } from 'vitest';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import type { AppId } from '@core/domain/app/app.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import type { ConversationId } from '@core/domain/conversation/conversation.js';
import type { ProviderAccountId } from '@core/domain/provider/provider.js';
import {
  seedHistoryAccount,
  withSignedInConsole,
} from '../harness/signed-in-console.js';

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
      const scrollDown = async () => {
        await region.evaluate((node) => {
          node.scrollTop = node.scrollHeight;
        });
        expect(await region.evaluate((node) => node.scrollTop)).toBeGreaterThan(
          0,
        );
      };
      const atStart = () =>
        expect.poll(() => region.evaluate((node) => node.scrollTop)).toBe(0);
      await scrollDown();
      await size.click();
      await page.getByRole('option', { name: '25' }).click();
      await expect.poll(() => links.count()).toBe(25);
      await atStart();
      await scrollDown();
      await heading.getByRole('button').click();
      await region.getByText('Staff 01').waitFor();
      await atStart();
      await scrollDown();
      await search.fill('Sta');
      await search.press('Enter');
      await page.waitForURL((url) => url.searchParams.get('q') === 'Sta');
      await atStart();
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

// reason: both routes read from the signed-in Postgres runtime.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Jobs and Conversations page through sorted records and reset on resize',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      const now = '2026-07-01T09:00:00.000Z';
      await seedHistoryAccount(runtime, now);
      for (let i = 1; i <= 26; i++) {
        const name = 'Dispatch ' + String(i).padStart(2, '0');
        await runtime.ops.upsertJob({
          id: 'dispatch-' + i,
          name,
          prompt: name,
          schedule_type: 'cron',
          schedule_value: '0 9 * * *',
          workspace_key: 'warehouse',
          execution_context: {
            conversationJid: 'app:warehouse',
            threadId: null,
            workspaceKey: 'warehouse',
          },
        });
        await runtime.repositories.conversations.saveConversation({
          id: ('conversation:history:' + i) as ConversationId,
          appId: 'default' as AppId,
          providerAccountId: 'history' as ProviderAccountId,
          kind: 'channel',
          title: name,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
      }
      for (const [label, sort] of [
        ['Jobs', 'name'],
        ['Conversations', 'title'],
      ]) {
        await page.goto(
          origin +
            '/ui/' +
            label.toLowerCase() +
            '?sort=' +
            sort +
            '&desc=false',
        );
        const links = page
          .getByRole('region', { name: label })
          .getByRole('link');
        const pager = page.getByRole('navigation', {
          name: label + ' pagination',
        });
        const first = (name: string) =>
          expect
            .poll(() => links.first().innerText(), { timeout: 5000 })
            .toContain(name);
        await first('Dispatch 01');
        for (const [action, record] of [
          ['Page 2', 'Dispatch 11'],
          ['Next page', 'Dispatch 21'],
          ['Previous page', 'Dispatch 11'],
        ]) {
          await pager
            .getByRole('button', { name: action, exact: true })
            .click();
          await first(record);
        }
        await pager.getByRole('combobox', { name: 'Rows per page' }).click();
        await page.getByRole('option', { name: '25' }).click();
        await first('Dispatch 01');
        expect(await links.count()).toBe(25);
        expect(await links.last().innerText()).toContain('Dispatch 25');
        if (label === 'Conversations') {
          const directory = page.getByRole('region', { name: label });
          const offset = await directory.evaluate((node) => {
            node.scrollTop = node.scrollHeight;
            return node.scrollTop;
          });
          expect(offset).toBeGreaterThan(0);
          await Promise.all([
            page.waitForResponse((url) =>
              url.url().includes('/ui/api/conversations?'),
            ),
            page.getByRole('button', { name: 'Refresh' }).click(),
          ]);
          await expect
            .poll(() => directory.getAttribute('aria-busy'))
            .toBeNull();
          expect(await directory.evaluate((node) => node.scrollTop)).toBe(
            offset,
          );
        }
      }
    }),
  60000,
);

// reason: the signed-in console requires an isolated Postgres database.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Models shows every model in one table that fills the viewport, with a top-bar search',
  () =>
    withSignedInConsole(async ({ page, origin }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const [response] = await Promise.all([
        page.waitForResponse(origin + '/ui/api/models'),
        page.goto(origin + '/ui/runtime/models'),
      ]);
      const { models } = (await response.json()) as {
        models: { displayName: string; routeLabel: string }[];
      };
      expect(models.length).toBeGreaterThan(50);
      const region = page.getByRole('region', { name: 'Models' });
      const header = region.getByRole('columnheader', { name: 'Model' });
      const rows = region.getByRole('row').filter({ has: page.locator('td') });
      const names = () => rows.locator('td:first-child').allInnerTexts();
      await header.waitFor();
      // Every model is in the one table, with no pager.
      await expect.poll(() => rows.count()).toBe(models.length);
      expect(
        await page
          .getByRole('navigation', { name: 'Models pagination' })
          .count(),
      ).toBe(0);
      await expect
        .poll(async () =>
          Math.abs(
            900 -
              (await region.evaluate(
                (node) => node.getBoundingClientRect().bottom,
              )),
          ),
        )
        .toBeLessThan(36);
      const top = () =>
        header.evaluate((node) => node.getBoundingClientRect().top);
      const before = await top();
      await region.focus();
      await page.keyboard.press('End');
      await expect
        .poll(() => region.evaluate((node) => node.scrollTop))
        .toBeGreaterThan(0);
      expect(await top()).toBe(before);

      // The top-bar search matches model names and providers, and works with the Provider filter.
      const search = page
        .getByRole('banner')
        .getByRole('textbox', { name: 'Search models' });
      await search.fill('OPUS');
      await expect
        .poll(names)
        .toEqual(
          models
            .filter((model) => model.displayName.includes('Opus'))
            .map((model) => model.displayName),
        );
      await search.fill('openrouter');
      await expect
        .poll(names)
        .toEqual(
          models
            .filter((model) => model.routeLabel === 'OpenRouter')
            .map((model) => model.displayName),
        );
      await search.fill('gpt-oss');
      await page.getByRole('combobox', { name: 'Provider' }).click();
      await page
        .getByRole('option', { name: 'Amazon Bedrock', exact: true })
        .click();
      const bedrockGptOss = models
        .filter(
          (model) =>
            model.routeLabel === 'Amazon Bedrock' &&
            model.displayName.includes('GPT-OSS'),
        )
        .map((model) => model.displayName);
      expect(bedrockGptOss.length).toBeGreaterThan(0);
      await expect.poll(names).toEqual(bedrockGptOss);
      await search.fill('absent-model');
      await region
        .getByText(
          'No models match this search or provider. Try a different name or provider.',
        )
        .waitFor();
      await search.fill('');
      await page.getByRole('combobox', { name: 'Provider' }).click();
      await page.getByRole('option', { name: 'All providers' }).click();
      await expect.poll(() => rows.count()).toBe(models.length);

      // At a short viewport the table still shows at least 10 rows.
      await page.setViewportSize({ width: 1440, height: 400 });
      await expect
        .poll(() => region.evaluate((node) => node.clientHeight))
        .toBeGreaterThanOrEqual(
          await region.evaluate((node) => {
            const styles = getComputedStyle(node);
            const rem = parseFloat(
              getComputedStyle(document.documentElement).fontSize,
            );
            return Math.floor(
              rem *
                (10 *
                  parseFloat(styles.getPropertyValue('--table-row-height')) +
                  parseFloat(styles.getPropertyValue('--table-header-height'))),
            );
          }),
        );
    }),
  120_000,
);

// reason: the signed-in console requires an isolated Postgres database.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Conversations puts Status beside Refresh and the table fills the viewport without page scroll',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      const now = '2026-07-01T09:00:00.000Z';
      await seedHistoryAccount(runtime, now);
      for (let i = 1; i <= 30; i++) {
        await runtime.repositories.conversations.saveConversation({
          id: ('conversation:layout:' + i) as ConversationId,
          appId: 'default' as AppId,
          providerAccountId: 'history' as ProviderAccountId,
          kind: 'channel',
          title: 'Dock ' + String(i).padStart(2, '0'),
          status: i === 30 ? 'archived' : 'active',
          createdAt: now,
          updatedAt: now,
        });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(origin + '/ui/conversations?sort=title&desc=false');
      const region = page.getByRole('region', { name: 'Conversations' });
      const links = region.getByRole('link');
      await expect.poll(() => links.first().innerText()).toContain('Dock 01');
      const status = page.getByRole('combobox', { name: 'Status' });
      const refresh = page.getByRole('button', { name: 'Refresh' });
      const box = (locator: typeof region) =>
        locator.evaluate((node) => node.getBoundingClientRect().toJSON());
      const [statusBox, refreshBox, regionBox] = await Promise.all([
        box(status),
        box(refresh),
        box(region),
      ]);
      // Status sits in the header row, directly to the left of Refresh, at its height.
      expect(statusBox.right).toBeLessThanOrEqual(refreshBox.left);
      expect(refreshBox.left - statusBox.right).toBeLessThan(24);
      expect(statusBox.height).toBe(refreshBox.height);
      expect(Math.abs(statusBox.top - refreshBox.top)).toBeLessThan(2);
      expect(statusBox.bottom).toBeLessThan(regionBox.top);
      // The visible Status label is hidden; the trigger keeps it as its name.
      const label = page.locator('label').filter({ hasText: /^Status$/ });
      expect((await box(label)).height).toBeLessThanOrEqual(1);
      const pager = page.getByRole('navigation', {
        name: 'Conversations pagination',
      });
      // The table fills the rest of the viewport and the page does not scroll.
      await expect
        .poll(async () =>
          Math.abs(
            900 -
              (await region.evaluate(
                (node) => node.getBoundingClientRect().bottom,
              )) -
              (await pager.evaluate((node) => node.offsetHeight)),
          ),
        )
        .toBeLessThan(36);
      const pageOverflow = () =>
        page.evaluate(
          () =>
            document.documentElement.scrollHeight -
            document.documentElement.clientHeight,
        );
      expect(await pageOverflow()).toBe(0);
      // Long pages scroll inside the table, not the page.
      await pager.getByRole('combobox', { name: 'Rows per page' }).click();
      await page.getByRole('option', { name: '25' }).click();
      await expect.poll(() => links.count()).toBe(25);
      await region.focus();
      await page.keyboard.press('End');
      await expect
        .poll(() => region.evaluate((node) => node.scrollTop))
        .toBeGreaterThan(0);
      expect(await pageOverflow()).toBe(0);
      // Choosing a status from the keyboard still filters the table and names it in the URL.
      await status.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('option', { name: 'Archived' }).focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(
        (url) => url.searchParams.get('status') === 'archived',
      );
      await expect.poll(() => links.allInnerTexts()).toEqual(['Dock 30']);
      expect(await pageOverflow()).toBe(0);
      // At a short viewport the table keeps its ten-row minimum height.
      await page.setViewportSize({ width: 1440, height: 400 });
      await expect
        .poll(() => region.evaluate((node) => node.clientHeight))
        .toBeGreaterThanOrEqual(
          await region.evaluate((node) => {
            const styles = getComputedStyle(node);
            const rem = parseFloat(
              getComputedStyle(document.documentElement).fontSize,
            );
            return Math.floor(
              rem *
                (10 *
                  parseFloat(styles.getPropertyValue('--table-row-height')) +
                  parseFloat(styles.getPropertyValue('--table-header-height'))),
            );
          }),
        );
    }),
  60000,
);
