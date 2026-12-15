import type { Locator, Page, Route } from 'playwright-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  showTokenFields,
  workspaceBrowser,
  openWorkspace as openWorkspacePage,
  APP,
  BOT,
  APP_TOKEN,
} from './support/workspace-browser.js';
import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  assertOnboardingVisualBaseline,
  createOnboardingVisualPage,
  freezeOnboardingVisual,
  ONBOARDING_VISUAL_MOTIONS,
  ONBOARDING_VISUAL_THEMES,
  ONBOARDING_VISUAL_VIEWPORTS,
  type OnboardingVisualPage,
} from './support/onboarding-visual.js';

async function expectReadableText(locator: Locator) {
  const ratio = await locator.evaluate((element) => {
    const luminance = (color: string) => {
      const channels = color
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map(Number)
        .map((value) => {
          const channel = value / 255;
          return channel <= 0.04045
            ? channel / 12.92
            : ((channel + 0.055) / 1.055) ** 2.4;
        });
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    let ancestor: Element | null = element;
    while (ancestor) {
      const background = getComputedStyle(ancestor).backgroundColor;
      if (background !== 'transparent' && !background.endsWith(', 0)')) {
        const values = [
          luminance(getComputedStyle(element).color),
          luminance(background),
        ];
        return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
      }
      ancestor = ancestor.parentElement;
    }
    throw new Error('Expected a painted background for contrast.');
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
}

// Authoring gate: this owns the browser-to-B7 contract. Storage tests cannot
// catch a missing screen, wrong form payload, lost cursor, or Continue after a
// failed Join. Real authentication, API, and Postgres; only Slack HTTP is faked.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding workspace (Postgres browser)',
  () => {
    const fixture = workspaceBrowser();
    let page: Page;
    let origin: string;
    let runtime: typeof fixture.current.runtime;
    let browser: typeof fixture.current.browser;
    let slack: typeof fixture.current.slack;
    let calls: URL[];
    beforeEach(() => {
      ({ page, origin, runtime, browser, slack, calls } = fixture.current);
    });
    async function expectSecretsAbsent(target: Page = page) {
      const surfaces = await target.evaluate(() =>
        JSON.stringify({
          local: Object.fromEntries(Object.entries(localStorage)),
          session: Object.fromEntries(Object.entries(sessionStorage)),
          text: document.body.innerText,
        }),
      );
      expect(surfaces).not.toContain(BOT);
      expect(surfaces).not.toContain(APP_TOKEN);
    }

    const next = (target: Page = page) =>
      target.getByRole('button', { name: 'Continue', exact: true });
    const bot = (target: Page = page) =>
      target.getByLabel('Bot user OAuth token', { exact: true });
    const app = (target: Page = page) =>
      target.getByLabel('App-level token', { exact: true });
    const phase = (title: string, target: Page = page) =>
      target.locator('details.workspace-phase').filter({
        has: target.locator('summary').getByText(title, { exact: true }),
      });
    const channels = () =>
      calls.filter((url) => url.pathname === '/api/conversations.list');
    const openWorkspace = (target: Page = page) =>
      openWorkspacePage(target, origin);
    async function fillTokens(target: Page = page, refs = false) {
      await showTokenFields(target);
      await bot(target).fill(refs ? 'env:ONBOARDING_SLACK_BOT_TOKEN' : BOT);
      await app(target).fill(
        refs ? 'env:ONBOARDING_SLACK_APP_TOKEN' : APP_TOKEN,
      );
    }
    async function connect(target: Page = page) {
      const [response] = await Promise.all([
        target.waitForResponse(
          (res) =>
            res.url().endsWith('/ui/api/onboarding/slack/connect') &&
            res.request().method() === 'POST',
        ),
        target.getByRole('button', { name: 'Connect', exact: true }).click(),
      ]);
      if (response.ok())
        await target.getByText('Slack connected', { exact: true }).waitFor();
      else await target.getByRole('alert').first().waitFor();
      return response;
    }
    async function saved() {
      return new PostgresOnboardingSetupRepository(
        runtime.service.db,
      ).getByAppId(APP);
    }

    it('connects Slack with guidance, resumes and reconnects, pages on demand and requires a successful explicit public Join', async () => {
      await openWorkspace();
      expect(await next().isDisabled()).toBe(true);
      const status = (await page.evaluate(`(async () => {
      const { onboardingApi } = await import('/ui/src/features/onboarding/api.ts');
      return onboardingApi.status();
    })()`)) as {
        slackCreateManifestUrl: string;
        slackPermissionGroups: Array<{
          title: string;
          scopes: string[];
        }>;
      };
      const createLink = page.getByRole('link', {
        name: 'Create Gantry Slack App',
      });
      const createPhase = phase('Create the app');
      const connectPhase = phase('Connect it');
      expect(await createLink.isVisible()).toBe(true);
      expect(await app().isVisible()).toBe(false);
      expect(await page.locator('.workspace-heading p').textContent()).toBe(
        'Create a Slack app with everything preconfigured, then paste its two tokens here. Your employee will be ready for the channels you invite it to.',
      );
      expect(await createPhase.textContent()).toContain(
        'One click — Slack opens ready to go',
      );
      expect(await createPhase.textContent()).toContain('20 sec');
      expect(await connectPhase.textContent()).toContain(
        'Paste two tokens and you are done',
      );
      expect(await connectPhase.textContent()).toContain('30 sec');
      expect(
        await page
          .getByRole('button', { name: 'Back', exact: true })
          .isVisible(),
      ).toBe(true);
      expect(await next().isVisible()).toBe(true);
      for (const provider of [
        'Slack',
        'Microsoft Teams',
        'Discord',
        'Telegram',
      ]) {
        const chip = page.getByRole('button', {
          name: new RegExp(provider, 'i'),
        });
        expect(await chip.locator('img').count()).toBe(1);
      }
      expect(
        await page
          .getByRole('button', { name: /^Slack$/ })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      for (const provider of ['Microsoft Teams', 'Telegram', 'Discord'])
        expect(
          await page
            .getByRole('button', {
              name: new RegExp(`${provider}.*coming soon`, 'i'),
            })
            .isDisabled(),
        ).toBe(true);
      const manifest = new URL(status.slackCreateManifestUrl);
      expect(
        JSON.parse(manifest.searchParams.get('manifest_json')!)
          .display_information.name,
      ).toBe('Alex');
      expect(status.slackPermissionGroups.length).toBeGreaterThan(0);
      expect(
        status.slackPermissionGroups.flatMap((group) => group.scopes),
      ).toEqual(expect.arrayContaining(['chat:write', 'channels:read']));
      await page
        .getByRole('button', { name: 'See what it sets up', exact: true })
        .click();
      const manifestDrawer = page.getByRole('dialog', {
        name: 'What the button sets up in Slack',
      });
      expect(await manifestDrawer.locator('pre').textContent()).toBe(
        JSON.stringify(
          JSON.parse(manifest.searchParams.get('manifest_json')!),
          null,
          2,
        ),
      );
      for (const group of status.slackPermissionGroups) {
        await manifestDrawer
          .getByRole('heading', { name: group.title, exact: true })
          .waitFor();
        for (const scope of group.scopes)
          await manifestDrawer.getByText(scope, { exact: true }).waitFor();
      }
      await manifestDrawer
        .getByRole('button', { name: 'Close Slack app manifest', exact: true })
        .click();
      await connectPhase.locator('summary').click();
      expect(await app().isVisible()).toBe(true);
      expect(await createLink.isVisible()).toBe(false);
      const createSummary = createPhase.locator('summary');
      await createSummary.focus();
      await page.keyboard.press('Enter');
      expect(await createLink.isVisible()).toBe(true);
      expect(await app().isVisible()).toBe(false);
      const slackCreateUrl = status.slackCreateManifestUrl;
      const matchSlackCreateUrl = (url: URL) => url.href === slackCreateUrl;
      const routeSlackCreatePage = async (route: Route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<title>Slack app setup</title>',
        });
      await page.context().route(matchSlackCreateUrl, routeSlackCreatePage);
      const [slackAppTab] = await Promise.all([
        page.waitForEvent('popup'),
        createLink.click(),
      ]);
      await slackAppTab.waitForLoadState('domcontentloaded');
      expect(slackAppTab.url()).toBe(slackCreateUrl);
      expect(await app().isVisible()).toBe(true);
      expect(await createLink.isVisible()).toBe(false);
      await page.context().unroute(matchSlackCreateUrl, routeSlackCreatePage);
      await slackAppTab.close();
      await page
        .getByRole('button', { name: 'Where to find the tokens', exact: true })
        .click();
      const tokenDrawer = page.getByRole('dialog', {
        name: 'Where to find the tokens',
      });
      await tokenDrawer
        .getByRole('heading', { name: 'App-level token', exact: true })
        .waitFor();
      await tokenDrawer
        .getByRole('heading', { name: 'Bot user OAuth token', exact: true })
        .waitFor();
      await tokenDrawer
        .getByRole('button', { name: 'Close token guide', exact: true })
        .click();
      const appField = app();
      const botField = bot();
      await appField.fill('wrong-app-prefix');
      await appField.press('Tab');
      await page
        .getByRole('alert')
        .filter({ hasText: 'App-level token must start with xapp-.' })
        .waitFor();
      await appField.fill('xapp-corrected-prefix');
      await page
        .getByRole('alert')
        .filter({ hasText: 'App-level token must start with xapp-.' })
        .waitFor({ state: 'hidden' });
      await botField.fill('wrong-bot-prefix');
      await botField.press('Tab');
      await page
        .getByRole('alert')
        .filter({ hasText: 'Bot user OAuth token must start with xoxb-.' })
        .waitFor();
      await botField.fill('');
      await botField.press('Tab');
      await page
        .getByRole('alert')
        .filter({ hasText: 'Bot user OAuth token is required.' })
        .waitFor();
      await botField.fill(BOT);
      await page
        .getByRole('alert')
        .filter({ hasText: 'Bot user OAuth token is required.' })
        .waitFor({ state: 'hidden' });
      await appField.fill('env:ONBOARDING_SLACK_APP_TOKEN');
      expect(await bot().getAttribute('type')).toBe('password');
      expect(await app().getAttribute('type')).toBe('password');
      await expectSecretsAbsent();
      const connectKeys: string[] = [];
      for (const [upstream, code, guidance] of [
        [
          'not_allowed_token_type',
          'SLACK_WRONG_TOKEN_TYPE',
          /app-level Slack token.*bot token/i,
        ],
        ['missing_scope', 'SLACK_MISSING_SCOPE', /permissions.*invite/i],
        ['token_revoked', 'SLACK_TOKEN_REVOKED', /current bot token/i],
        [
          'team_not_found',
          'SLACK_UNKNOWN_WORKSPACE',
          /Install the Slack app in the workspace/i,
        ],
      ] as const) {
        slack.tokenError = upstream;
        const failed = await connect();
        connectKeys.push(failed.request().headers()['idempotency-key']);
        const { error } = await failed.json();
        expect(error.code).toBe(code);
        expect(error.message).toMatch(guidance);
        await page
          .getByRole('alert')
          .filter({ hasText: error.message })
          .waitFor();
        if (code === 'SLACK_MISSING_SCOPE') {
          await page
            .locator('[data-sonner-toast]')
            .getByText(error.message, { exact: true })
            .waitFor();
        }
        await expectReadableText(page.getByRole('alert'));
        expect(await next().isDisabled()).toBe(true);
        expect((await saved())?.providerAccountId).toBeNull();
      }
      slack.tokenError = undefined;
      const connected = await connect();
      expect(connected.status()).toBe(200);
      connectKeys.push(connected.request().headers()['idempotency-key']);
      expect(new Set(connectKeys).size).toBe(1);
      expect(connectKeys[0]).toBeTruthy();
      expect(connected.request().postDataJSON()).toMatchObject({
        appToken: 'env:ONBOARDING_SLACK_APP_TOKEN',
        botToken: BOT,
      });
      await page.getByText('Slack connected', { exact: true }).waitFor();
      await page
        .getByRole('button', { name: 'Use different tokens', exact: true })
        .waitFor();
      expect(await app().isVisible()).toBe(false);
      expect(await bot().isVisible()).toBe(false);
      await page
        .getByRole('button', { name: 'Use different tokens', exact: true })
        .click();
      expect(await app().inputValue()).toBe('');
      expect(await bot().inputValue()).toBe('');
      await expectSecretsAbsent();
      await page.goto(`${origin}/ui/channel-accounts`);
      await page
        .getByRole('heading', { name: 'Channel accounts', exact: true })
        .waitFor();
      await page
        .getByRole('table')
        .getByText('Acme Support', { exact: true })
        .waitFor();
      await openWorkspace();
      await page.getByText('team-support', { exact: true }).waitFor();
      expect(await next().isDisabled()).toBe(true);
      await page
        .getByText(/private channels.*invite|invite.*private channel/i)
        .first()
        .waitFor();
      expect(
        await page
          .getByRole('button', { name: /Join.*private-project/i })
          .count(),
      ).toBe(0);
      const firstAccount = (await saved())!.providerAccountId;
      // Pending credentials survive reload, but no joined conversation means
      // Step 2 is still the last valid step; do not repair navigation via the rail.
      await page.reload();
      await page
        .getByRole('heading', {
          name: 'Give Alex a place to work',
          exact: true,
        })
        .waitFor();
      await page.getByText('team-support', { exact: true }).waitFor();
      expect(await bot().isVisible()).toBe(false);
      await page.getByText('Slack connected', { exact: true }).waitFor();
      expect((await saved())!.providerAccountId).toBe(firstAccount);
      const beforePaging = channels().length;
      slack.secondPageError = true;
      await page
        .getByRole('button', { name: 'Load more channels', exact: true })
        .click();
      await page.getByRole('alert').waitFor();
      expect(channels()).toHaveLength(beforePaging + 1);
      slack.secondPageError = false;
      await page.getByRole('button', { name: /Retry channel page/i }).click();
      await page.getByText('customer-success', { exact: true }).waitFor();
      expect(
        channels()
          .slice(-2)
          .map((url) => url.searchParams.get('cursor')),
      ).toEqual(['workspace-page-2', 'workspace-page-2']);
      expect(
        channels()
          .slice(-2)
          .every((url) => Number(url.searchParams.get('limit')) <= 100),
      ).toBe(true);
      // Reconnect before testing Join so a joined later page cannot allow Continue.
      vi.stubEnv('ONBOARDING_SLACK_BOT_TOKEN', 'xoxb-workspace-replacement');
      await fillTokens(page, true);
      expect((await connect()).status()).toBe(200);
      await page.getByText('team-support', { exact: true }).waitFor();
      expect((await saved())!.providerAccountId).not.toBe(firstAccount);
      slack.joinError = 'missing_scope';
      const join = page.getByRole('button', { name: /Join.*team-support/i });
      await page.keyboard.press('Tab');
      await join.focus();
      expect(
        await join.evaluate((element) => element === document.activeElement),
      ).toBe(true);
      expect(
        await join.evaluate((element) => {
          const style = getComputedStyle(element);
          return (
            style.boxShadow !== 'none' ||
            (style.outlineStyle !== 'none' &&
              parseFloat(style.outlineWidth) > 0)
          );
        }),
      ).toBe(true);
      await page.keyboard.press('Enter');
      await page
        .getByRole('alert')
        .filter({ hasText: /permissions.*invite/i })
        .waitFor();
      expect(await next().isDisabled()).toBe(true);
      const pending = await saved();
      await page.reload();
      await page
        .getByRole('heading', {
          name: 'Give Alex a place to work',
          exact: true,
        })
        .waitFor();
      await join.waitFor();
      expect(await next().isDisabled()).toBe(true);
      expect((await saved())!.providerAccountId).toBe(
        pending!.providerAccountId,
      );
      const otherTab = await page.context().newPage();
      otherTab.setDefaultTimeout(5000);
      await openWorkspace(otherTab);
      await otherTab
        .getByRole('button', { name: /Join.*team-support/i })
        .waitFor();
      slack.joinError = undefined;
      const [joinedResponse] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().endsWith('/ui/api/onboarding/slack/channels/join') &&
            response.request().method() === 'POST',
        ),
        join.click(),
      ]);
      const joinedResult = await joinedResponse.json();
      const joinedVersion = (await saved())!.version;
      expect(joinedVersion).toBeGreaterThan(pending!.version);
      const joinCallsAfterSuccess = calls.filter(
        (url) => url.pathname === '/api/conversations.join',
      ).length;
      const replayedJoin = await page.evaluate(`(async () => {
        const { onboardingApi } = await import('/ui/src/features/onboarding/api.ts');
        return onboardingApi.joinChannel(${joinedResponse.request().postData()}, { idempotencyKey: ${JSON.stringify(joinedResponse.request().headers()['idempotency-key'])} });
      })()`);
      expect(replayedJoin).toEqual(joinedResult);
      expect((await saved())!.version).toBe(joinedVersion);
      expect(
        calls.filter((url) => url.pathname === '/api/conversations.join'),
      ).toHaveLength(joinCallsAfterSuccess);
      await page.waitForFunction(
        () =>
          !Array.from(document.querySelectorAll('button')).find(
            (element) => element.textContent?.trim() === 'Continue',
          )?.disabled,
      );
      expect(
        await page.getByText('Joined', { exact: true }).count(),
      ).toBeGreaterThan(0);
      expect((await saved())!.conversationId).toBeNull();
      await expectReadableText(next());
      // The other tab should pick up the joined channel without leaving Connect.
      const refreshed = otherTab.waitForResponse('**/ui/api/onboarding/status');
      await otherTab.evaluate(() =>
        window.dispatchEvent(new Event('visibilitychange')),
      );
      expect((await (await refreshed).json()).step).toBe('assignment');
      await otherTab.getByText('Joined', { exact: true }).first().waitFor();
      await otherTab
        .getByRole('heading', { name: 'Give Alex a place to work' })
        .waitFor();
      await otherTab.close();
      await page.reload();
      await page
        .getByRole('heading', { name: 'Put Alex to work', exact: true })
        .waitFor();
      // Deliberately return to Step 2 only after proving durable Join resume.
      await openWorkspace();
      // Refresh replaces the local Join receipt with Slack's current membership.
      slack.joined = false;
      await page
        .getByRole('button', { name: 'Refresh channels', exact: true })
        .click();
      await page.getByRole('button', { name: /Join.*team-support/i }).waitFor();
      expect(await next().isDisabled()).toBe(true);
      const joinCallsBefore = calls.filter(
        (url) => url.pathname === '/api/conversations.join',
      ).length;
      await page.getByRole('button', { name: /Join.*team-support/i }).click();
      await page.waitForFunction(
        () =>
          !Array.from(document.querySelectorAll('button')).find(
            (element) => element.textContent?.trim() === 'Continue',
          )?.disabled,
      );
      expect(
        calls.filter((url) => url.pathname === '/api/conversations.join'),
      ).toHaveLength(joinCallsBefore + 1);
      await next().click();
      await page
        .getByRole('heading', { name: 'Put Alex to work', exact: true })
        .waitFor();
    }, 90_000);

    it('confirms a joined conversation on a later page without joining or assigning it, and resumes its durable version', async () => {
      await openWorkspace();
      await fillTokens();
      expect((await connect()).status()).toBe(200);
      await page.getByText('team-support', { exact: true }).waitFor();
      const pending = await saved();
      expect(await next().isDisabled()).toBe(true);
      const beforeDiscovery = pending!.version;
      await page
        .getByRole('button', { name: 'Load more channels', exact: true })
        .click();
      await page.getByText('customer-success', { exact: true }).waitFor();
      await page.waitForFunction(
        () =>
          !Array.from(document.querySelectorAll('button')).find(
            (element) => element.textContent?.trim() === 'Continue',
          )?.disabled,
      );
      expect((await saved())!.version).toBe(beforeDiscovery);
      const [confirmation] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().endsWith('/ui/api/onboarding/slack/channels/join') &&
            response.request().method() === 'POST',
        ),
        next().click(),
      ]);
      expect(confirmation.request().postDataJSON()).toMatchObject({
        providerAccountId: pending!.providerAccountId,
        externalConversationId: 'CSECOND01',
        confirmOnly: true,
      });
      expect(confirmation.status()).toBe(200);
      const confirmedResult = await confirmation.json();
      await page
        .getByRole('heading', { name: 'Put Alex to work', exact: true })
        .waitFor();
      const confirmed = await saved();
      expect(confirmed!.version).toBeGreaterThan(beforeDiscovery);
      expect(confirmed!.conversationId).toBeNull();
      expect(
        calls.filter((url) => url.pathname === '/api/conversations.join'),
      ).toHaveLength(0);
      expect(
        calls.some(
          (url) =>
            url.pathname === '/api/conversations.info' &&
            url.searchParams.get('channel') === 'CSECOND01',
        ),
      ).toBe(true);
      const replayed = await page.evaluate(`(async () => {
        const { onboardingApi } = await import('/ui/src/features/onboarding/api.ts');
        return onboardingApi.joinChannel(${confirmation.request().postData()}, { idempotencyKey: ${JSON.stringify(confirmation.request().headers()['idempotency-key'])} });
      })()`);
      expect(replayed).toEqual(confirmedResult);
      expect((await saved())!.version).toBe(confirmed!.version);
      expect(
        calls.filter((url) => url.pathname === '/api/conversations.join'),
      ).toHaveLength(0);
      await page.reload();
      await page
        .getByRole('heading', { name: 'Put Alex to work', exact: true })
        .waitFor();
    }, 60_000);

    it('keeps empty and invalid Slack discovery incomplete and retryable without saving workspace progress', async () => {
      await openWorkspace();
      await fillTokens();
      for (const state of ['empty', 'invalid'] as const) {
        slack.discovery = state;
        const response = await connect();
        expect(response.status()).toBeGreaterThanOrEqual(400);
        await page.getByRole('alert').waitFor();
        expect(await next().isDisabled()).toBe(true);
        expect((await saved())!.providerAccountId).toBeNull();
        expect(
          await page
            .getByRole('heading', { name: 'Put Alex to work', exact: true })
            .count(),
        ).toBe(0);
      }
      slack.discovery = 'normal';
      expect((await connect()).status()).toBe(200);
      await page.getByText('team-support', { exact: true }).waitFor();
      expect(await next().isDisabled()).toBe(true);
      slack.privateJoined = true;
      await page
        .getByRole('button', { name: 'Refresh channels', exact: true })
        .click();
      const privateRow = page
        .getByRole('listitem')
        .filter({ hasText: 'private-project' });
      await privateRow.getByText('Joined', { exact: true }).waitFor();
      await page.waitForFunction(
        () =>
          !Array.from(document.querySelectorAll('button')).find(
            (element) => element.textContent?.trim() === 'Continue',
          )?.disabled,
      );
      expect(await next().isEnabled()).toBe(true);
      expect(
        calls.filter((url) => url.pathname === '/api/conversations.join'),
      ).toHaveLength(0);
      await next().click();
      await page
        .getByRole('heading', { name: 'Put Alex to work', exact: true })
        .waitFor();
    }, 60_000);

    it('keeps a connect intent through recent reauthentication and saves only after an explicit retry', async () => {
      // An open local page now renews. Expire the session with the page closed.
      const context = page.context();
      await page.close();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 61 * 60_000);
      page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await openWorkspace();
      const attempts: string[] = [];
      page.on('request', (request) => {
        if (
          request.url().endsWith('/ui/api/onboarding/slack/connect') &&
          request.method() === 'POST'
        )
          attempts.push(request.headers()['idempotency-key']);
      });
      for (const priorFailure of ['none', 'join', 'confirmation'] as const) {
        const previousAccount = (await saved())!.providerAccountId;
        if (priorFailure === 'join') {
          slack.joinError = 'missing_scope';
          await page
            .getByRole('button', { name: /Join.*team-support/i })
            .click();
          await page
            .getByRole('alert')
            .filter({ hasText: /permissions.*invite/i })
            .waitFor();
          slack.joinError = undefined;
          expect(await next().isDisabled()).toBe(true);
        } else if (priorFailure === 'confirmation') {
          slack.joined = true;
          await page
            .getByRole('button', { name: 'Refresh channels', exact: true })
            .click();
          // Membership changes when confirmation starts, after all list refreshes.
          await page.route(
            '**/ui/api/onboarding/slack/channels/join',
            async (route) => {
              slack.joined = false;
              await route.continue();
            },
            { times: 1 },
          );
          await next().click();
          await page.getByRole('alert').waitFor();
          expect(await next().isDisabled()).toBe(true);
        }
        const replacement =
          priorFailure === 'none' ? BOT : `xoxb-replacement-${priorFailure}`;
        await fillTokens();
        await bot().fill(replacement);
        await app().fill(APP_TOKEN);
        // Keep the in-memory Join or confirmation failure through a long sleep.
        if (priorFailure !== 'none') vi.setSystemTime(Date.now() + 61 * 60_000);
        const failed = await connect();
        expect((await failed.json()).error.code).toBe(
          'REAUTHENTICATION_REQUIRED',
        );
        await page
          .getByRole('alert')
          .filter({ hasText: /sign in again/i })
          .waitFor();
        expect((await saved())!.providerAccountId).toBe(previousAccount);
        const retry = page.getByRole('button', {
          name: 'Retry connect',
          exact: true,
        });
        await retry.waitFor();
        const attemptCount = attempts.length;
        const joinCount = calls.filter(
          (url) => url.pathname === '/api/conversations.join',
        ).length;
        if (priorFailure !== 'none') {
          // Authoritative membership can clear the old channel failure, but
          // must not dismiss or reroute the current Connect error.
          slack.joined = true;
          await page
            .getByRole('button', { name: 'Refresh channels', exact: true })
            .click();
          await page
            .getByRole('listitem')
            .filter({ hasText: 'team-support' })
            .getByText('Joined', { exact: true })
            .waitFor();
          await retry.waitFor();
          await page
            .getByRole('alert')
            .filter({ hasText: /sign in again/i })
            .waitFor();
          expect(await next().isDisabled()).toBe(true);
          slack.joined = false;
        }
        const [authorization] = await Promise.all([
          page.waitForEvent('popup'),
          page
            .getByRole('link', {
              name: 'Sign in again in a new tab',
              exact: true,
            })
            .click(),
        ]);
        try {
          await authorization
            .getByRole('button', {
              name: 'Reauthorize this browser',
              exact: true,
            })
            .click();
          await authorization.waitForURL(`${origin}/ui`);
        } finally {
          await authorization.close();
        }
        await page.bringToFront();
        // Headless Chromium keeps both tabs focused, so fire the return event explicitly.
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await page
          .getByRole('alert')
          .filter({ hasText: /sign in again/i })
          .waitFor({ state: 'hidden' });
        await page
          .getByRole('link', { name: /sign in again/i })
          .waitFor({ state: 'hidden' });
        await retry.waitFor();
        expect(attempts).toHaveLength(attemptCount);
        expect(await bot().inputValue()).toBe(replacement);
        expect(await app().inputValue()).toBe(APP_TOKEN);
        const [retried] = await Promise.all([
          page.waitForResponse(
            (response) =>
              response.url().endsWith('/ui/api/onboarding/slack/connect') &&
              response.request().method() === 'POST',
          ),
          retry.click(),
        ]);
        expect(retried.status()).toBe(200);
        expect(retried.request().postDataJSON()).toEqual(
          failed.request().postDataJSON(),
        );
        expect(attempts.slice(attemptCount)).toEqual([
          failed.request().headers()['idempotency-key'],
        ]);
        expect(
          calls.filter((url) => url.pathname === '/api/conversations.join'),
        ).toHaveLength(joinCount);
        await page.getByText('Slack connected', { exact: true }).waitFor();
        await page.getByText('team-support', { exact: true }).waitFor();
        expect((await saved())!.providerAccountId).not.toBe(previousAccount);
        expect(await bot().isVisible()).toBe(false);
        expect(await app().isVisible()).toBe(false);
        expect(await next().isDisabled()).toBe(true);
        await expectSecretsAbsent();
      }
    }, 60_000);

    async function prepareVisual(visual: OnboardingVisualPage, freeze = true) {
      await visual.context.addCookies(await page.context().cookies());
      await openWorkspace(visual.page);
      await visual.page.waitForFunction(
        ({ theme, motion }) =>
          document.documentElement.dataset.theme === theme &&
          document.documentElement.dataset.motion === motion,
        {
          theme: visual.theme,
          motion: visual.motion === 'none' ? 'standard' : 'reduced',
        },
      );
      if (freeze) await freezeOnboardingVisual(visual.page);
    }
    async function capture(
      visual: OnboardingVisualPage,
      name: string,
      animationTimeMs?: number,
    ) {
      expect(
        await visual.page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (visual.viewport.width >= 768) {
        for (const locator of [
          visual.page.locator('.onboarding-content h1'),
          next(visual.page),
          visual.page.getByRole('button', {
            name: /Microsoft Teams.*coming soon/i,
          }),
        ]) {
          const bounds = await locator.boundingBox();
          expect(bounds).not.toBeNull();
          expect(bounds!.y).toBeGreaterThanOrEqual(0);
          expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(
            visual.viewport.height,
          );
        }
      }
      await expectReadableText(visual.page.locator('.workspace-heading p'));
      await assertOnboardingVisualBaseline(visual, {
        screen: 'workspace',
        name,
        fullPage: true,
        animationTimeMs,
      });
    }

    it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')(
      'matches the reviewed workspace design in every viewport, theme and motion preference',
      async () => {
        for (const viewport of Object.values(ONBOARDING_VISUAL_VIEWPORTS))
          for (const theme of ONBOARDING_VISUAL_THEMES)
            for (const motion of ONBOARDING_VISUAL_MOTIONS) {
              const visual = await createOnboardingVisualPage(browser, origin, {
                viewport,
                theme,
                motion,
              });
              try {
                await prepareVisual(visual);
                await capture(visual, 'initial');
              } finally {
                await visual.context.close();
              }
            }
        for (const state of [
          'focused',
          'disabled',
          'validation',
          'error',
          'empty',
          'accordion',
          'success',
        ] as const)
          for (const theme of ONBOARDING_VISUAL_THEMES)
            for (const motion of ONBOARDING_VISUAL_MOTIONS) {
              slack.tokenError = undefined;
              slack.discovery = 'normal';
              slack.joined = false;
              slack.privateJoined = false;
              const visual = await createOnboardingVisualPage(browser, origin, {
                viewport: ONBOARDING_VISUAL_VIEWPORTS.compactDesktop,
                theme,
                motion,
              });
              try {
                await prepareVisual(visual, state !== 'accordion');
                if (state === 'focused') {
                  await visual.page.keyboard.press('Tab');
                  await showTokenFields(visual.page);
                  await bot(visual.page).focus();
                } else if (state === 'disabled') {
                  await showTokenFields(visual.page);
                  expect(await next(visual.page).isDisabled()).toBe(true);
                } else if (state === 'validation') {
                  await showTokenFields(visual.page);
                  await visual.page
                    .getByRole('button', { name: 'Connect', exact: true })
                    .click();
                  await visual.page
                    .getByText('App-level token is required.', {
                      exact: true,
                    })
                    .waitFor();
                  await visual.page
                    .getByText('App-level token is required.', {
                      exact: true,
                    })
                    .scrollIntoViewIfNeeded();
                  expect(await next(visual.page).isDisabled()).toBe(true);
                } else if (
                  state === 'error' ||
                  state === 'empty' ||
                  state === 'success'
                ) {
                  slack.tokenError =
                    state === 'error' ? 'missing_scope' : undefined;
                  slack.discovery = state === 'empty' ? 'empty' : 'normal';
                  slack.joined = state === 'success';
                  await fillTokens(visual.page);
                  await connect(visual.page);
                  if (state === 'success') {
                    await visual.page
                      .getByText('Joined', { exact: true })
                      .first()
                      .waitFor();
                    await visual.page.waitForFunction(
                      () =>
                        !Array.from(document.querySelectorAll('button')).find(
                          (element) =>
                            element.textContent?.trim() === 'Continue',
                        )?.disabled,
                    );
                    await visual.page
                      .getByRole('heading', {
                        name: 'Slack channels',
                        exact: true,
                      })
                      .scrollIntoViewIfNeeded();
                    expect(await next(visual.page).isEnabled()).toBe(true);
                    await visual.page
                      .locator('[data-sonner-toast]')
                      .waitFor({ state: 'hidden' });
                  } else {
                    await visual.page.getByRole('alert').waitFor();
                    await visual.page
                      .getByRole('alert')
                      .scrollIntoViewIfNeeded();
                    expect(await next(visual.page).isDisabled()).toBe(true);
                  }
                } else if (state === 'accordion') {
                  await freezeOnboardingVisual(visual.page, 0);
                  const createSummary = phase(
                    'Create the app',
                    visual.page,
                  ).locator('summary');
                  await phase('Connect it', visual.page)
                    .locator('summary')
                    .click();
                  await createSummary.click();
                }
                if (state === 'accordion') {
                  const animations = await visual.page
                    .locator('.workspace-phase')
                    .first()
                    .locator('.workspace-phase-body')
                    .evaluate((element) => element.getAnimations().length);
                  expect(animations > 0).toBe(motion === 'none');
                  await capture(visual, 'accordion', 0);
                  await capture(visual, 'accordion', 120);
                  await capture(visual, 'accordion', 240);
                }
                await capture(visual, state);
                if (state === 'accordion') {
                  await visual.page
                    .locator('style[data-onboarding-visual-freeze]')
                    .evaluate((element) => element.remove());
                  const summary = phase('Create the app', visual.page).locator(
                    'summary',
                  );
                  await phase('Connect it', visual.page)
                    .locator('summary')
                    .press('Enter');
                  await summary.focus();
                  await visual.page.keyboard.press('Enter');
                  expect(
                    await visual.page
                      .locator('.workspace-phase-body')
                      .first()
                      .evaluate((element) => element.getAnimations().length),
                  ).toBe(0);
                }
              } finally {
                await visual.context.close();
              }
            }
      },
      600_000,
    );
  },
);
