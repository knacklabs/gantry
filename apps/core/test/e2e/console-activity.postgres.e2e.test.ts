import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { checkTableScroll } from '../harness/console-table-scroll.js';
import { waitForToast } from '../harness/console-toasts.js';
import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { pendingInteractionsPostgres } from '@core/adapters/storage/postgres/schema/worker-coordination.js';
import { OwnerAttentionService } from '@core/application/attention/owner-attention-service.js';
import { beginDurableQuestionInteraction } from '@core/application/interactions/durable-interaction-handler.js';
import { recordDurableQuestionAnswerProgress } from '@core/application/interactions/pending-interaction-durability.js';
import type { ConversationId } from '@core/domain/conversation/conversation.js';
import type { MessageId } from '@core/domain/messages/messages.js';
import type { ProviderAccountId } from '@core/domain/provider/provider.js';
import { RUNTIME_EVENT_TYPES } from '@core/domain/events/runtime-event-types.js';
import { systemPrincipal } from '@core/domain/identity/principal-ref.js';
import type { AppId } from '@core/domain/app/app.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  seedHistoryAccount,
  withSignedInConsole,
} from '../harness/signed-in-console.js';

const appId = 'default' as AppId;
const targetRequestId = 'console-question-release-plan';
const otherRequestId = 'console-question-review-window';
const targetAgentFolder = 'console-question-reader';
const otherAgentFolder = 'console-question-reviewer';
const savedQuestion = 'Which deployment ring should go first?';
const unansweredQuestion = 'Which checks should run?';
const otherQuestion = 'When should the review happen?';

async function seedWaitingQuestions() {
  const question = (text: string, labels: string[], multiSelect = false) => ({
    question: text,
    header: 'Release plan',
    options: labels.map((label) => ({ label, description: '' })),
    multiSelect,
  });
  for (const request of [
    {
      requestId: otherRequestId,
      sourceAgentFolder: otherAgentFolder,
      questions: [question(otherQuestion, ['Today', 'Tomorrow'])],
    },
    {
      requestId: targetRequestId,
      sourceAgentFolder: targetAgentFolder,
      questions: [
        question(savedQuestion, ['Canary', 'Stable']),
        question(
          unansweredQuestion,
          ['Smoke test', 'Alert coverage', 'Migration check'],
          true,
        ),
      ],
    },
  ]) {
    await beginDurableQuestionInteraction({
      request: { ...request, appId },
      sourceAgentFolder: request.sourceAgentFolder,
    });
  }
  await recordDurableQuestionAnswerProgress({
    requestId: targetRequestId,
    sourceAgentFolder: targetAgentFolder,
    appId,
    answers: { [savedQuestion]: 'Canary' },
  });
}

