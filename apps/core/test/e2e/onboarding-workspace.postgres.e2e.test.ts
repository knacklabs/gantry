import { checkScreen } from '../../../../.forge/design/render-check.mjs';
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

// Real authentication, API and Postgres. Only Slack HTTP is faked.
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
    const intro = (target: Page) =>
      target.getByText(
        'Create a Slack app with everything preconfigured, then paste its two tokens here. Your employee will be ready for the channels you invite it to.',
        { exact: true },
      );
    async function reopenWithKeyboard(target: Page) {
      await target.getByText('Connect it', { exact: true }).click();
      await app(target).waitFor();
      await target.keyboard.press('Shift+Tab');
      await target.keyboard.press('Enter');
      await target
        .getByRole('link', { name: 'Create Gantry Slack App' })
        .waitFor();
    }
    const appLinkAnimating = (target: Page) =>
      target
        .getByRole('link', { name: 'Create Gantry Slack App' })
        .evaluate((link) =>
          document
            .getAnimations()
            .some(
              ({ effect }) =>
                effect instanceof KeyframeEffect &&
                effect.target?.contains(link),
            ),
        );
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

    it('connects Slack and continues to Assign Work without joining a channel', async () => {
      // Only offer unjoined public channels. Membership is chosen in Assign Work.
      slack.pages = [[{ id: 'CPUBLIC01', name: 'team-support' }]];
      // Reload before connecting so the rendered check stays on step 2.
      await openWorkspace();
      await checkScreen(page, {
        name: 'onboarding-workspace',
        path: page.url(),
        phone: true,
      });
      await fillTokens();
      expect((await connect()).status()).toBe(200);
      expect(await next().isEnabled()).toBe(true);
      await page
        .getByText(
          'Slack workspace connected. Continue to choose its channels.',
        )
        .waitFor();
      await next().focus();
      await page.keyboard.press('Enter');
      await page
        .getByRole('heading', { name: 'Put Alex to work', exact: true })
        .waitFor();
      expect(
        calls.some((url) => url.pathname === '/api/conversations.join'),
      ).toBe(false);
    }, 60_000);

    it('connects Slack with guidance, resumes and reconnects', async () => {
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
      expect(await createLink.isVisible()).toBe(true);
      expect(await app().isVisible()).toBe(false);
      await intro(page).waitFor();
      for (const label of [
        'Create the app',
        'One click — Slack opens ready to go',
        '20 sec',
        'Connect it',
        'Paste two tokens and you are done',
        '30 sec',
      ]) {
        await page.getByText(label, { exact: true }).waitFor();
      }
      expect(
        await page
          .getByRole('button', { name: 'Back', exact: true })
          .isVisible(),
      ).toBe(true);
      expect(await next().isVisible()).toBe(true);
      // The rendered baselines check each provider's artwork.
      expect(
        await page
          .getByRole('button', { name: 'Slack', exact: true })
          .isEnabled(),
      ).toBe(true);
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
      const manifestJson = JSON.parse(
        manifest.searchParams.get('manifest_json')!,
      );
      expect(manifestJson.display_information.name).toBe('Alex');
      expect(manifestJson.oauth_config.scopes.bot).toContain('users:read');
      expect(
        status.slackPermissionGroups.find(
          (group) => group.title === "People's names and photos",
        )?.scopes,
      ).toEqual(['users:read']);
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
      await manifestDrawer
        .getByRole('heading', {
          name: "People's names and photos",
          exact: true,
        })
        .waitFor();
      expect(
        await manifestDrawer.getByText(/"display_information"/).textContent(),
      ).toBe(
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
      await reopenWithKeyboard(page);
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
            .getByRole('region', { name: /Notifications/i })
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
      expect(await next().isEnabled()).toBe(true);
      const firstAccount = (await saved())!.providerAccountId;
      // Connect now unlocks Assign Work before any channel has been joined.
      await page.reload();
      await page
        .getByRole('heading', {
          name: 'Put Alex to work',
          exact: true,
        })
        .waitFor();
      await openWorkspace();
      expect(await bot().isVisible()).toBe(false);
      await page.getByText('Slack connected', { exact: true }).waitFor();
      expect((await saved())!.providerAccountId).toBe(firstAccount);
      vi.stubEnv('ONBOARDING_SLACK_BOT_TOKEN', 'xoxb-workspace-replacement');
      await fillTokens(page, true);
      expect(await next().isDisabled()).toBe(true);
      const context = page.context();
      const csrf = (await context.cookies()).filter(
        (cookie) => cookie.name === 'gantry_csrf',
      );
      await context.clearCookies({ name: 'gantry_csrf' });
      expect((await connect()).status()).toBe(403);
      const blocked = page.getByRole('alert').filter({
        hasText:
          'This request could not be verified. Reload the page, then try again.',
      });
      await blocked.waitFor();
      expect(
        await blocked.evaluate(
          (element) =>
            new Promise<number>((resolve) => {
              const observer = new IntersectionObserver(([entry]) => {
                observer.disconnect();
                resolve(entry.intersectionRatio);
              });
              observer.observe(element);
            }),
        ),
      ).toBe(1);
      await context.addCookies(csrf);
      expect((await connect()).status()).toBe(200);
      const reconnected = await saved();
      expect(reconnected!.providerAccountId).not.toBe(firstAccount);
      await page.reload();
      await page
        .getByRole('heading', {
          name: 'Put Alex to work',
          exact: true,
        })
        .waitFor();
      await openWorkspace();
      expect(await next().isEnabled()).toBe(true);
      expect((await saved())!.providerAccountId).toBe(
        reconnected!.providerAccountId,
      );
      await expectReadableText(next());
    }, 90_000);

    it('keeps empty and invalid Slack discovery incomplete and retryable without saving workspace progress', async () => {
      await openWorkspace();
      await fillTokens();
      await page.context().setOffline(true);
      try {
        await page
          .getByRole('button', { name: 'Connect', exact: true })
          .click();
        await page
          .getByRole('alert')
          .filter({ hasText: 'You’re offline. Reconnect and try again.' })
          .waitFor();
        expect(await next().isDisabled()).toBe(true);
      } finally {
        await page.context().setOffline(false);
      }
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
      expect(await next().isEnabled()).toBe(true);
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
      for (const replacement of [BOT, 'xoxb-workspace-replacement']) {
        const previousAccount = (await saved())!.providerAccountId;
        await fillTokens();
        await bot().fill(replacement);
        if (previousAccount) vi.setSystemTime(Date.now() + 61 * 60_000);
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
        await page.getByText('Slack connected', { exact: true }).waitFor();
        expect((await saved())!.providerAccountId).not.toBe(previousAccount);
        expect(await bot().isVisible()).toBe(false);
        expect(await app().isVisible()).toBe(false);
        expect(await next().isEnabled()).toBe(true);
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
          visual.page.getByRole('heading', {
            name: 'Give Alex a place to work',
          }),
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
      await expectReadableText(intro(visual.page));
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
                  await fillTokens(visual.page);
                  await connect(visual.page);
                  if (state === 'success') {
                    await expect
                      .poll(() => next(visual.page).isEnabled(), {
                        timeout: 10000,
                      })
                      .toBe(true);
                    await visual.page
                      .getByRole('region', { name: /Notifications/i })
                      .getByText(
                        'Slack workspace connected. Continue to choose its channels.',
                      )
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
                  await visual.page
                    .getByText('Connect it', { exact: true })
                    .click();
                  await visual.page
                    .getByText('Create the app', { exact: true })
                    .click();
                  expect(await appLinkAnimating(visual.page)).toBe(
                    motion === 'none',
                  );
                  await capture(visual, 'accordion', 0);
                  await capture(visual, 'accordion', 120);
                  await capture(visual, 'accordion', 240);
                }
                await capture(visual, state);
                if (state === 'accordion') {
                  await visual.page
                    .locator('style[data-onboarding-visual-freeze]')
                    .evaluate((element) => element.remove());
                  await reopenWithKeyboard(visual.page);
                  expect(await appLinkAnimating(visual.page)).toBe(false);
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
