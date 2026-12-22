import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { seedSenderMessages } from '../harness/conversation-messages-seed.js';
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
  },
);
