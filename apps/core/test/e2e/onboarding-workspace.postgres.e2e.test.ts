import { randomBytes } from 'node:crypto';
import path from 'node:path';

import {
  chromium,
  type Browser,
  type Page,
  type Locator,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import {
  createDefaultRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { SLACK_REQUIRED_BOT_SCOPES } from '@core/cli/slack-install-scopes.js';
import type { AppId } from '@core/domain/app/app.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import {
  assertOnboardingVisualBaseline,
  createOnboardingVisualPage,
  freezeOnboardingVisual,
  ONBOARDING_VISUAL_MOTIONS,
  ONBOARDING_VISUAL_THEMES,
  ONBOARDING_VISUAL_VIEWPORTS,
  type OnboardingVisualPage,
} from './support/onboarding-visual.js';

const APP = 'default' as AppId;
const BOT = 'xoxb-workspace-browser-fixture';
const APP_TOKEN = 'xapp-workspace-browser-fixture';
const PUBLIC = 'CPUBLIC01';
const PRIVATE = 'GPRIVATE1';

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
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let origin: string;
    let tokenError: string | undefined;
    let joinError: string | undefined;
    let secondPageError: boolean;
    let discovery: 'normal' | 'empty' | 'invalid';
    let joined: boolean;
    let privateJoined: boolean;
    const calls: URL[] = [];
    const originalFetch = globalThis.fetch;

    beforeEach(async () => {
      calls.length = 0;
      tokenError = undefined;
      joinError = undefined;
      secondPageError = false;
      discovery = 'normal';
      joined = false;
      privateJoined = false;
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      vi.stubEnv('ONBOARDING_SLACK_BOT_TOKEN', BOT);
      vi.stubEnv('ONBOARDING_SLACK_APP_TOKEN', APP_TOKEN);
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'workspace_browser',
      });
      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const port = await reserveControlPort();
      origin = `http://127.0.0.1:${port}`;
      const settings = createDefaultRuntimeSettings();
      settings.authentication.canonicalOrigin = origin;
      saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
      vi.stubGlobal(
        'fetch',
        async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(
            typeof input === 'string' || input instanceof URL
              ? input
              : input.url,
          );
          if (url.origin !== 'https://slack.com')
            return originalFetch(input, init);
          calls.push(url);
          if (url.pathname === '/api/auth.test')
            return Response.json(
              tokenError
                ? { ok: false, error: tokenError }
                : {
                    ok: true,
                    user_id: 'UBOT12345',
                    team_id: 'T12345678',
                    bot_id: 'BBOT12345',
                  },
              {
                headers: {
                  'x-oauth-scopes': SLACK_REQUIRED_BOT_SCOPES.join(','),
                },
              },
            );
          if (url.pathname === '/api/apps.connections.open')
            return Response.json({
              ok: true,
              url: 'wss://example.invalid/socket',
            });
          if (url.pathname === '/api/conversations.list') {
            const second =
              url.searchParams.get('cursor') === 'workspace-page-2';
            if (second && secondPageError)
              return Response.json({ ok: false, error: 'ratelimited' });
            return Response.json({
              ok: true,
              channels:
                discovery === 'empty'
                  ? []
                  : discovery === 'invalid'
                    ? [{ id: 'not-a-channel', name: 'invalid' }]
                    : second
                      ? [
                          {
                            id: 'CSECOND01',
                            name: 'customer-success',
                            is_member: true,
                          },
                        ]
                      : [
                          {
                            id: PUBLIC,
                            name: 'team-support',
                            is_member: joined,
                          },
                          {
                            id: PRIVATE,
                            name: 'private-project',
                            is_private: true,
                            is_member: privateJoined,
                          },
                        ],
              response_metadata: {
                next_cursor:
                  discovery === 'normal' && !second ? 'workspace-page-2' : '',
              },
            });
          }
          if (url.pathname === '/api/conversations.info') {
            const id = url.searchParams.get('channel');
            return Response.json({
              ok: true,
              channel: {
                id,
                name: 'team-support',
                is_member:
                  id === 'CSECOND01' ||
                  (id === PUBLIC && joined) ||
                  (id === PRIVATE && privateJoined),
                is_private: id === PRIVATE,
              },
            });
          }
          if (url.pathname === '/api/conversations.join') {
            if (joinError)
              return Response.json({ ok: false, error: joinError });
            joined = true;
            return Response.json({
              ok: true,
              channel: { id: PUBLIC, name: 'team-support', is_member: true },
            });
          }
          throw new Error(`Unexpected Slack endpoint ${url.pathname}`);
        },
      );
      api = await startTestControlServer({
        token: 'workspace-browser',
        appId: APP,
        scopes: ['memory:read'],
      });
      vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
      web = await createServer({
        configFile: path.resolve('apps/web/vite.config.ts'),
        root: path.resolve('apps/web'),
        server: { host: '127.0.0.1', port, strictPort: true },
      });
      await web.listen();
      browser = await chromium.launch({
        headless: true,
        args: ['--disable-gpu', '--disable-partial-raster'],
      });
      const context = await browser.newContext({
        viewport: ONBOARDING_VISUAL_VIEWPORTS.compactDesktop,
      });
      page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const { createLocalAuthorizationUrl } =
        await import('@core/control/server/routes/browser-auth.js');
      await page.goto(
        await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
      );
      await page.waitForURL(`${origin}/ui`);
      // Create Step 1 through its authenticated browser API, never direct inserts.
      await page.evaluate(`(async () => {
      const { onboardingApi } = await import('/ui/src/features/onboarding/api.ts');
      await onboardingApi.checkModel({ providerId: 'anthropic', authMode: 'api_key', modelAlias: 'sonnet', agentHarness: 'auto', credentialPayload: { apiKey: 'sk-ant-workspace-browser' } }, { idempotencyKey: 'workspace-model' });
      await onboardingApi.setup({ name: 'Alex', jobTitle: 'Support', rolePrompt: 'Help the team.', providerId: 'anthropic', authMode: 'api_key', modelAlias: 'sonnet', agentHarness: 'auto' }, { idempotencyKey: 'workspace-employee' });
    })()`);
    }, 60_000);

    afterEach(async () => {
      vi.useRealTimers();
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }, 60_000);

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
      target.getByLabel('Bot token', { exact: true });
    const app = (target: Page = page) =>
      target.getByLabel('App token', { exact: true });
    const channels = () =>
      calls.filter((url) => url.pathname === '/api/conversations.list');
    async function openWorkspace(target: Page = page) {
      await target.goto(`${origin}/ui/onboarding`);
      await target.locator('.onboarding-content h1').waitFor();
      const step = target.getByRole('button', { name: /Connect Workspace/ });
      if ((await step.count()) && (await step.isEnabled())) await step.click();
      await target
        .getByRole('button', { name: /^(Connect|Reconnect) workspace$/ })
        .waitFor();
    }
    async function fillTokens(target: Page = page, refs = false) {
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
        target
          .getByRole('button', { name: /^(Connect|Reconnect) workspace$/ })
          .click(),
      ]);
      // The response precedes saved-status reload and the version-keyed remount.
      await target.waitForFunction(() =>
        Array.from(document.querySelectorAll('button')).some(
          (button) =>
            /^(Connect|Reconnect) workspace$/.test(
              button.textContent?.trim() ?? '',
            ) && !button.disabled,
        ),
      );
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
    })()`)) as { slackCreateManifestUrl: string };
      const createDisclosure = page
        .locator('summary')
        .filter({ hasText: 'Create a Slack app' });
      await createDisclosure.click();
      const create = page.getByRole('link', {
        name: /Create.*Slack|Create app/i,
      });
      expect(await create.getAttribute('href')).toBe(
        status.slackCreateManifestUrl,
      );
      const manifest = new URL(status.slackCreateManifestUrl);
      expect(
        JSON.parse(manifest.searchParams.get('manifest_json')!)
          .display_information.name,
      ).toBe('Alex');
      await createDisclosure.click();
      expect(
        await page
          .locator('p')
          .filter({ hasText: /same Slack app/i })
          .isVisible(),
      ).toBe(true);
      for (const provider of ['Microsoft Teams', 'Telegram', 'Discord'])
        expect(
          await page
            .getByRole('button', {
              name: new RegExp(`${provider}.*coming soon`, 'i'),
            })
            .isDisabled(),
        ).toBe(true);
      await fillTokens();
      expect(await bot().getAttribute('type')).toBe('password');
      expect(await app().getAttribute('type')).toBe('password');
      await expectSecretsAbsent();
      const connectKeys: string[] = [];
      for (const [upstream, code, guidance] of [
        [
          'not_allowed_token_type',
          'SLACK_WRONG_TOKEN_TYPE',
          /matching fields/i,
        ],
        ['missing_scope', 'SLACK_MISSING_SCOPE', /permissions.*invite/i],
        ['token_revoked', 'SLACK_TOKEN_REVOKED', /new Slack tokens/i],
        ['team_not_found', 'SLACK_UNKNOWN_WORKSPACE', /same Slack workspace/i],
      ] as const) {
        tokenError = upstream;
        const failed = await connect();
        connectKeys.push(failed.request().headers()['idempotency-key']);
        expect((await failed.json()).error.code).toBe(code);
        await page.getByRole('alert').filter({ hasText: guidance }).waitFor();
        await expectReadableText(page.getByRole('alert'));
        expect(await next().isDisabled()).toBe(true);
        expect((await saved())?.providerAccountId).toBeNull();
      }
      tokenError = undefined;
      const connected = await connect();
      expect(connected.status()).toBe(200);
      connectKeys.push(connected.request().headers()['idempotency-key']);
      expect(new Set(connectKeys).size).toBe(1);
      expect(connectKeys[0]).toBeTruthy();
      await page.getByText('team-support', { exact: true }).waitFor();
      expect(await bot().inputValue()).toBe('');
      expect(await app().inputValue()).toBe('');
      await expectSecretsAbsent();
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
      expect(await bot().inputValue()).toBe('');
      expect((await saved())!.providerAccountId).toBe(firstAccount);
      const beforePaging = channels().length;
      secondPageError = true;
      await page
        .getByRole('button', { name: 'Load more channels', exact: true })
        .click();
      await page.getByRole('alert').waitFor();
      expect(channels()).toHaveLength(beforePaging + 1);
      secondPageError = false;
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
      joinError = 'missing_scope';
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
      joinError = undefined;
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
      await page.reload();
      await page
        .getByRole('heading', { name: 'Put Alex to work', exact: true })
        .waitFor();
      // Deliberately return to Step 2 only after proving durable Join resume.
      await openWorkspace();
      // Refresh replaces the local Join receipt with Slack's current membership.
      joined = false;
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
        discovery = state;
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
      discovery = 'normal';
      expect((await connect()).status()).toBe(200);
      await page.getByText('team-support', { exact: true }).waitFor();
      expect(await next().isDisabled()).toBe(true);
      privateJoined = true;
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
      await openWorkspace();
      const attempts: string[] = [];
      page.on('request', (request) => {
        if (
          request.url().endsWith('/ui/api/onboarding/slack/connect') &&
          request.method() === 'POST'
        )
          attempts.push(request.headers()['idempotency-key']);
      });
      vi.useFakeTimers({ toFake: ['Date'] });
      for (const priorFailure of ['none', 'join', 'confirmation'] as const) {
        const previousAccount = (await saved())!.providerAccountId;
        if (priorFailure === 'join') {
          joinError = 'missing_scope';
          await page
            .getByRole('button', { name: /Join.*team-support/i })
            .click();
          await page
            .getByRole('alert')
            .filter({ hasText: /permissions.*invite/i })
            .waitFor();
          joinError = undefined;
          expect(await next().isDisabled()).toBe(true);
        } else if (priorFailure === 'confirmation') {
          joined = true;
          await page
            .getByRole('button', { name: 'Refresh channels', exact: true })
            .click();
          await page.waitForFunction(
            () =>
              !Array.from(document.querySelectorAll('button')).find(
                (element) => element.textContent?.trim() === 'Continue',
              )?.disabled,
          );
          joined = false;
          await next().click();
          await page.getByRole('alert').waitFor();
          expect(await next().isDisabled()).toBe(true);
        }
        const replacement =
          priorFailure === 'none' ? BOT : `xoxb-replacement-${priorFailure}`;
        await bot().fill(replacement);
        await app().fill(APP_TOKEN);
        await page
          .getByLabel('Workspace name', { exact: true })
          .fill(`Workspace ${priorFailure}`);
        vi.setSystemTime(Date.now() + 11 * 60_000);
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
          joined = true;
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
          joined = false;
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
        await page.getByText('team-support', { exact: true }).waitFor();
        expect((await saved())!.providerAccountId).not.toBe(previousAccount);
        expect(await bot().inputValue()).toBe('');
        expect(await app().inputValue()).toBe('');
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
              tokenError = undefined;
              discovery = 'normal';
              joined = false;
              privateJoined = false;
              const visual = await createOnboardingVisualPage(browser, origin, {
                viewport: ONBOARDING_VISUAL_VIEWPORTS.compactDesktop,
                theme,
                motion,
              });
              try {
                await prepareVisual(visual, state !== 'accordion');
                if (state === 'focused') {
                  await visual.page.keyboard.press('Tab');
                  await bot(visual.page).focus();
                } else if (state === 'validation') {
                  await visual.page
                    .getByLabel('Workspace name', { exact: true })
                    .fill('');
                  await visual.page
                    .getByRole('button', {
                      name: /^(Connect|Reconnect) workspace$/,
                    })
                    .click();
                  await visual.page
                    .getByText('Name the workspace.', { exact: true })
                    .waitFor();
                  await visual.page
                    .getByText('Name the workspace.', { exact: true })
                    .scrollIntoViewIfNeeded();
                  expect(await next(visual.page).isDisabled()).toBe(true);
                } else if (
                  state === 'error' ||
                  state === 'empty' ||
                  state === 'success'
                ) {
                  tokenError = state === 'error' ? 'missing_scope' : undefined;
                  discovery = state === 'empty' ? 'empty' : 'normal';
                  joined = state === 'success';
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
                  await visual.page
                    .locator('summary')
                    .filter({ hasText: 'Create a Slack app' })
                    .click();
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
                  const summary = visual.page.locator('summary').first();
                  await summary.focus();
                  await visual.page.keyboard.press('Enter');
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