// reason: the signed-in Console needs a real isolated Postgres database.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console activity (Postgres)',
  () => {
    it(
      'Activity size, pending and empty recovery',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          for (let index = 1; index <= 26; index++) {
            await runtime.repositories.runtimeEvents.appendRuntimeEvent({
              appId,
              eventType: RUNTIME_EVENT_TYPES.JOB_STARTED,
              actor: systemPrincipal(`dispatch-${index}`),
              payload: {},
              createdAt: new Date(Date.UTC(2030, 0, 1, 0, index)).toISOString(),
            });
          }
          const gate = Promise.withResolvers<void>();
          await page.route(
            '**/ui/api/activity?*',
            async (route) => {
              await gate.promise;
              await route.continue();
            },
            { times: 1 },
          );
          const region = page.getByRole('region', { name: 'Audit events' });
          const pager = page.getByRole('navigation', {
            name: 'Audit pagination',
          });
          const previous = pager.getByRole('button', { name: 'Previous page' });
          const next = pager.getByRole('button', { name: 'Next page' });
          const size = pager.getByRole('combobox', { name: 'Rows per page' });
          const empty = region.getByText('No audit events on this page');
          await page.setViewportSize({ width: 375, height: 667 });
          try {
            await page.goto(origin + '/ui/activity?page=4');
            await region
              .getByRole('status', { name: 'Loading activity' })
              .waitFor();
            await region.locator('[data-slot="skeleton"]').first().waitFor();
            expect(await region.getAttribute('aria-busy')).toBe('true');
            expect(await empty.isVisible()).toBe(false);
            expect(await previous.isEnabled()).toBe(true);
          } finally {
            gate.resolve();
          }
          await empty.waitFor();
          expect(
            await region.evaluate(
              (el) =>
                el.clientHeight /
                parseFloat(getComputedStyle(document.documentElement).fontSize),
            ),
          ).toBeGreaterThanOrEqual(33.75);
          expect(await next.isDisabled()).toBe(true);
          await previous.click();
          await region
            .getByRole('cell', { name: 'System · dispatch-6', exact: true })
            .waitFor();
          await size.click();
          await page.getByRole('option', { name: '25', exact: true }).click();
          const actors = region.getByRole('cell', {
            name: /^System · dispatch-/,
          });
          await expect.poll(() => actors.count()).toBe(25);
          await checkTableScroll(region, pager, region.getByRole('row').last());
          await next.click();
          await expect
            .poll(() => actors.allTextContents())
            .toEqual(['System · dispatch-1']);
          await page.reload();
          await expect
            .poll(() => actors.allTextContents())
            .toEqual(['System · dispatch-1']);
          expect(await next.isDisabled()).toBe(true);
          await page.context().setOffline(true);
          try {
            await expect.poll(() => previous.isDisabled()).toBe(true);
            expect(await size.isDisabled()).toBe(true);
          } finally {
            await page.context().setOffline(false);
          }
          await previous.click();
          await expect.poll(() => actors.count()).toBe(25);
          await checkScreen(page, {
            name: 'console-activity-pages',
            path: page.url(),
          });
        }),
      120_000,
    );

    it(
      'Waiting on you saves the selected answer and removes the answered question after reload',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          await seedWaitingQuestions();
          const seededAt = new Date().toISOString();
          await runtime.repositories.agents.saveAgent({
            id: 'agent:cedar' as never,
            appId,
            name: 'Cedar',
            status: 'active',
            createdAt: seededAt as never,
            updatedAt: seededAt as never,
          });
          await new OwnerAttentionService(() => runtime.repositories).record({
            appId,
            agentId: 'agent:cedar',
            event: { kind: 'internal_error', toolName: 'request_access' },
          });
          await page.goto(`${origin}/ui/overview`);
          await page
            .getByText('2 questions need an answer', { exact: true })
            .waitFor();

          const path = `${origin}/ui/interactions`;
          const list = (tab: typeof page) =>
            tab.getByRole('list', { name: 'Waiting on you' });
          const listRow = (tab: typeof page, title: string) =>
            list(tab).getByRole('listitem').filter({ hasText: title });
          const stalePage = await page.context().newPage();
          for (const tab of [page, stalePage]) {
            await tab.goto(path);
            // Questions and stuck items share one total.
            await tab.getByText('3 waiting', { exact: true }).waitFor();
            await listRow(tab, unansweredQuestion).waitFor();
            await listRow(tab, unansweredQuestion)
              .getByRole('button', { name: 'Open details' })
              .click();
            await tab
              .getByRole('dialog', { name: unansweredQuestion })
              .getByText('Canary', { exact: true })
              .waitFor();
          }
          await page.keyboard.press('Escape');
          await page.getByRole('dialog').waitFor({ state: 'hidden' });
          // Questions come first because the employee is paused on them.
          const rows = await list(page).getByRole('listitem').allInnerTexts();
          expect(rows).toEqual([
            expect.stringMatching(/^Question/),
            expect.stringMatching(/^Question/),
            expect.stringMatching(/^Stuck\s+Cedar hit an internal error/),
          ]);
          await page
            .getByRole('navigation')
            .getByRole('link', { name: /^Waiting on you/ })
            .getByLabel('2 questions need an answer, 1 stuck item needs you', {
              exact: true,
            })
            .waitFor();
          await listRow(page, unansweredQuestion)
            .getByRole('button', { name: 'Open details' })
            .click();

          await stalePage
            .getByRole('checkbox', { name: 'Migration check' })
            .check();
          await page.getByRole('checkbox', { name: 'Smoke test' }).check();
          await page.getByRole('checkbox', { name: 'Alert coverage' }).check();
          // Hold the save, close its drawer and open another question meanwhile.
          const release = Promise.withResolvers<void>();
          await page.route(
            `${origin}/ui/api/questions/*/answer`,
            async (route) => {
              await release.promise;
              await route.continue();
            },
            { times: 1 },
          );
          await page.getByRole('button', { name: 'Send answer' }).click();
          await page.keyboard.press('Escape');
          await page.getByRole('dialog').waitFor({ state: 'hidden' });
          await listRow(page, otherQuestion)
            .getByRole('button', { name: 'Open details' })
            .click();
          const nextDrawer = page.getByRole('dialog', { name: otherQuestion });
          await nextDrawer.getByText('Today', { exact: true }).waitFor();
          release.resolve();
          await waitForToast(page, 'Answer saved', 'success');
          await expect
            .poll(() => listRow(page, unansweredQuestion).count())
            .toBe(0);
          // The saved answer closes only its own drawer, and its message is not in the next one.
          expect(await nextDrawer.isVisible()).toBe(true);
          expect(
            await nextDrawer.getByText('Answer saved', { exact: true }).count(),
          ).toBe(0);
          await page.keyboard.press('Escape');
          await page.getByRole('dialog').waitFor({ state: 'hidden' });
          await page.reload();
          await page.getByText('2 waiting', { exact: true }).waitFor();
          await listRow(page, otherQuestion).waitFor();
          expect(await listRow(page, unansweredQuestion).count()).toBe(0);
          await page.goto(`${origin}/ui/overview`);
          await page
            .getByText('1 question needs an answer', { exact: true })
            .waitFor();

          // An older tab still offers the answered question. Its answer must not replace the saved one.
          await stalePage.getByRole('button', { name: 'Send answer' }).click();
          // The refreshed list closes the drawer, so the refusal is a toast.
          await waitForToast(stalePage, "Couldn't save your answer", 'error');
          await stalePage.getByText('2 waiting', { exact: true }).waitFor();
          await listRow(stalePage, otherQuestion).waitFor();
          expect(await listRow(stalePage, unansweredQuestion).count()).toBe(0);

          // With the stuck item gone, its group shrinks to one quiet line.
          await page.goto(path);
          await listRow(page, 'Cedar hit an internal error')
            .getByRole('button', { name: 'Dismiss' })
            .click();
          await waitForToast(page, 'Item dismissed', 'success');
          await page.getByText('1 waiting', { exact: true }).waitFor();
          await page
            .getByText('Nothing is stuck right now', { exact: true })
            .waitFor();
          await listRow(page, otherQuestion).waitFor();

          const [row] = await runtime.service.db
            .select()
            .from(pendingInteractionsPostgres)
            .where(eq(pendingInteractionsPostgres.requestId, targetRequestId));
          expect(row).toMatchObject({
            appId,
            sourceAgentFolder: targetAgentFolder,
            status: 'resolved',
            approverRef: 'browser:local-console:default',
            resolutionJson: {
              answers: {
                [savedQuestion]: 'Canary',
                [unansweredQuestion]: ['Smoke test', 'Alert coverage'],
              },
            },
          });
          await checkScreen(page, { name: 'console-waiting-on-you', path });
        }),
      120_000,
    );

    it(
      'Jobs opens the selected job and shows only its runs',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const name = 'Daily stock review';
          const otherResult = 'Invoices sent';
          for (const job of [
            {
              id: 'stock:daily',
              name,
              results: ['Stock counted', 'Stock updated'],
            },
            { id: 'invoices', name: 'Send invoices', results: [otherResult] },
          ]) {
            await runtime.ops.upsertJob({
              id: job.id,
              name: job.name,
              prompt: job.name,
              schedule_type: 'cron',
              schedule_value: '0 9 * * *',
              workspace_key: 'warehouse',
              execution_context: {
                conversationJid: 'app:warehouse',
                threadId: null,
                workspaceKey: 'warehouse',
              },
            });
            for (const [day, result] of job.results.entries()) {
              const time = new Date(
                Date.UTC(2026, 6, day + 1, 9),
              ).toISOString();
              await runtime.ops.createJobRun({
                job_id: job.id,
                run_id: `${job.id}-${day}`,
                execution_provider_id: 'anthropic:claude-agent-sdk',
                scheduled_for: time,
                started_at: time,
                ended_at: time,
                status: 'completed',
                result_summary: result,
                error_summary: null,
                retry_count: 0,
                notified_at: null,
              });
            }
          }

          const path = `${origin}/ui/jobs`;
          await page.goto(path);
          await page.getByRole('link', { name: 'Send invoices' }).waitFor();
          await page.getByLabel('Search jobs').fill('stock');
          await page
            .getByRole('button', { name: 'Search', exact: true })
            .click();
          await page
            .getByRole('link', { name: 'Send invoices' })
            .waitFor({ state: 'hidden' });
          await page.getByRole('link', { name }).click();
          const heading = page.getByRole('heading', { name, exact: true });
          await heading.waitFor();
          const runs = page
            .getByRole('group', { name: 'Recent runs' })
            .getByRole('button');
          await page.getByText('Stock updated', { exact: true }).waitFor();
          expect(await runs.count()).toBe(2);
          await runs.nth(1).click();
          await page.getByText('Stock counted', { exact: true }).waitFor();
          expect(await page.getByText(otherResult).count()).toBe(0);
          await page.reload();
          await heading.waitFor();
          await page.getByText('Stock counted', { exact: true }).waitFor();
          expect(await runs.count()).toBe(2);
          await checkScreen(page, {
            name: 'console-job-history',
            path: page.url(),
          });
          await checkScreen(page, { name: 'console-jobs', path });
        }),
      120_000,
    );

    it(
      'Conversations opens the selected conversation and shows only its messages in order',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const now = '2026-07-01T09:00:00.000Z';
          await seedHistoryAccount(runtime, now);
          const updates = Array.from(
            { length: 51 },
            (_, i) => 'Dispatch update ' + (i + 1),
          );
          const other = 'Invoices approved';
          for (const room of [
            { title: 'Dispatch', status: 'active', texts: updates },
            { title: 'Billing', status: 'archived', texts: [other] },
          ] as const) {
            const conversationId = ('conversation:history:' +
              room.title) as ConversationId;
            await runtime.repositories.conversations.saveConversation({
              id: conversationId,
              appId,
              providerAccountId: 'history' as ProviderAccountId,
              kind: 'channel',
              title: room.title,
              status: room.status,
              createdAt: now,
              updatedAt:
                room.title === 'Dispatch' ? '2026-07-01T09:50:00Z' : now,
            });
            for (const [index, text] of room.texts.entries()) {
              await runtime.repositories.messages.saveMessage({
                id: (room.title + '-' + index) as MessageId,
                appId,
                conversationId,
                direction: 'inbound',
                senderDisplayName: 'Sam Lee',
                trust: 'untrusted',
                createdAt: new Date(
                  Date.parse(now) + index * 60000,
                ).toISOString(),
                parts: [{ kind: 'text', text }],
                attachments: [],
              });
            }
          }
          const path = origin + '/ui/conversations';
          await page.goto(path);
          const firstTitle = page.getByRole('table').getByRole('link').first();
          const updated = page.getByRole('button', { name: 'Updated' });
          await firstTitle.filter({ hasText: 'Dispatch' }).waitFor();
          await updated.click();
          await firstTitle.filter({ hasText: 'Billing' }).waitFor();
          await updated.click();
          await firstTitle.filter({ hasText: 'Dispatch' }).waitFor();
          await page
            .getByRole('link', { name: 'Dispatch', exact: true })
            .click();
          const messages = page.getByRole('article');
          await page.getByText('Dispatch update 51', { exact: true }).waitFor();
          expect(
            await messages.getByRole('paragraph').allTextContents(),
          ).toEqual(updates.slice(1));
          expect(await messages.last().innerText()).toContain('Sam Lee');
          const sentAt = await messages
            .last()
            .getByRole('time')
            .getAttribute('datetime');
          expect(Date.parse(sentAt!)).toBe(Date.parse('2026-07-01T09:50:00Z'));
          expect(await page.getByText(other).count()).toBe(0);
          const detail = page.url();
          await page
            .getByRole('link', { name: 'Conversations', exact: true })
            .last()
            .click();
          await page
            .getByRole('link', { name: 'Billing', exact: true })
            .click();
          await page.getByText(other, { exact: true }).waitFor();
          expect(
            await messages.getByRole('paragraph').allTextContents(),
          ).toEqual([other]);
          await page.goto(origin + '/ui/overview');
          await page.getByRole('link', { name: /Dispatch/ }).waitFor();
          await checkScreen(page, {
            name: 'console-overview',
            path: page.url(),
          });
          await checkScreen(page, { name: 'console-conversations', path });
          await checkScreen(page, {
            name: 'console-conversation-history',
            path: detail,
          });
        }),
      120_000,
    );
  },
);
