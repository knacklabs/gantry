import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';

import { OWNER_ATTENTION_CHAT_LINE } from '@core/domain/attention/owner-attention.js';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { saveMessages } from '../harness/conversation-messages-seed.js';
import { seedPeopleRoles } from '../harness/people-roles-seed.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

function article(page: Page, text: string) {
  return page.getByRole('article').filter({ hasText: text });
}

const notes =
  "The DeepWiki tools are connected but I don't have reviewed access to call them yet. <b>Let me request that now.</b>";

// reason: the signed-in Console needs a real isolated Postgres database.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console conversation working notes and steps (Postgres)',
  () => {
    it(
      'item 4 shows working notes and steps in two closed sections under an AI employee reply and opens them on click',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const roles = await seedPeopleRoles(runtime);
          const at = (minutes: number) =>
            new Date(Date.now() - minutes * 60_000).toISOString();
          await saveMessages(runtime, [
            {
              id: 'notes-inbound',
              conversationId: roles.directId,
              direction: 'inbound',
              senderUserId: 'U_ROLES_APPROVER',
              senderDisplayName: roles.approver.name,
              text: 'Can you check the DeepWiki docs?',
              createdAt: at(3),
            },
            {
              id: 'notes-reply',
              conversationId: roles.directId,
              direction: 'outbound',
              senderUserId: 'gantry',
              senderDisplayName: 'Gantry',
              text: OWNER_ATTENTION_CHAT_LINE,
              createdAt: at(2),
              workingNotes: notes,
              // Saved labels still carry the tool's internal prefix.
              workingSteps: [
                { label: 'Gantry Mcp list tools', status: 'done' },
                { label: 'Gantry Request access', status: 'failed' },
              ],
            },
            {
              id: 'notes-plain-reply',
              conversationId: roles.directId,
              direction: 'outbound',
              senderUserId: 'gantry',
              senderDisplayName: 'Gantry',
              text: 'Here is the summary.',
              createdAt: at(1),
            },
          ]);

          const direct = `${origin}/ui/conversations/${encodeURIComponent(roles.directId)}`;
          await page.goto(direct);
          const reply = article(page, OWNER_ATTENTION_CHAT_LINE);
          await reply.waitFor();
          const notesButton = reply.getByRole('button', {
            name: 'Working notes',
          });
          const stepsButton = reply.getByRole('button', {
            name: 'Steps taken',
          });
          const expanded = (button: typeof notesButton) =>
            button.getAttribute('aria-expanded');
          expect(await expanded(notesButton)).toBe('false');
          expect(await expanded(stepsButton)).toBe('false');
          await stepsButton.getByText('2 steps').waitFor();
          for (const hidden of [
            'Let me request that now.',
            'List tools',
            'Request access',
          ])
            expect(await reply.getByText(hidden).count()).toBe(0);
          await checkScreen(page, {
            name: 'console-conversation-working-notes-closed',
            path: direct,
          });

          await notesButton.click();
          await expect.poll(() => expanded(notesButton)).toBe('true');
          await reply.getByText('<b>Let me request that now.</b>').waitFor();
          expect(await reply.locator('b').count()).toBe(0);

          await stepsButton.click();
          await expect.poll(() => expanded(stepsButton)).toBe('true');
          const items = reply.getByRole('listitem');
          expect(await items.allInnerTexts()).toEqual([
            expect.stringMatching(/^List tools\s+Done$/),
            expect.stringMatching(/^Request access\s+Failed$/),
          ]);
          // The saved prefix is not shown.
          expect(await reply.getByText('Gantry Mcp').count()).toBe(0);
          expect(await reply.getByText('Gantry Request').count()).toBe(0);

          // From the keyboard: Enter closes the notes, Space opens them again.
          await notesButton.focus();
          await page.keyboard.press('Enter');
          await expect.poll(() => expanded(notesButton)).toBe('false');
          await page.keyboard.press('Space');
          await expect.poll(() => expanded(notesButton)).toBe('true');

          // The sections add no paragraphs of their own.
          for (const each of await page.getByRole('article').all())
            expect(await each.locator('p').count()).toBe(1);

          // The reply without notes or steps, and the person's message, show neither.
          for (const text of [
            'Here is the summary.',
            'Can you check the DeepWiki',
          ]) {
            const plain = article(page, text);
            await plain.waitFor();
            expect(await plain.getByRole('button').count()).toBe(0);
          }

          // At iPad width the open sections stay inside the panel.
          await page.setViewportSize({ width: 768, height: 1024 });
          await expect
            .poll(() =>
              page
                .getByRole('region', { name: 'Messages' })
                .evaluate((node) => node.scrollWidth <= node.clientWidth),
            )
            .toBe(true);
        }),
      120_000,
    );
  },
);
