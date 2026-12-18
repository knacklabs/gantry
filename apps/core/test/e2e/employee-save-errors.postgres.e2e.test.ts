import path from 'node:path';

import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { createLocalAuthorizationUrl } from '@core/control/server/routes/browser-auth.js';

import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

// Fix: a-failed-settings-validation-can-leave-a
// Test audit: the dialog must display the HTTP error reason. A generic replacement
// hides it. New; closest console-employee-profiles covers profile editing, not
// onboarding errors. This browser boundary covers response rendering, with no seam.
// reason: Postgres cases run in the database CI lane.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Employee save error dialog',
  () => {
    it('shows the server reason and preserves the entered employee name', async () => {
      const runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'employee_error',
      });
      let api: Awaited<ReturnType<typeof startTestControlServer>> | undefined;
      let web: ViteDevServer | undefined;
      let browser: Browser | undefined;
      try {
        const port = await reserveControlPort();
        const origin = `http://127.0.0.1:${port}`;
        const settings = createDefaultRuntimeSettings();
        settings.authentication.canonicalOrigin = origin;
        ensureConfiguredAgent(settings, {
          agentId: 'taken',
          agentFolder: 'taken',
          agentName: 'Taken',
        });
        await new SettingsDesiredStateService({
          ops: runtime.ops,
          repositories: runtime.repositories,
        }).reconcile(settings);
        saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
        _setRuntimeStorageForTest(runtime.storageRuntime);
        api = await startTestControlServer({
          token: 'employee-error',
          appId: 'default',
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
        const page = await browser.newPage({
          viewport: { width: 375, height: 812 },
        });
        page.setDefaultTimeout(10_000);
        await page.goto(
          await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
        );
        await page.waitForURL(`${origin}/ui`);
        await page.goto(`${origin}/ui/agents`);
        await page
          .getByRole('button', { name: 'Onboard an AI employee', exact: true })
          .click();
        const dialog = page.getByRole('dialog');
        const name = dialog.getByRole('textbox', { name: 'AI employee name' });
        await name.fill('Taken');
        await dialog
          .getByRole('button', { name: /^Developer Built-in/ })
          .click();
        const saved = page.waitForResponse(
          (response) =>
            response.url().endsWith('/ui/api/agents') &&
            response.request().method() === 'POST',
        );
        await dialog.getByRole('button', { name: 'Continue & save' }).click();
        expect((await saved).ok()).toBe(false);
        await dialog
          .getByText('An agent with this name already exists.', { exact: true })
          .waitFor();
        expect(await name.inputValue()).toBe('Taken');
      } finally {
        await browser?.close();
        await web?.close();
        await api?.close();
        await runtime.cleanup();
        vi.unstubAllEnvs();
      }
    });
  },
);
