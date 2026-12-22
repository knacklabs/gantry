import path from 'node:path';

import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { vi } from 'vitest';

import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { configurePendingInteractionDurability } from '@core/application/interactions/pending-interaction-durability.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  ensureConfiguredAgent,
  createDefaultRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import type { AppId } from '@core/domain/app/app.js';
import {
  reserveControlPort,
  startTestControlServer,
} from './control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  type PostgresIntegrationRuntime,
} from './postgres-integration-runtime.js';

const appId = 'default' as AppId;
export async function seedHistoryAccount(
  runtime: PostgresIntegrationRuntime,
  now: string,
) {
  const settings = createDefaultRuntimeSettings();
  ensureConfiguredAgent(settings, {
    agentId: 'reader',
    agentFolder: 'reader',
    agentName: 'History reader',
  });
  settings.providers.slack.enabled = true;
  settings.providerAccounts.history = {
    agentId: 'reader',
    provider: 'slack',
    label: 'History workspace',
    runtimeSecretRefs: { bot_token: 'gantry-secret:HISTORY_TOKEN' },
  };
  await new SettingsDesiredStateService({
    ops: runtime.ops,
    repositories: runtime.repositories,
    clock: { now: () => now },
  }).reconcile(settings);
}

export async function withSignedInConsole(
  run: (input: {
    page: Page;
    api: { baseUrl: string; token: string };
    runtime: PostgresIntegrationRuntime;
    origin: string;
    settings: ReturnType<typeof createDefaultRuntimeSettings>;
  }) => Promise<void>,
  configure?: (
    settings: ReturnType<typeof createDefaultRuntimeSettings>,
  ) => void,
  scopes: string[] = ['memory:read'],
) {
  const runtime = await createPostgresIntegrationRuntime({
    schemaPrefix: 'console_activity',
  });
  let api: Awaited<ReturnType<typeof startTestControlServer>> | undefined;
  let web: ViteDevServer | undefined;
  let browser: Browser | undefined;
  let runtimeApp:
    | ReturnType<
        typeof import('@core/app/bootstrap/runtime-app.js').getDefaultRuntimeApp
      >
    | undefined;
  try {
    // Binding the server storage also configures question durability for this database.
    _setRuntimeStorageForTest(runtime.storageRuntime);
    const port = await reserveControlPort();
    const origin = `http://127.0.0.1:${port}`;
    const settings = createDefaultRuntimeSettings();
    settings.authentication.canonicalOrigin = origin;
    configure?.(settings);
    saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
    const { getDefaultRuntimeApp } =
      await import('@core/app/bootstrap/runtime-app.js');
    const { createControlAgentSettingsPort } =
      await import('@core/app/bootstrap/fleet-boot.js');
    runtimeApp = getDefaultRuntimeApp();
    api = await startTestControlServer({
      runtimeApp,
      agentSettings: createControlAgentSettingsPort(),
      token: 'console-activity-test',
      appId,
      scopes,
    });
    vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
    web = await createServer({
      configFile: path.resolve('apps/web/vite.config.ts'),
      root: path.resolve('apps/web'),
      server: { host: '127.0.0.1', port, strictPort: true },
    });
    await web.listen();
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    context.setDefaultTimeout(10_000);
    const { createLocalAuthorizationUrl } =
      await import('@core/control/server/routes/browser-auth.js');
    await page.goto(
      await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
    );
    // An administrator without finished onboarding lands on /ui/onboarding, so wait only for sign-in to finish.
    await page.waitForURL(
      (url) =>
        url.origin === origin &&
        url.pathname.startsWith('/ui') &&
        !url.pathname.startsWith('/ui/auth/'),
    );
    await run({ page, api, runtime, origin, settings });
  } finally {
    configurePendingInteractionDurability(null);
    await browser?.close();
    await web?.close();
    await api?.close();
    await runtimeApp?.queue.shutdown(0);
    vi.unstubAllEnvs();
    await runtime.cleanup();
  }
}
