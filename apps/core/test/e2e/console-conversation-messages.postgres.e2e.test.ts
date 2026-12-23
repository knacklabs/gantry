import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import {
  saveMessages,
  seedSenderMessages,
} from '../harness/conversation-messages-seed.js';
import { seedPeopleRoles } from '../harness/people-roles-seed.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

function article(page: Page, text: string) {
  return page.getByRole('article').filter({ hasText: text });
}

// reason: the signed-in Console needs a real isolated Postgres database.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console conversation messages (Postgres)',
  () => {
    it(
      'item 3 shows a logo and Agent pill for the AI employee, a Human pill for people and an Approver pill for approvers',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const roles = await seedPeopleRoles(runtime);
          await seedSenderMessages(runtime, roles);

          const channel = `${origin}/ui/conversations/${encodeURIComponent(roles.channelId)}`;
          await page.goto(channel);
          const reply = article(page, 'The refund is ready for approval.');
          await reply.waitFor();
          await reply.getByRole('img', { name: 'AI employee' }).waitFor();
          await reply.getByText('AI employee', { exact: true }).waitFor();
          await reply.getByText('Agent', { exact: true }).waitFor();
          expect(await reply.getByText('Human').count()).toBe(0);

          const approver = article(page, 'Please check the refund.');
          await approver
            .getByText('Avery Approverly', { exact: true })
            .waitFor();
          await approver.getByText('Human', { exact: true }).waitFor();
          await approver.getByText('Approver', { exact: true }).waitFor();

          const member = article(page, 'I can take the next one.');
          await member.getByText('Morgan Memberly', { exact: true }).waitFor();
          await member.getByText('Human', { exact: true }).waitFor();
          expect(await member.getByText('Approver').count()).toBe(0);
          await checkScreen(page, {
            name: 'console-conversation-senders',
            path: channel,
          });

          await page.goto(
            `${origin}/ui/conversations/${encodeURIComponent(roles.directId)}`,
          );
          const directReply = article(page, 'Hello from your AI employee.');
          await directReply
            .getByText('Donna Rolecheck', { exact: true })
            .waitFor();
          await directReply.getByText('Agent', { exact: true }).waitFor();
          const directApprover = article(page, 'Thanks, please go ahead.');
          await directApprover.getByText('Human', { exact: true }).waitFor();
          await directApprover.getByText('Approver', { exact: true }).waitFor();
        }),
      120_000,
    );

    it(
      'item 5 the conversation page has one back button, no updated line or Active pill, and Date range above the messages',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const roles = await seedPeopleRoles(runtime);
          await seedSenderMessages(runtime, roles);

          for (const width of [1440, 768]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(
              `${origin}/ui/conversations/${encodeURIComponent(roles.channelId)}`,
            );
            await article(page, 'The refund is ready for approval.').waitFor();
            const main = page.getByRole('main');

            expect(await main.getByText(/Updated /).count()).toBe(0);
            expect(
              await main.getByText('Active', { exact: true }).count(),
            ).toBe(0);
            // The title stays the page heading, in the top bar.
            await page
              .getByRole('heading', { name: roles.channelName })
              .waitFor();

            const back = main.getByRole('link', {
              name: 'Conversations',
              exact: true,
            });
            expect(await back.count()).toBe(1);
            const range = page.getByRole('combobox', { name: 'Date range' });
            const messages = page.getByRole('region', { name: 'Messages' });
            const top = (el: typeof back) =>
              el.evaluate((node) => node.getBoundingClientRect().top);
            // Date range shares the back button's row, so the messages start right below it.
            expect(
              Math.abs((await top(range)) - (await top(back))),
            ).toBeLessThan(24);
            expect(await top(range)).toBeLessThan(await top(messages));
          }
        }),
      120_000,
    );

    it(
      'item 1 the messages panel fills the screen and scrolls inside itself while the header stays in place',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const roles = await seedPeopleRoles(runtime);
          const start = Date.now();
          await saveMessages(
            runtime,
            Array.from({ length: 40 }, (_, index) => ({
              id: `fill-${index + 1}`,
              conversationId: roles.channelId,
              direction: index % 3 === 2 ? ('outbound' as const) : 'inbound',
              senderUserId: 'U_ROLES_MEMBER',
              senderDisplayName: roles.member.name,
              text: `Fill message ${String(index + 1).padStart(2, '0')}`,
              createdAt: new Date(
                start - (5 + 39 - index) * 60_000,
              ).toISOString(),
            })),
          );

          await page.goto(
            `${origin}/ui/conversations/${encodeURIComponent(roles.channelId)}`,
          );
          const region = page.getByRole('region', { name: 'Messages' });
          const newest = article(page, 'Fill message 40');
          await newest.waitFor();
          const title = page.getByRole('heading', { name: roles.channelName });
          const top = (el: typeof region) =>
            el.evaluate((node) => node.getBoundingClientRect().top);
          const titleTop = await top(title);

          // Shrinking last matters: the newest message must stay in view as the panel loses height.
          for (const height of [1300, 1100]) {
            await page.setViewportSize({ width: 1440, height });
            await expect
              .poll(() =>
                region.evaluate((node) => {
                  const main = node.closest('main')!;
                  return Math.abs(
                    window.innerHeight -
                      node.getBoundingClientRect().bottom -
                      parseFloat(getComputedStyle(main).paddingBottom),
                  );
                }),
              )
              .toBeLessThan(36);
            await expect
              .poll(() =>
                newest.evaluate((node) => {
                  const panel = node.closest('[role=region]')!;
                  return (
                    node.getBoundingClientRect().bottom <=
                    panel.getBoundingClientRect().bottom + 1
                  );
                }),
              )
              .toBe(true);
          }
          const scroll = await region.evaluate((node) => ({
            scrollHeight: node.scrollHeight,
            clientHeight: node.clientHeight,
          }));
          expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
          // The panel opens at the newest message.
          await expect
            .poll(() =>
              newest.evaluate((node) => {
                const box = node.getBoundingClientRect();
                const panel = node.closest('[role=region]')!;
                return box.bottom <= panel.getBoundingClientRect().bottom + 1;
              }),
            )
            .toBe(true);

          await region.evaluate((node) => {
            node.scrollTop = 0;
          });
          expect(await page.evaluate(() => window.scrollY)).toBe(0);
          expect(await top(title)).toBe(titleTop);

          await page.setViewportSize({ width: 1440, height: 500 });
          await expect
            .poll(() => region.evaluate((node) => node.clientHeight))
            .toBeGreaterThanOrEqual(320);
        }),
      120_000,
    );

    it(
      'item 2 top-bar search narrows messages by text or sender and says when nothing matches',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const roles = await seedPeopleRoles(runtime);
          const minutesAgo = (minutes: number) =>
            new Date(Date.now() - minutes * 60_000).toISOString();
          await saveMessages(runtime, [
            {
              id: 'search-avery-1',
              conversationId: roles.channelId,
              direction: 'inbound',
              senderUserId: 'U_ROLES_APPROVER',
              senderDisplayName: roles.approver.name,
              text: 'Please check invoice 4471.',
              createdAt: minutesAgo(8),
            },
            {
              id: 'search-morgan',
              conversationId: roles.channelId,
              direction: 'inbound',
              senderUserId: 'U_ROLES_MEMBER',
              senderDisplayName: roles.member.name,
              text: 'I can take the next one.',
              createdAt: minutesAgo(7),
            },
            {
              id: 'search-agent',
              conversationId: roles.channelId,
              direction: 'outbound',
              senderUserId: 'gantry',
              senderDisplayName: 'Gantry',
              text: 'The refund is ready for approval.',
              createdAt: minutesAgo(6),
            },
            {
              id: 'search-avery-2',
              conversationId: roles.channelId,
              direction: 'inbound',
              senderUserId: 'U_ROLES_APPROVER',
              senderDisplayName: roles.approver.name,
              text: 'Thanks, go ahead.',
              createdAt: minutesAgo(5),
            },
          ]);

          await page.goto(
            `${origin}/ui/conversations/${encodeURIComponent(roles.channelId)}`,
          );
          const articles = page.getByRole('article');
          await expect.poll(() => articles.count()).toBe(4);
          const search = page.getByRole('textbox', { name: 'Search messages' });

          await search.fill('invoice');
          await expect.poll(() => articles.count()).toBe(1);
          await article(page, 'invoice 4471').waitFor();

          await search.fill('Avery');
          await expect.poll(() => articles.count()).toBe(2);
          expect(await articles.getByText('Avery Approverly').count()).toBe(2);

          await search.fill('zzzz-no-match');
          await page.getByText('No messages match this search').waitFor();
          expect(await articles.count()).toBe(0);

          await search.fill('');
          await expect.poll(() => articles.count()).toBe(4);
        }),
      120_000,
    );

    it(
      "item 4 the date range shows only that range's messages, works with search, and says when older ones are not loaded",
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const roles = await seedPeopleRoles(runtime);
          const start = Date.now();
          const day = 24 * 60 * 60_000;
          const midnight = new Date(start);
          midnight.setHours(0, 0, 0, 0);
          const sender = {
            direction: 'inbound' as const,
            senderUserId: 'U_ROLES_MEMBER',
            senderDisplayName: roles.member.name,
            conversationId: roles.channelId,
          };
          await saveMessages(runtime, [
            {
              ...sender,
              id: 'range-today',
              text: 'today note',
              createdAt: new Date(start - 60_000).toISOString(),
            },
            {
              ...sender,
              id: 'range-yesterday',
              text: 'yesterday note',
              createdAt: new Date(
                midnight.getTime() - 60 * 60_000,
              ).toISOString(),
            },
            {
              ...sender,
              id: 'range-ten-days',
              text: 'ten days note',
              createdAt: new Date(start - 10 * day).toISOString(),
            },
            {
              ...sender,
              id: 'range-old',
              text: 'old note',
              createdAt: new Date(start - 60 * day).toISOString(),
            },
            ...Array.from({ length: 50 }, (_, index) => ({
              ...sender,
              id: `range-filler-${index}`,
              text: `filler ${String(index).padStart(2, '0')}`,
              createdAt: new Date(
                start - (20 + (index * 20) / 49) * day,
              ).toISOString(),
            })),
          ]);

          await page.goto(
            `${origin}/ui/conversations/${encodeURIComponent(roles.channelId)}`,
          );
          const articles = page.getByRole('article');
          const choose = async (name: string) => {
            await page.getByRole('combobox', { name: 'Date range' }).click();
            await page.getByRole('option', { name, exact: true }).click();
          };
          await article(page, 'today note').waitFor();
          await page
            .getByText('Showing the latest 50 messages in this range')
            .waitFor();
          expect(await article(page, 'old note').count()).toBe(0);

          await choose('Today');
          await page.getByText('1 message, oldest first.').waitFor();
          await expect.poll(() => articles.count()).toBe(1);
          await article(page, 'today note').waitFor();

          await choose('Yesterday');
          await article(page, 'yesterday note').waitFor();
          await expect.poll(() => articles.count()).toBe(1);

          await choose('Last 7 days');
          await expect.poll(() => articles.count()).toBe(2);
          await article(page, 'today note').waitFor();
          await article(page, 'yesterday note').waitFor();
          expect(await article(page, 'ten days note').count()).toBe(0);

          await choose('Last 30 days');
          await article(page, 'ten days note').waitFor();
          expect(await article(page, 'old note').count()).toBe(0);

          const search = page.getByRole('textbox', { name: 'Search messages' });
          await search.fill('ten days');
          await expect.poll(() => articles.count()).toBe(1);
          await article(page, 'ten days note').waitFor();
          await search.fill('zzzz');
          await page
            .getByText('No messages match this search in this range')
            .waitFor();
        }),
      120_000,
    );
  },
);
