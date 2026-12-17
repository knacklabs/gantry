import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import {
  chromium,
  type Browser,
  type Locator,
  type Page,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, vi } from 'vitest';

import {
  createDefaultRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { SLACK_REQUIRED_BOT_SCOPES } from '@core/cli/slack-install-scopes.js';
import type { AppId } from '@core/domain/app/app.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  type PostgresIntegrationRuntime,
} from '../../harness/postgres-integration-runtime.js';
import { ONBOARDING_VISUAL_VIEWPORTS } from './onboarding-visual.js';
export const APP = 'default' as AppId;
export const BOT = 'xoxb-workspace-browser-fixture';
export const APP_TOKEN = 'xapp-workspace-browser-fixture';
const PUBLIC = 'CPUBLIC01';
const PRIVATE = 'GPRIVATE1';

const channelPages = [
  [
    { id: PUBLIC, name: 'team-support' },
    { id: PRIVATE, name: 'private-project' },
    ...Array.from({ length: 19 }, (_, i) => ({
      id: 'CTEAM000' + i,
      name: 'team-' + i,
    })),
  ],
  [
    { id: 'CSECOND01', name: 'customer-success' },
    ...Array.from({ length: 9 }, (_, i) => ({
      id: 'CPROJECT' + i,
      name: 'project-' + i,
    })),
  ],
  Array.from({ length: 3 }, (_, i) => ({
    id: 'CPROJECT' + (i + 9),
    name: 'project-' + (i + 9),
  })),
];
const names = new Map(channelPages.flat().map(({ id, name }) => [id, name]));
const memberIds = [
  'UAPPROVER',
  'UREPLIER',
  'UOTHER01',
  'UOTHER02',
  'UOTHER03',
  'UOTHER04',
];
const memberName = (id: string) => (id === 'UAPPROVER' ? 'Alex Morgan' : id);

export function workspaceBrowser() {
  let runtime: PostgresIntegrationRuntime;
  let api: Awaited<ReturnType<typeof startTestControlServer>>;
  let web: ViteDevServer;
  let browser: Browser;
  let page: Page;
  let origin: string;
  let slack: {
    tokenError: string | undefined;
    joinError: string | undefined;
    secondPageError: boolean;
    firstPageGate?: Promise<void>;
    secondPageGate?: Promise<void>;
    pages: typeof channelPages;
    members: string[];
    usersPermission: boolean;
    discovery: 'normal' | 'empty' | 'invalid';
    joined: boolean;
    privateJoined: boolean;
    failJoin: Set<string>;
    rateLimitOnce: string | undefined;
  };
  const calls: URL[] = [];
  const callTimes: number[] = [];
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    calls.length = 0;
    callTimes.length = 0;
    const joined = new Set(['CSECOND01']);
    function channel(id: string) {
      return {
        id,
        name: names.get(id),
        is_private: id === PRIVATE,
        is_member: joined.has(id),
      };
    }
    slack = {
      tokenError: undefined,
      joinError: undefined,
      secondPageError: false,
      failJoin: new Set(),
      rateLimitOnce: undefined,
      members: [...memberIds],
      usersPermission: true,
      pages: [...channelPages],
      discovery: 'normal',
      get joined() {
        return joined.has(PUBLIC);
      },
      set joined(value) {
        if (value) joined.add(PUBLIC);
        else joined.delete(PUBLIC);
      },
      get privateJoined() {
        return joined.has(PRIVATE);
      },
      set privateJoined(value) {
        if (value) joined.add(PRIVATE);
        else joined.delete(PRIVATE);
      },
    };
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
          typeof input === 'string' || input instanceof URL ? input : input.url,
        );
        if (url.origin !== 'https://slack.com')
          return originalFetch(input, init);
        calls.push(url);
        callTimes.push(Date.now());
        if (url.pathname === '/api/auth.test')
          return Response.json(
            slack.tokenError
              ? { ok: false, error: slack.tokenError }
              : {
                  ok: true,
                  user_id: 'UBOT12345',
                  team_id: 'T12345678',
                  team: 'Acme Support',
                  bot_id: 'BBOT12345',
                },
            {
              headers: {
                'x-oauth-scopes': SLACK_REQUIRED_BOT_SCOPES.join(','),
              },
            },
          );
        if (url.pathname === '/api/users.list' && !slack.usersPermission)
          return Response.json({ ok: false, error: 'missing_scope' });
        if (url.pathname === '/api/users.list')
          return Response.json({
            ok: true,
            members: slack.members.map((id) => ({
              id,
              real_name: memberName(id),
              is_bot: id === 'UOTHERBOT',
            })),
            response_metadata: { next_cursor: '' },
          });
        if (url.pathname === '/api/apps.connections.open')
          return Response.json({
            ok: true,
            url: 'wss://example.invalid/socket',
          });
        if (url.pathname === '/api/conversations.list') {
          const { pages } = slack;
          const cursor = url.searchParams.get('cursor');
          const index = cursor ? Number(cursor.split('-').at(-1)) - 1 : 0;
          if (index === 0) await slack.firstPageGate;
          if (index === 1) {
            await slack.secondPageGate;
            if (slack.secondPageError)
              return Response.json({ ok: false, error: 'ratelimited' });
          }
          return Response.json({
            ok: true,
            channels:
              slack.discovery === 'empty'
                ? []
                : slack.discovery === 'invalid'
                  ? [{ id: 'not-a-channel', name: 'invalid' }]
                  : pages[index]
                      .map(({ id, name }) => ({
                        ...channel(id),
                        name,
                      }))
                      .filter(
                        (item) => item.id !== PRIVATE || joined.has(PRIVATE),
                      ),
            response_metadata: {
              next_cursor:
                slack.discovery === 'normal' && pages[index + 1]
                  ? `workspace-page-${index + 2}`
                  : '',
            },
          });
        }
        if (url.pathname === '/api/conversations.members') {
          return Response.json({
            ok: true,
            members: slack.members,
            response_metadata: { next_cursor: '' },
          });
        }
        if (url.pathname === '/api/users.info') {
          const id = url.searchParams.get('user');
          return Response.json({
            ok: true,
            user: {
              id,
              profile: {
                display_name: memberName(id),
              },
            },
          });
        }
        if (url.pathname === '/api/conversations.info') {
          const id = url.searchParams.get('channel')!;
          if (slack.rateLimitOnce === id) {
            slack.rateLimitOnce = undefined;
            return Response.json(
              { ok: false, error: 'ratelimited' },
              { status: 429, headers: { 'Retry-After': '3' } },
            );
          }
          return Response.json({
            ok: true,
            channel: channel(id),
          });
        }
        if (url.pathname === '/api/conversations.join') {
          const { channel: id } = JSON.parse(String(init?.body));
          if (slack.failJoin.has(id))
            return Response.json({ ok: false, error: 'not_in_channel' });
          if (slack.joinError)
            return Response.json({ ok: false, error: slack.joinError });
          joined.add(id);
          return Response.json({ ok: true, channel: channel(id) });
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
    await page.waitForURL(`${origin}/ui/onboarding`);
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

  return {
    get current() {
      return { page, origin, runtime, browser, slack, calls, callTimes };
    },
  };
}

