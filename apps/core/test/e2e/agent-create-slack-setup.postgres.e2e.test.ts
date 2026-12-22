import { randomBytes } from 'node:crypto';

import type { Page, Route } from 'playwright-core';
import { afterEach, expect, it, vi } from 'vitest';

import { slackCreateManifestUrl } from '@core/channels/control-provider-catalog.js';
import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import {
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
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

type ConsoleRun = (input: {
  page: Page;
  origin: string;
  runtime: PostgresIntegrationRuntime;
}) => Promise<void>;

function signedInConsole(run: ConsoleRun) {
  vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
  vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
  return withSignedInConsole(async (input) => {
    stubSlackApi();
    await run(input);
  });
}

// Creates an employee with a built-in role and skips to the Channel account step.
async function openAccountStep(page: Page, origin: string, name: string) {
  await page.goto(origin + '/ui/agents/new');
  await page.getByRole('textbox', { name: 'AI employee name' }).fill(name);
  await page
    .getByRole('button', { name: /Built-in Gantry role/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Continue & save' }).click();
  await page.getByRole('button', { name: 'Skip for now' }).first().click();
  await page.getByRole('heading', { name: /^Capabilities/ }).waitFor();
  await page.getByRole('button', { name: 'Skip for now' }).first().click();
  await channelAccountHeading(page).waitFor();
}

function channelAccountHeading(page: Page) {
  return page.getByRole('heading', { name: 'Channel account', exact: true });
}

function addAccountCard(page: Page) {
  return page.getByRole('form', { name: /^Add a channel account/ });
}

// The label of every input in the add-account card; the provider box is a select.
function inputLabels(page: Page) {
  return addAccountCard(page)
    .locator('input')
    .evaluateAll((inputs) =>
      inputs.map((input) => ({
        label: (input as HTMLInputElement).labels?.[0]?.textContent,
        type: (input as HTMLInputElement).type,
      })),
    );
}

function tokenBox(page: Page, name: string) {
  return addAccountCard(page).getByLabel(name, { exact: true });
}

function tokenAlert(page: Page, text: string) {
  return addAccountCard(page).getByRole('alert').filter({ hasText: text });
}

// Radix moves Escape from the create dialog to a new drawer a frame after the drawer
// opens. No person presses Escape that fast, so wait two frames as a person would.
async function openDrawer(page: Page, trigger: string, title: string) {
  await page.getByRole('button', { name: trigger }).click();
  const drawer = page.getByRole('dialog', { name: title });
  await drawer.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  return drawer;
}

async function openStep(page: Page, title: string) {
  await setupStep(page, title).locator('summary').click();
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
  () =>
    signedInConsole(async ({ page, origin }) => {
      await openAccountStep(page, origin, 'Mara Support');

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
    }),
  90_000,
);

// reason: the create flow saves the employee through the real Postgres repositories.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'opens both Slack drawers and shows only the two token boxes',
  () =>
    signedInConsole(async ({ page, origin }) => {
      await openAccountStep(page, origin, 'Mara Support');
      expect(await inputLabels(page)).toEqual([
        { label: 'App-level token', type: 'password' },
        { label: 'Bot user OAuth token', type: 'password' },
      ]);

      await openStep(page, 'Connect it');
      await tokenBox(page, 'App-level token').fill('xapp-1-typed-before');
      const expectStepKept = async () => {
        await channelAccountHeading(page).waitFor();
        expect(await tokenBox(page, 'App-level token').inputValue()).toBe(
          'xapp-1-typed-before',
        );
      };

      await openStep(page, 'Create the app');
      const manifest = await openDrawer(
        page,
        'See what it sets up',
        'What the button sets up in Slack',
      );
      await manifest
        .getByRole('heading', { name: 'Core messaging', exact: true })
        .waitFor();
      await page.keyboard.press('Escape');
      await manifest.waitFor({ state: 'hidden' });
      await expectStepKept();

      await openStep(page, 'Connect it');
      const guide = await openDrawer(
        page,
        'Where to find the tokens',
        'Where to find the tokens',
      );
      await guide
        .getByText('Basic Information → App-Level Tokens', { exact: false })
        .waitFor();
      await guide.getByRole('button', { name: 'Close token guide' }).click();
      await guide.waitFor({ state: 'hidden' });
      await expectStepKept();
    }),
  90_000,
);

// reason: the create flow saves the employee through the real Postgres repositories.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'names the wrong token and keeps Save off until both look right',
  () =>
    signedInConsole(async ({ page, origin, runtime }) => {
      await openAccountStep(page, origin, 'Mara Support');
      await openStep(page, 'Connect it');
      const save = addAccountCard(page).getByRole('button', {
        name: 'Save account',
      });
      const appMessage = tokenAlert(
        page,
        'App-level token must start with xapp-.',
      );
      const botMessage = tokenAlert(
        page,
        'Bot user OAuth token must start with xoxb-.',
      );

      await tokenBox(page, 'App-level token').fill('xoxb-1-pasted-in-app-box');
      await appMessage.waitFor();
      expect(await save.isDisabled()).toBe(true);

      await tokenBox(page, 'App-level token').fill('xapp-1-app-token');
      await appMessage.waitFor({ state: 'detached' });
      expect(await save.isDisabled()).toBe(true);

      await tokenBox(page, 'Bot user OAuth token').fill('env:SLACK_BOT_TOKEN');
      await botMessage.waitFor();
      expect(await save.isDisabled()).toBe(true);

      await tokenBox(page, 'Bot user OAuth token').fill('xoxb-1-bot-token');
      await botMessage.waitFor({ state: 'detached' });
      expect(await save.isEnabled()).toBe(true);
      expect(
        await runtime.repositories.providerAccounts.listProviderAccounts(
          'default',
        ),
      ).toEqual([]);
    }),
  90_000,
);

// reason: the create flow saves the employee through the real Postgres repositories.
it.skipIf(!hasPostgresIntegrationDatabase)(
  "saves the Slack account under the employee's name and moves to Conversation",
  () =>
    signedInConsole(async ({ page, origin, runtime }) => {
      await openAccountStep(page, origin, 'Mara Support');
      await openStep(page, 'Connect it');
      await tokenBox(page, 'App-level token').fill('xapp-1-app-token');
      await tokenBox(page, 'Bot user OAuth token').fill('xoxb-1-bot-token');
      // The step has no address of its own; a hash keeps checkScreen from reloading it away.
      await checkScreen(page, {
        name: 'console-new-employee-slack',
        path: page.url() + '#slack-account',
      });
      await channelAccountHeading(page).waitFor();

      await addAccountCard(page)
        .getByRole('button', { name: 'Save account' })
        .click();
      await page
        .getByRole('heading', { name: 'Conversation', exact: true })
        .waitFor();
      const accounts =
        await runtime.repositories.providerAccounts.listProviderAccounts(
          'default',
        );
      const agent = (
        await runtime.repositories.agents.listAgents('default')
      ).find((candidate) => candidate.name === 'Mara Support');
      expect(accounts).toHaveLength(1);
      expect(accounts[0]).toMatchObject({
        agentId: agent?.id,
        providerId: 'slack',
        label: 'Mara Support',
      });
      expect(Object.keys(accounts[0]!.runtimeSecretRefs).sort()).toEqual([
        'app_token',
        'bot_token',
      ]);

      await page.goto(origin + '/ui/channel-accounts');
      await page.getByRole('row', { name: /Mara Support/ }).waitFor();

      // Other providers keep their own credential boxes, with no label box.
      await openAccountStep(page, origin, 'Tess Telegram');
      await page
        .getByRole('combobox', { name: 'Provider' })
        .selectOption('telegram');
      expect(await inputLabels(page)).toEqual([
        { label: 'Bot Token', type: 'password' },
      ]);
    }),
  90_000,
);
