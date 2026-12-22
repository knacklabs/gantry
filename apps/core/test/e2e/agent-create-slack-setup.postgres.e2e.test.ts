import { randomBytes } from 'node:crypto';

import type { Page, Route } from 'playwright-core';
import { afterEach, expect, it, vi } from 'vitest';

import { slackCreateManifestUrl } from '@core/channels/control-provider-catalog.js';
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

function createAppLink(page: Page) {
  return page
    .getByRole('dialog')
    .getByRole('link', { name: 'Create Gantry Slack App' })
    .and(page.locator('[href]'));
}

function setupStep(page: Page, title: string) {
  return page
    .getByRole('dialog')
    .locator('details', { has: page.getByText(title, { exact: true }) });
}

async function expectManifestFor(page: Page, employeeName: string) {
  const link = createAppLink(page);
  await link.waitFor();
  const href = await link.getAttribute('href');
  expect(href).toBe(slackCreateManifestUrl(employeeName));
  const manifest = JSON.parse(
    new URL(href!).searchParams.get('manifest_json')!,
  );
  expect(manifest.display_information.name).toBe(employeeName);
  expect(manifest.features.bot_user.display_name).toBe(employeeName);
  return { link, href: href! };
}

// reason: the create flow saves the employee through the real Postgres repositories.
it.skipIf(!hasPostgresIntegrationDatabase)(
  "shows the Create Slack app link with the employee's manifest",
  () => {
    vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
    vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
    return withSignedInConsole(async ({ page, origin }) => {
      stubSlackApi();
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
      await page
        .getByRole('heading', { name: 'Channel account', exact: true })
        .waitFor();

      expect(
        await page.getByRole('combobox', { name: 'Provider' }).inputValue(),
      ).toBe('slack');
      const { link, href } = await expectManifestFor(page, 'Mara Support');
      expect(await link.getAttribute('target')).toBe('_blank');
      const connect = setupStep(page, 'Connect it');
      expect(await connect.evaluate((el: HTMLDetailsElement) => el.open)).toBe(
        false,
      );

      const matchSlack = (url: URL) => url.href === href;
      const fulfillSlack = (route: Route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<title>Slack app setup</title>',
        });
      await page.context().route(matchSlack, fulfillSlack);
      const [slackTab] = await Promise.all([
        page.context().waitForEvent('page'),
        link.click(),
      ]);
      await slackTab.close();
      await page.context().unroute(matchSlack, fulfillSlack);
      expect(await connect.evaluate((el: HTMLDetailsElement) => el.open)).toBe(
        true,
      );

      // The existing employee path opens the same step with that employee's name.
      const csrf = (await page.context().cookies()).find(
        (cookie) => cookie.name === 'gantry_csrf',
      )!.value;
      const created = await page.request.post(`${origin}/ui/api/agents`, {
        headers: { origin, 'x-csrf-token': csrf },
        data: { name: 'Ravi Operations' },
      });
      expect(created.status(), await created.text()).toBe(201);
      const { agent } = (await created.json()) as { agent: { id: string } };
      await page.goto(
        `${origin}/ui/agents/${encodeURIComponent(agent.id)}?tab=conversations`,
      );
      await page
        .getByRole('button', { name: 'Connect a channel account', exact: true })
        .click();
      await expectManifestFor(page, 'Ravi Operations');
    });
  },
  90_000,
);
