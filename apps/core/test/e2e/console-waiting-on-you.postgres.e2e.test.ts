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
        const list = page.getByRole('list', { name: 'Needs your attention' });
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
        await modelRow
          .getByText('Add the openai login on Model providers.', {
            exact: true,
          })
          .waitFor();
        await errorRow
          .getByText(
            'Ask Cedar to try again. If it happens again, check the runtime logs.',
            { exact: true },
          )
          .waitFor();
        expect(await modelRow.innerText()).toContain('Cedar · Last seen');
        // Newest last seen first.
        expect(await list.getByRole('listitem').allInnerTexts()).toEqual([
          expect.stringContaining(modelSummary),
          expect.stringContaining(errorSummary),
        ]);
        await errorRow
          .getByRole('link', { name: 'Open diagnostics' })
          .waitFor();
        await checkScreen(page, {
          name: 'console-waiting-on-you-stuck-items',
          path: `${origin}/ui/interactions`,
        });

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

        await errorRow.getByRole('button', { name: 'Dismiss' }).click();
        await errorRow.waitFor({ state: 'detached' });
        await page.reload();
        await page
          .getByText('Nothing is stuck right now', { exact: true })
          .waitFor();
        expect(
          await page
            .getByRole('navigation')
            .getByLabel(/stuck item/)
            .count(),
        ).toBe(0);
        expect(await attention.countOpen({ appId })).toBe(0);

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
