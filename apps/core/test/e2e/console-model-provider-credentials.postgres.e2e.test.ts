import { randomBytes } from 'node:crypto';
import path from 'node:path';

import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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

const appId = 'default' as AppId;

// Reason: This suite requires the real Postgres database supplied by the nightly gate.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console model provider credentials (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let origin: string;

    beforeAll(async () => {
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_model_provider',
      });
      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const { createDefaultRuntimeSettings, saveRuntimeSettings } =
        await import('@core/config/settings/runtime-settings.js');
      const port = await reserveControlPort();
      origin = `http://127.0.0.1:${port}`;
      const settings = createDefaultRuntimeSettings();
      settings.authentication.canonicalOrigin = origin;
      saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
      api = await startTestControlServer({
        token: 'console-model-provider-test',
        appId,
        scopes: ['memory:read'],
      });
      vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
      web = await createServer({
        configFile: path.resolve('apps/web/vite.config.ts'),
        root: path.resolve('apps/web'),
        server: { host: '127.0.0.1', port, strictPort: true },
      });
      await web.listen();
      browser = await chromium.launch({ headless: true });
    }, 90_000);

    afterAll(async () => {
      try {
        await browser?.close();
      } finally {
        try {
          await web?.close();
        } finally {
          try {
            await api?.close();
          } finally {
            try {
              await runtime?.cleanup();
            } finally {
              vi.unstubAllEnvs();
            }
          }
        }
      }
    }, 60_000);

    // Fix: model-providers-has-no-end-to-end-browse.
    it('adds a model provider and edits it on the Model providers screen', async () => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        const { createLocalAuthorizationUrl } =
          await import('@core/control/server/routes/browser-auth.js');
        await page.goto(
          await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
        );
        await page.waitForURL(
          (url) => url.origin === origin && url.pathname === '/ui',
        );
        await page.getByRole('link', { name: /^Model providers\b/ }).click();
        await page.waitForURL((url) => url.pathname === '/ui/providers');
        await page
          .getByRole('heading', { name: 'Model providers', exact: true })
          .waitFor();

        const provider = page.getByRole('listitem').filter({
          has: page.getByText('OpenAI', { exact: true }),
        });
        const readCredential = () =>
          runtime.repositories.modelCredentials.getModelCredential({
            appId,
            providerId: 'openai',
          });
        await provider
          .getByRole('button', { name: 'Add credential', exact: true })
          .click();
        expect(await readCredential()).toBeNull();
        const add = page.getByRole('dialog', {
          name: 'Add OpenAI credential',
          exact: true,
        });
        const initialKey = 'sk-test-console-provider-initial';
        await add.getByLabel('OpenAI key', { exact: true }).fill(initialKey);
        await add
          .getByRole('button', { name: 'Save credential', exact: true })
          .click();
        await add.waitFor({ state: 'hidden' });
        await provider.getByText('Configured', { exact: true }).waitFor();
        expect(await readCredential()).toMatchObject({
          providerId: 'openai',
          status: 'active',
          payload: { apiKey: initialKey },
        });

        // Reload before both edits and final checks so client cache cannot supply the proof.
        await page.reload();
        await provider
          .getByRole('button', { name: 'Manage credential', exact: true })
          .click();
        const edit = page.getByRole('dialog', {
          name: 'Manage OpenAI credential',
          exact: true,
        });
        const storedKey = edit.getByLabel('OpenAI key (stored)', {
          exact: true,
        });
        expect(await storedKey.inputValue()).toBe('');
        const replacementKey = 'sk-test-console-provider-replacement';
        await storedKey.fill(replacementKey);
        await edit
          .getByRole('button', { name: 'Update credential', exact: true })
          .click();
        await edit.waitFor({ state: 'hidden' });
        await page.reload();
        await provider.getByText('Configured', { exact: true }).waitFor();
        expect(await readCredential()).toMatchObject({
          providerId: 'openai',
          status: 'active',
          payload: { apiKey: replacementKey },
        });
      } finally {
        await context.close();
      }
    }, 60_000);
  },
);
