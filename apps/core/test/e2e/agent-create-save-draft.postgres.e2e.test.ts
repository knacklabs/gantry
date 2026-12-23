import { randomBytes } from 'node:crypto';

import type { Page } from 'playwright-core';
import { afterEach, expect, it, vi } from 'vitest';

import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

const realFetch = globalThis.fetch;
afterEach(() => vi.unstubAllGlobals());

// The Console is real; only Slack's web API is faked.
function stubSlackApi() {
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== 'https://slack.com') return realFetch(input, init);
      return new Response(
        JSON.stringify({
          ok: true,
          channels: [],
          response_metadata: { next_cursor: '' },
        }),
      );
    },
  );
}

function signedInConsole(
  run: (input: { page: Page; origin: string }) => Promise<void>,
) {
  vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
  vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
  return withSignedInConsole(async (input) => {
    stubSlackApi();
    await run(input);
  });
}

async function deferChannels(page: Page) {
  await page
    .getByRole('heading', { name: 'Channel account', exact: true })
    .waitFor();
  await page.getByRole('button', { name: 'Set up channels later' }).click();
  await page.getByRole('heading', { name: /^Review/ }).waitFor();
}

// reason: the create flow saves the employee through the real Postgres repositories.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'closes the dialog with a Save draft button when channels are set up later from the employee page',
  () =>
    signedInConsole(async ({ page, origin }) => {
      const csrf = (await page.context().cookies()).find(
        (cookie) => cookie.name === 'gantry_csrf',
      )!.value;
      const created = await page.request.post(`${origin}/ui/api/agents`, {
        headers: { origin, 'x-csrf-token': csrf },
        data: { name: 'Ravi Operations' },
      });
      expect(created.status(), await created.text()).toBe(201);
      const { agent } = (await created.json()) as { agent: { id: string } };
      const employeeUrl = `${origin}/ui/agents/${encodeURIComponent(agent.id)}?tab=conversations`;
      await page.goto(employeeUrl);

      await page
        .getByRole('button', { name: 'Connect a channel account', exact: true })
        .click();
      await deferChannels(page);
      expect(
        await page.getByRole('button', { name: 'Finish setup' }).count(),
      ).toBe(0);
      await page.getByRole('button', { name: 'Save draft' }).click();

      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await page.getByText('Draft saved').waitFor();
      await page.reload();
      await page
        .getByRole('heading', { name: 'Ravi Operations', exact: true })
        .first()
        .waitFor();
    }),
  90_000,
);

// reason: the create flow saves the employee through the real Postgres repositories.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'closes the dialog with a Save draft button when channels are set up later from the new employee page',
  () =>
    signedInConsole(async ({ page, origin }) => {
      await page.goto(origin + '/ui/agents/new');
      await page
        .getByRole('textbox', { name: 'AI employee name' })
        .fill('Mara Support');
      await page
        .getByRole('button', { name: /Built-in Gantry role/ })
        .first()
        .click();
      await page.getByRole('button', { name: 'Continue & save' }).click();
      await page.getByRole('button', { name: 'Skip for now' }).first().click();
      await page.getByRole('heading', { name: /^Capabilities/ }).waitFor();
      await page.getByRole('button', { name: 'Skip for now' }).first().click();
      await deferChannels(page);
      await page.getByRole('button', { name: 'Save draft' }).click();

      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await page.getByText('Draft saved').waitFor();
      await page.waitForURL(/\/ui\/agents$/);
      await page.getByRole('row', { name: /Mara Support/ }).waitFor();
    }),
  90_000,
);

// reason: the create flow saves the employee through the real Postgres repositories.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'shows the new employee on the roster right after Save draft from the roster dialog',
  () =>
    signedInConsole(async ({ page, origin }) => {
      await page.goto(origin + '/ui/agents');
      await page
        .getByRole('heading', { name: 'Roster', exact: true })
        .waitFor();
      await page
        .getByRole('button', { name: 'Onboard an AI employee', exact: true })
        .click();
      const dialog = page.getByRole('dialog');
      await dialog
        .getByRole('textbox', { name: 'AI employee name' })
        .fill('Nina Roster');
      await dialog
        .getByRole('button', { name: /Built-in Gantry role/ })
        .first()
        .click();
      await dialog.getByRole('button', { name: 'Continue & save' }).click();
      await dialog
        .getByRole('button', { name: 'Skip for now' })
        .first()
        .click();
      await dialog.getByRole('heading', { name: /^Capabilities/ }).waitFor();
      await dialog
        .getByRole('button', { name: 'Skip for now' })
        .first()
        .click();
      await deferChannels(page);
      await dialog.getByRole('button', { name: 'Save draft' }).click();

      await dialog.waitFor({ state: 'hidden' });
      // No reload: the roster must already list the new employee.
      await page.getByRole('row', { name: /Nina Roster/ }).waitFor();
    }),
  90_000,
);
