import { describe, expect, it } from 'vitest';
import type { Locator, Page } from 'playwright-core';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { seedConversationDirectory } from '../harness/conversation-directory-seed.js';
import { seedPeopleRoles } from '../harness/people-roles-seed.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

async function openDirectory(
  page: Page,
  origin: string,
  runtime: Parameters<typeof seedPeopleRoles>[0],
) {
  const roles = await seedPeopleRoles(runtime);
  const directory = await seedConversationDirectory(runtime, roles);
  await page.goto(`${origin}/ui/conversations`);
  const region = page.getByRole('region', { name: 'Conversations' });
  await region.getByRole('link', { name: 'support-escalations' }).waitFor();
  return { region, directory, roles };
}

function row(region: Locator, title: string) {
  return region.getByRole('row').filter({
    has: region.page().getByRole('link', { name: title, exact: true }),
  });
}

// reason: the signed-in Console needs a real isolated Postgres database.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console conversation directory (Postgres)',
  () => {
    it(
      'item 1 every row shows the chat app logo and name, and the workspace name when one is known',
      () =>
        withSignedInConsole(async ({ page, origin, runtime }) => {
          const { region, directory } = await openDirectory(
            page,
            origin,
            runtime,
          );
          // The logos are SVGs with only a viewBox, so decode() proves they loaded.
          const logoLoaded = (logo: Locator) =>
            logo.evaluate((img: HTMLImageElement) =>
              img.decode().then(() => true),
            );
          const text = (rowLocator: Locator, value: string) =>
            rowLocator.getByText(value, { exact: true });

          const support = row(region, directory.supportEscalations.title);
          await text(support, 'Slack').waitFor();
          await text(support, 'KnackLabs Rolecheck').waitFor();
          expect(await logoLoaded(support.locator('img'))).toBe(true);

          const lena = row(region, directory.lenaOps.title);
          await text(lena, 'Telegram').waitFor();
          expect(await logoLoaded(lena.locator('img'))).toBe(true);
          // Chat app is the second cell and Workspace the third.
          expect((await lena.getByRole('cell').nth(2).innerText()).trim()).toBe(
            '',
          );

          await text(
            row(region, directory.oldImports.title),
            'Unknown chat app',
          ).waitFor();
          expect(await region.getByRole('link').count()).toBe(5);
          await checkScreen(page, {
            name: 'console-conversation-directory',
            path: `${origin}/ui/conversations`,
          });
        }),
      120_000,
    );

    it(
      'item 2 every row lists each active AI employee once, or says No AI employee',
      () =>
        withSignedInConsole(async ({ page, origin, runtime }) => {
          const { region, directory } = await openDirectory(
            page,
            origin,
            runtime,
          );
          const donna = 'Donna Rolecheck';
          const harvey = 'Harvey Rolecheck';
          const chips = (rowLocator: Locator, name: string) =>
            rowLocator.getByText(name, { exact: true }).count();

          const support = row(region, directory.supportEscalations.title);
          expect(await chips(support, donna)).toBe(1);
          expect(await chips(support, harvey)).toBe(1);
          expect(await chips(row(region, 'Direct message'), donna)).toBe(1);
          const deal = row(region, directory.dealRoom.title);
          expect(await chips(deal, harvey)).toBe(1);
          expect(await chips(deal, donna)).toBe(0);
          expect(await chips(deal, 'Leaver Rolecheck')).toBe(0);
          await row(region, directory.lenaOps.title)
            .getByText('No AI employee', { exact: true })
            .waitFor();
          for (const name of [donna, harvey])
            expect(await region.getByRole('link', { name }).count()).toBe(0);
        }),
      120_000,
    );

    it(
      'item 3 every row shows whether it is a channel, a group or a direct message',
      () =>
        withSignedInConsole(async ({ page, origin, runtime }) => {
          const { region, directory } = await openDirectory(
            page,
            origin,
            runtime,
          );
          const kindIn = (title: string, name: string) =>
            row(region, title).getByRole('img', { name, exact: true });
          await kindIn(directory.supportEscalations.title, 'Channel').waitFor();
          await kindIn(directory.dealRoom.title, 'Group').waitFor();
          await kindIn('Direct message', 'Direct message').waitFor();
          await kindIn(directory.lenaOps.title, 'Direct message').waitFor();
          // The label sits beside the link, so the link name stays the title.
          for (const name of [
            directory.supportEscalations.title,
            directory.lenaOps.title,
          ])
            await region
              .getByRole('link', { name, exact: true })
              .waitFor({ state: 'visible' });
        }),
      120_000,
    );

    it(
      'item 4 searching for an AI employee, a chat app or a workspace narrows the list',
      () =>
        withSignedInConsole(async ({ page, origin, runtime }) => {
          const { region, directory } = await openDirectory(
            page,
            origin,
            runtime,
          );
          const search = async (value: string) => {
            await page
              .getByRole('textbox', { name: 'Search conversations' })
              .fill(value);
            await page.getByRole('button', { name: 'Search' }).click();
          };
          const shown = async (expected: string[]) => {
            await expect
              .poll(async () =>
                (await region.getByRole('link').allInnerTexts()).sort(),
              )
              .toEqual([...expected].sort());
          };
          const support = directory.supportEscalations.title;
          const deal = directory.dealRoom.title;

          await search('harvey');
          await shown([deal, support]);
          await search('donna');
          await shown(['Direct message', support]);
          await search('Telegram');
          await shown([directory.lenaOps.title]);
          await search('knacklabs');
          await shown([deal, 'Direct message', support]);
          await search('zzzz-no-match');
          await region
            .getByText('No conversations match these filters')
            .waitFor();
          expect(await region.getByRole('link').count()).toBe(0);
        }),
      120_000,
    );
  },
);
