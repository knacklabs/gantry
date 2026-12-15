import { randomBytes } from 'node:crypto';
import path from 'node:path';

import { chromium, type Browser, type Page } from 'playwright-core';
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
    discovery: 'normal' | 'empty' | 'invalid';
    joined: boolean;
    privateJoined: boolean;
  };
  const calls: URL[] = [];
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    calls.length = 0;
    slack = {
      tokenError: undefined,
      joinError: undefined,
      secondPageError: false,
      discovery: 'normal',
      joined: false,
      privateJoined: false,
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
        if (url.pathname === '/api/apps.connections.open')
          return Response.json({
            ok: true,
            url: 'wss://example.invalid/socket',
          });
        if (url.pathname === '/api/conversations.list') {
          const second = url.searchParams.get('cursor') === 'workspace-page-2';
          if (second && slack.secondPageError)
            return Response.json({ ok: false, error: 'ratelimited' });
          return Response.json({
            ok: true,
            channels:
              slack.discovery === 'empty'
                ? []
                : slack.discovery === 'invalid'
                  ? [{ id: 'not-a-channel', name: 'invalid' }]
                  : second
                    ? [
                        {
                          id: 'CSECOND01',
                          name: 'customer-success',
                          is_member: true,
                        },
                        ...Array.from({ length: 12 }, (_, index) => ({
                          id: 'CPROJECT' + index,
                          name: 'project-' + index,
                          is_member: false,
                        })),
                      ]
                    : [
                        {
                          id: PUBLIC,
                          name: 'team-support',
                          is_member: slack.joined,
                        },
                        {
                          id: PRIVATE,
                          name: 'private-project',
                          is_private: true,
                          is_member: slack.privateJoined,
                        },
                      ],
            response_metadata: {
              next_cursor:
                slack.discovery === 'normal' && !second
                  ? 'workspace-page-2'
                  : '',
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
                (id === PUBLIC && slack.joined) ||
                (id === PRIVATE && slack.privateJoined),
              is_private: id === PRIVATE,
            },
          });
        }
        if (url.pathname === '/api/conversations.join') {
          if (slack.joinError)
            return Response.json({ ok: false, error: slack.joinError });
          slack.joined = true;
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

  return {
    get current() {
      return { page, origin, runtime, browser, slack, calls };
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
