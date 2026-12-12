import path from 'node:path';

import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import type {
  ProviderAccountId,
  ProviderId,
} from '@core/domain/provider/provider.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

async function seedRoster(runtime: PostgresIntegrationRuntime) {
  const appId = 'default' as AppId;
  const now = new Date().toISOString();
  const firstAgentId = 'agent:roster-1' as AgentId;
  const lastAgent = {
    id: 'agent:roster-last' as AgentId,
    name: 'Zulu roster employee',
  };
  // The API serves at most 100 employees per page.
  for (let number = 1; number <= 100; number += 1) {
    await runtime.repositories.agents.saveAgent({
      id: `agent:roster-${number}` as AgentId,
      appId,
      name: `Roster employee ${String(number).padStart(3, '0')}`,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
  }
  await runtime.repositories.agents.saveAgent({
    ...lastAgent,
    appId,
    status: 'disabled',
    createdAt: now,
    updatedAt: now,
  });
  const offboardedName = 'Yarrow roster employee';
  await runtime.repositories.agents.saveAgent({
    id: 'agent:roster-offboarded' as AgentId,
    appId,
    name: offboardedName,
    status: 'offboarded',
    createdAt: now,
    updatedAt: now,
  });
  const providerId = 'slack' as ProviderId;
  const providerAccountId =
    'channel-providerAccount:roster:slack' as ProviderAccountId;
  await runtime.repositories.providerAccounts.saveProviderAccount({
    id: providerAccountId,
    appId,
    agentId: firstAgentId,
    providerId,
    externalIdentityRef: { kind: 'provider_account', value: 'T-roster' },
    label: 'Roster workspace',
    status: 'active',
    config: {},
    runtimeSecretRefs: {},
    createdAt: now,
    updatedAt: now,
  });
  const personName = 'Roster workspace member';
  const people = new PostgresPersonIdentityRepository(runtime.service.db);
  await people.resolveIdentity({
    appId,
    provider: providerId,
    providerAccountId,
    externalUserId: 'U-roster',
    displayName: personName,
    evidenceType: 'provider_user',
    createIfMissing: true,
  });
  return { lastAgent, offboardedName, personName };
}

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console roster (Postgres)',
  () => {
    it('item 2 lists employees with their channels and shift status and opens an employee beyond the first page', async () => {
      let api: Awaited<ReturnType<typeof startTestControlServer>> | undefined;
      let web: ViteDevServer | undefined;
      let browser: Browser | undefined;
      const runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_roster',
      });
      try {
        const { lastAgent, offboardedName, personName } =
          await seedRoster(runtime);
        const { _setRuntimeStorageForTest } =
          await import('@core/adapters/storage/postgres/runtime-store.js');
        _setRuntimeStorageForTest(runtime.storageRuntime);
        const { createDefaultRuntimeSettings, saveRuntimeSettings } =
          await import('@core/config/settings/runtime-settings.js');
        const port = await reserveControlPort();
        const origin = `http://127.0.0.1:${port}`;
        const settings = createDefaultRuntimeSettings();
        settings.authentication.canonicalOrigin = origin;
        saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
        api = await startTestControlServer({
          token: 'console-roster-test',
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
          viewport: { width: 1440, height: 900 },
        });
        page.setDefaultTimeout(10_000);
        const { createLocalAuthorizationUrl } =
          await import('@core/control/server/routes/browser-auth.js');
        await page.goto(
          await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
        );
        await page.waitForURL(`${origin}/ui`);
        await page.goto(`${origin}/ui/overview`);
        const rosterPages: URLSearchParams[] = [];
        page.on('request', (request) => {
          const url = new URL(request.url());
          if (url.pathname === '/ui/api/agents')
            rosterPages.push(url.searchParams);
        });
        await page.getByRole('link', { name: /^Roster/ }).click();

        const lastEmployee = page.getByRole('link', {
          name: new RegExp(lastAgent.name),
        });
        await lastEmployee.waitFor();
        expect(
          rosterPages.map((params) => [
            params.get('page'),
            params.get('pageSize'),
          ]),
        ).toEqual([
          ['1', '100'],
          ['2', '100'],
        ]);
        await page
          .getByRole('heading', { name: 'Roster', exact: true })
          .waitFor();
        const table = page.getByRole('table');
        expect(await table.getByRole('columnheader').allTextContents()).toEqual(
          ['Employee', 'Works in', 'Status', 'Today'],
        );
        expect(
          await table
            .getByRole('link', { name: /Roster employee \d{3}/ })
            .count(),
        ).toBe(100);
        expect(await table.getByText(personName, { exact: true }).count()).toBe(
          0,
        );
        const working = table.getByRole('row', { name: /Roster employee 001/ });
        await working.getByRole('cell', { name: /Slack/ }).waitFor();
        await working.getByRole('cell', { name: 'On shift' }).waitFor();
        const paused = table.getByRole('row', {
          name: new RegExp(lastAgent.name),
        });
        await paused.getByRole('cell', { name: /Not assigned/ }).waitFor();
        await paused.getByRole('cell', { name: 'Paused' }).waitFor();
        await table
          .getByRole('row', { name: new RegExp(offboardedName) })
          .getByRole('cell', { name: 'Offboarded', exact: true })
          .waitFor();

        await lastEmployee.click();
        await page.waitForURL(
          `${origin}/ui/agents/${encodeURIComponent(lastAgent.id)}?tab=overview`,
        );
        await page
          .getByRole('heading', { name: lastAgent.name, exact: true })
          .waitFor();
        await checkScreen(page, {
          name: 'console-roster',
          path: `${origin}/ui/agents`,
        });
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
