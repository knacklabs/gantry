import path from 'node:path';

import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console workflow map instructions (Postgres)',
  () => {
    it('omits deletion instructions and returns to a clean Roster address', async () => {
      const runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_workflow_instructions',
      });
      let api: Awaited<ReturnType<typeof startTestControlServer>> | undefined;
      let web: ViteDevServer | undefined;
      let browser: Browser | undefined;
      try {
        const name = 'Workflow employee';
        const agentId = 'agent:workflow-instructions' as AgentId;
        const appId = 'default' as AppId;
        const now = new Date().toISOString();
        await runtime.repositories.agents.saveAgent({
          id: agentId,
          appId,
          name,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        const { _setRuntimeStorageForTest } =
          await import('@core/adapters/storage/postgres/runtime-store.js');
        _setRuntimeStorageForTest(runtime.storageRuntime);
        const {
          createDefaultRuntimeSettings,
          ensureConfiguredAgent,
          saveRuntimeSettings,
        } = await import('@core/config/settings/runtime-settings.js');
        const port = await reserveControlPort();
        const origin = `http://127.0.0.1:${port}`;
        const settings = createDefaultRuntimeSettings();
        settings.authentication.canonicalOrigin = origin;
        ensureConfiguredAgent(settings, {
          agentId: 'workflow-instructions',
          agentFolder: 'workflow-instructions',
          agentName: name,
        });
        saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
        api = await startTestControlServer({
          token: 'console-workflow-instructions-test',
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
        browser = await chromium.launch();
        const page = await browser.newPage({
          viewport: { width: 1440, height: 900 },
        });
        page.setDefaultTimeout(10_000);
        const { createLocalAuthorizationUrl } =
          await import('@core/control/server/routes/browser-auth.js');
        await page.goto(
          await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
        );
        await page.waitForURL(`${origin}/ui`);
        await page.goto(
          `${origin}/ui/agents/${encodeURIComponent(agentId)}?tab=overview`,
        );

        const mapName = `Workflow map for ${name}`;
        const employeeButtonName = `${name}. Open Overview.`;
        const map = page.getByRole('region', { name: mapName });
        await map.getByRole('button', { name: employeeButtonName }).waitFor();
        expect(await map.getByText(/press delete/i).count()).toBe(0);

        await map
          .getByRole('button', { name: 'Open diagram fullscreen' })
          .click();
        const fullscreen = page.getByRole('dialog', {
          name: 'How the work flows',
        });
        const fullscreenMap = fullscreen.getByRole('region', { name: mapName });
        await fullscreenMap
          .getByRole('button', { name: employeeButtonName })
          .waitFor();
        expect(await fullscreenMap.getByText(/press delete/i).count()).toBe(0);

        await page.keyboard.press('Escape');
        await fullscreen.waitFor({ state: 'hidden' });
        const expectRosterAddress = async () => {
          await page
            .getByRole('heading', { name: 'Roster', exact: true })
            .waitFor();
          expect(page.url()).toBe(`${origin}/ui/agents`);
        };

        await page
          .getByRole('main')
          .getByRole('link', { name: 'Roster', exact: true })
          .click();
        await expectRosterAddress();

        await page.goto(`${origin}/ui/roles?q=example`);
        await page
          .getByRole('main')
          .getByRole('link', { name: 'Roster', exact: true })
          .click();
        await expectRosterAddress();

        await page.goto(`${origin}/ui/agents/new`);
        await page
          .getByRole('dialog', { name: 'Onboard an AI employee' })
          .getByRole('button', { name: 'Close onboarding' })
          .click();
        await expectRosterAddress();
      } finally {
        await browser?.close();
        await web?.close();
        await api?.close();
        await runtime.cleanup();
        vi.unstubAllEnvs();
      }
    }, 90_000);
  },
);
