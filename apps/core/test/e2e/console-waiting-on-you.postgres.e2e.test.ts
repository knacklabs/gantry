import { randomBytes } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { OwnerAttentionService } from '@core/application/attention/owner-attention-service.js';
import type { AppId } from '@core/domain/app/app.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

const appId = 'default' as AppId;
const modelSummary = 'Cedar needs a login for the openai model provider.';
const errorSummary =
  'Cedar hit an internal error while handling a setup request.';

// Reason: This suite requires the real Postgres database supplied by the nightly gate.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console Waiting on you stuck items (Postgres)',
  () => {
    it('shows what an employee is stuck on with a link to the fix, counts it in the sidebar and Overview, and clears it when fixed or dismissed', () => {
      // Saving a model login encrypts it; the harness unstubs env afterwards.
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      return withSignedInConsole(async ({ page, runtime, origin }) => {
        const csrf = (await page.context().cookies()).find(
          (cookie) => cookie.name === 'gantry_csrf',
        )?.value;
        if (!csrf)
          throw new Error('The Console sign-in did not set a CSRF cookie.');
        const headers = { origin, 'x-csrf-token': csrf };
        const agentId = 'agent:cedar';
        const seededAt = new Date().toISOString();
        await runtime.repositories.agents.saveAgent({
          id: agentId as never,
          appId,
          name: 'Cedar',
          status: 'active',
          createdAt: seededAt as never,
          updatedAt: seededAt as never,
        });

        // Seed through the same call the recording points use.
        const attention = new OwnerAttentionService(() => runtime.repositories);
        await attention.record({
          appId,
          agentId,
          event: {
            kind: 'credential_missing',
            login: 'model',
            providerId: 'openai',
          },
        });
        await attention.record({
          appId,
          agentId,
          event: { kind: 'internal_error', toolName: 'request_access' },
          now: new Date(Date.now() - 60_000).toISOString(),
        });
        expect(await attention.countOpen({ appId })).toBe(2);

        const sidebarCount = (label: string) =>
          page
            .getByRole('navigation')
            .getByRole('link', { name: /^Waiting on you/ })
            .getByLabel(label, { exact: true });
        const list = page.getByRole('list', { name: 'Waiting on you' });
        const drawer = page.getByRole('dialog');
        const row = (summary: string) =>
          list
            .getByRole('listitem')
            .filter({ has: page.getByText(summary, { exact: true }) });

        await page.goto(`${origin}/ui/overview`);
        const tile = page
          .locator('section section')
          .filter({ hasText: 'Needs your attention' });
        await expect
          .poll(() => tile.textContent())
          .toMatch(/^Needs your attention2Review stuck items$/);
        await sidebarCount('2 stuck items need you').waitFor();
        await tile.getByRole('link', { name: 'Review stuck items' }).click();
        await page.waitForURL((url) => url.pathname === '/ui/interactions');

        const modelRow = row(modelSummary);
        const errorRow = row(errorSummary);
        await modelRow.waitFor();
        await page.getByText('2 waiting', { exact: true }).waitFor();
        expect(await modelRow.innerText()).toContain('Cedar · Last seen');
        // Newest last seen first, each marked as stuck.
        expect(await list.getByRole('listitem').allInnerTexts()).toEqual([
          expect.stringMatching(new RegExp(`^Stuck\\s+${modelSummary}`)),
          expect.stringMatching(new RegExp(`^Stuck\\s+${errorSummary}`)),
        ]);
        await page
          .getByText('No questions are waiting', { exact: true })
          .waitFor();
        await errorRow
          .getByRole('link', { name: 'Open diagnostics' })
          .waitFor();
        await checkScreen(page, {
          name: 'console-waiting-on-you-stuck-items',
          path: `${origin}/ui/interactions`,
        });

        // With the page open, the header, the list and the sidebar change together.
        const refocus = () =>
          page.evaluate(() =>
            window.dispatchEvent(new Event('visibilitychange')),
          );
        await attention.record({
          appId,
          agentId,
          event: { kind: 'internal_error', toolName: 'send_message' },
        });
        await refocus();
        await page.getByText('3 waiting', { exact: true }).waitFor();
        await sidebarCount('3 stuck items need you').waitFor();
        await expect.poll(() => list.getByRole('listitem').count()).toBe(3);
        const [added] = (await attention.listOpen({ appId })).filter((item) =>
          item.dedupeKey.endsWith(':send_message'),
        );
        await attention.dismiss({ appId, id: added.id });
        await refocus();
        await page.getByText('2 waiting', { exact: true }).waitFor();
        await sidebarCount('2 stuck items need you').waitFor();
        await expect.poll(() => list.getByRole('listitem').count()).toBe(2);

        // The Show filter narrows the one list.
        const show = page.getByRole('combobox', { name: 'Show' });
        await show.click();
        await page.getByRole('option', { name: 'Questions (0)' }).click();
        await list.waitFor({ state: 'detached' });
        await page
          .getByText('No questions are waiting', { exact: true })
          .waitFor();
        await show.click();
        await page.getByRole('option', { name: 'Stuck (2)' }).click();
        await modelRow.waitFor();
        expect(await page.getByText('No questions are waiting').count()).toBe(
          0,
        );
        await show.click();
        await page.getByRole('option', { name: 'All (2)' }).click();

        // The arrow opens the details and the fix in a drawer; Esc closes it.
        const openModel = modelRow.getByRole('button', {
          name: 'Open details',
        });
        await openModel.click();
        await drawer
          .getByText('Add the openai login on Model providers.', {
            exact: true,
          })
          .waitFor();
        expect(await drawer.getByRole('heading').first().innerText()).toBe(
          modelSummary,
        );
        expect(await drawer.innerText()).toContain('Times seen');
        await drawer
          .getByRole('link', { name: 'Open Model providers' })
          .waitFor();
        await drawer.getByRole('button', { name: 'Dismiss' }).waitFor();
        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });
        // Focus goes back to the arrow that opened the drawer.
        await expect
          .poll(() =>
            openModel.evaluate((button) => button === document.activeElement),
          )
          .toBe(true);
        // The open item lives in the address, so the drawer opens from a link too.
        const modelItem = (await attention.listOpen({ appId })).find(
          (item) => item.kind === 'credential_missing',
        );
        if (!modelItem) throw new Error('The model login item is missing.');
        await checkScreen(page, {
          name: 'console-waiting-on-you-stuck-drawer',
          path: `${origin}/ui/interactions?selected=${encodeURIComponent(`stuck:${modelItem.id}`)}`,
        });
        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });

        await modelRow
          .getByRole('link', { name: 'Open Model providers' })
          .click();
        await page.waitForURL((url) => url.pathname === '/ui/providers');
        await page
          .getByRole('listitem')
          .filter({ has: page.getByText('OpenAI', { exact: true }) })
          .getByRole('button', { name: 'Add credential', exact: true })
          .click();
        const add = page.getByRole('dialog', {
          name: 'Add OpenAI credential',
          exact: true,
        });
        await add
          .getByLabel('OpenAI key', { exact: true })
          .fill('sk-test-console-waiting-on-you');
        await add
          .getByRole('button', { name: 'Save credential', exact: true })
          .click();
        await add.waitFor({ state: 'hidden' });

        await page.goto(`${origin}/ui/interactions`);
        await page.reload();
        await errorRow.waitFor();
        await modelRow.waitFor({ state: 'detached' });
        await sidebarCount('1 stuck item needs you').waitFor();

        // Dismiss from the drawer closes it and removes the row.
        await errorRow.getByRole('button', { name: 'Open details' }).click();
        await drawer
          .getByText(
            'Ask Cedar to try again. If it happens again, check the runtime logs.',
            { exact: true },
          )
          .waitFor();
        await drawer.getByRole('button', { name: 'Dismiss' }).click();
        await drawer.waitFor({ state: 'hidden' });
        await errorRow.waitFor({ state: 'detached' });
        await page.reload();
        await page
          .getByText('Nothing is waiting on you', { exact: true })
          .waitFor();
        expect(
          await page
            .getByRole('navigation')
            .getByLabel(/stuck item/)
            .count(),
        ).toBe(0);
        expect(await attention.countOpen({ appId })).toBe(0);

        // A long list fills the screen, scrolls inside itself, pages and searches.
        await runtime.repositories.agents.saveAgent({
          id: 'agent:birch' as never,
          appId,
          name: 'Birch',
          status: 'active',
          createdAt: seededAt as never,
          updatedAt: seededAt as never,
        });
        for (let index = 0; index < 12; index += 1) {
          await attention.record({
            appId,
            agentId,
            event: { kind: 'internal_error', toolName: `tool_${index}` },
          });
        }
        await attention.record({
          appId,
          agentId: 'agent:birch',
          event: { kind: 'internal_error', toolName: 'request_access' },
        });
        await page.setViewportSize({ width: 1440, height: 1100 });
        await page.reload();
        await page.getByText('13 waiting', { exact: true }).waitFor();
        await expect.poll(() => list.getByRole('listitem').count()).toBe(10);
        const region = page.getByRole('region', { name: 'Waiting on you' });
        const pager = page.getByRole('navigation', {
          name: 'Waiting on you pagination',
        });
        const frame = await region.evaluate((element) => ({
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        }));
        expect(frame.scrollHeight).toBeGreaterThan(frame.clientHeight);
        const pagerBox = await pager.boundingBox();
        if (!pagerBox) throw new Error('The pager is not visible.');
        // The pager sits at the bottom of the screen, under the list.
        expect(pagerBox.y + pagerBox.height).toBeLessThanOrEqual(1100);
        expect(pagerBox.y + pagerBox.height).toBeGreaterThan(1100 - 48);
        await pager.getByRole('button', { name: 'Page 2' }).click();
        await expect.poll(() => list.getByRole('listitem').count()).toBe(3);
        await pager.getByText('Page 2 of 2 · 13 records').waitFor();

        const searchBox = page.getByRole('textbox', {
          name: 'Search waiting items',
        });
        await searchBox.fill('birch');
        await pager.getByText('Page 1 of 1 · 1 records').waitFor();
        expect(await list.getByRole('listitem').allInnerTexts()).toEqual([
          expect.stringContaining('Birch hit an internal error'),
        ]);
        await searchBox.fill('no such problem');
        await page
          .getByText('No items match this search', { exact: true })
          .waitFor();
        expect(await list.count()).toBe(0);
        await searchBox.fill('');
        await page.setViewportSize({ width: 1440, height: 900 });

        // An item in another app cannot be dismissed from this session.
        const otherApp = 'app:other' as AppId;
        const now = new Date().toISOString();
        await runtime.repositories.apps.saveApp({
          id: otherApp,
          slug: 'other',
          name: 'Other workspace',
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        await attention.record({
          appId: otherApp,
          agentId,
          event: { kind: 'internal_error', toolName: 'request_access' },
        });
        const [foreign] = await attention.listOpen({ appId: otherApp });
        const refused = await page.request.post(
          `${origin}/ui/api/attention/${encodeURIComponent(foreign.id)}/dismiss`,
          { headers },
        );
        expect(refused.status()).toBe(404);
        expect(await attention.countOpen({ appId: otherApp })).toBe(1);

        const grant = await runtime.service.pool.query(
          "UPDATE console_access_grants SET role = 'viewer' WHERE app_id = $1",
          [appId],
        );
        expect(grant.rowCount).toBe(1);
        const denied = await page.request.get(`${origin}/ui/api/attention`);
        expect(denied.status()).toBe(403);
        const summary = await page.request.get(
          `${origin}/ui/api/navigation-summary`,
        );
        expect(summary.status()).toBe(200);
        expect(await summary.json()).not.toHaveProperty('attention');
      });
    }, 120_000);
  },
);