export async function openWorkspace(target: Page, origin: string) {
  await target.goto(`${origin}/ui/onboarding`);
  await target
    .getByRole('heading', {
      name: /Give Alex a place to work|Put Alex to work/,
    })
    .waitFor();
  const step = target.getByRole('button', { name: /Connect Workspace/ });
  if ((await step.count()) && (await step.isEnabled())) await step.click();
  await target.getByText('Create the app', { exact: true }).waitFor();
}

export async function showTokenFields(page: Page) {
  await page.getByText('Connect it', { exact: true }).click();
  const reconnect = page.getByRole('button', {
    name: 'Use different tokens',
    exact: true,
  });
  if (await reconnect.isVisible()) await reconnect.click();
}

export async function connectWorkspace(page: Page) {
  await openWorkspace(page, new URL(page.url()).origin);
  await showTokenFields(page);
  await page.getByLabel('Bot user OAuth token', { exact: true }).fill(BOT);
  await page.getByLabel('App-level token', { exact: true }).fill(APP_TOKEN);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByText('Slack connected', { exact: true }).waitFor();
}

export async function captureAssignmentState(
  page: Page,
  state: string,
  focus: Locator,
) {
  await mkdir('.forge/screens', { recursive: true });
  const originalViewport = page.viewportSize();
  const originalTheme = await page.locator('html').getAttribute('data-theme');
  const originalColorScheme = await page.evaluate(
    () => document.documentElement.style.colorScheme,
  );
  try {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
        document.documentElement.style.colorScheme = value;
      }, theme);
      for (const [width, height] of [
        [1440, 900],
        [375, 812],
      ]) {
        await page.setViewportSize({ width, height });
        await focus.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await page.screenshot({
          path: path.resolve(
            `.forge/screens/assignment-${state}-${theme}-${width}x${height}.png`,
          ),
        });
      }
    }
  } finally {
    await page.evaluate(
      ({ theme, colorScheme }) => {
        if (theme) document.documentElement.dataset.theme = theme;
        else delete document.documentElement.dataset.theme;
        document.documentElement.style.colorScheme = colorScheme;
      },
      { theme: originalTheme, colorScheme: originalColorScheme },
    );
    if (originalViewport) await page.setViewportSize(originalViewport);
  }
}
