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

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console employee profile settings (Postgres)',
  () => {
    it('item 4 saves each profile independently and keeps its edit version through a background refetch', async () => {
      const runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_employee_profiles',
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
          agentId: 'profile-settings',
          agentFolder: 'profile-settings',
          agentName: 'Support coordinator',
        });
        await new SettingsDesiredStateService({
          ops: runtime.ops,
          repositories: runtime.repositories,
          clock: { now: () => new Date().toISOString() },
        }).reconcile(settings);
        saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
        _setRuntimeStorageForTest(runtime.storageRuntime);

        api = await startTestControlServer({
          token: 'console-employee-profiles-test',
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
        const page = await browser.newPage();
        page.setDefaultTimeout(10_000);
        await page.goto(
          await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
        );
        await page.waitForURL(`${origin}/ui`);

        const employee = encodeURIComponent('agent:profile-settings');
        const settingsUrl = `${origin}/ui/agents/${employee}?tab=settings`;
        const profiles = `${origin}/ui/api/agents/${employee}/profile-files`;
        const personaUrl = `${profiles}/soul`;
        const instructionsUrl = `${profiles}/agents`;
        const csrf = (await page.context().cookies()).find(
          ({ name }) => name === 'gantry_csrf',
        );
        if (!csrf)
          throw new Error('Local Console sign-in did not set a CSRF cookie.');
        const csrfToken = decodeURIComponent(csrf.value);
        async function writeProfile(
          url: string,
          content: string,
          expectedVersion: number,
        ) {
          const response = await page.request.put(url, {
            headers: {
              origin,
              'x-csrf-token': csrfToken,
            },
            data: { content, expectedVersion },
          });
          expect(response.status(), await response.text()).toBe(200);
          return (await response.json()) as { version: number };
        }
        async function readProfile(url: string) {
          const response = await page.request.get(url);
          expect(response.status(), await response.text()).toBe(200);
          return (await response.json()) as {
            version: number;
            content: string;
          };
        }

        const initialPersona = 'Use a calm voice.';
        const initialInstructions = 'Check the support queue first.';
        await writeProfile(personaUrl, initialPersona, 0);
        await writeProfile(instructionsUrl, initialInstructions, 0);
        await page.goto(settingsUrl);

        const persona = page.getByRole('region', { name: 'Persona · SOUL.md' });
        const instructions = page.getByRole('region', {
          name: 'Working instructions · AGENTS.md',
        });
        const editPersona = persona.getByRole('button', {
          name: 'Edit persona',
        });
        const editInstructions = instructions.getByRole('button', {
          name: 'Edit AGENTS.md',
        });
        const personaField = persona.getByRole('textbox', {
          name: 'Persona instructions',
        });
        const savePersona = persona.getByRole('button', {
          name: 'Save persona',
        });
        const updatedPersona = 'Use a friendly voice.';
        const updatedInstructions = 'Check open tickets before the queue.';

        await persona.getByText(initialPersona, { exact: true }).waitFor();
        await instructions
          .getByText(initialInstructions, { exact: true })
          .waitFor();
        const beforeInstructions = await readProfile(instructionsUrl);
        await editPersona.click();
        expect(await personaField.inputValue()).toBe(initialPersona);
        await personaField.fill(updatedPersona);
        await savePersona.click();
        await editPersona.waitFor();
        await persona.getByText(updatedPersona, { exact: true }).waitFor();
        const savedPersona = await readProfile(personaUrl);
        expect(savedPersona.content).toBe(updatedPersona);
        expect(await readProfile(instructionsUrl)).toEqual(beforeInstructions);

        await editInstructions.click();
        const instructionsField = instructions.getByRole('textbox', {
          name: 'Working instructions',
        });
        expect(await instructionsField.inputValue()).toBe(initialInstructions);
        await instructionsField.fill(updatedInstructions);
        await instructions
          .getByRole('button', { name: 'Save AGENTS.md' })
          .click();
        await editInstructions.waitFor();
        await instructions
          .getByText(updatedInstructions, { exact: true })
          .waitFor();
        expect((await readProfile(instructionsUrl)).content).toBe(
          updatedInstructions,
        );
        expect(await readProfile(personaUrl)).toEqual(savedPersona);

        await editPersona.click();
        const draft = 'Use a more formal voice.';
        await personaField.fill(draft);
        const latest = 'Use a concise voice.';
        const newer = await writeProfile(
          personaUrl,
          latest,
          savedPersona.version,
        );

        // Reconnecting refreshes the profiles while the draft is open.
        await page.context().setOffline(true);
        await page.waitForFunction(() => !navigator.onLine);
        const refreshed = page.waitForResponse(
          (response) =>
            response.url() === personaUrl &&
            response.request().method() === 'GET' &&
            response.ok(),
        );
        await page.context().setOffline(false);
        expect(await (await refreshed).json()).toMatchObject({
          content: latest,
          version: newer.version,
        });
        expect(await personaField.inputValue()).toBe(draft);

        const conflict = page.waitForResponse(
          (response) =>
            response.url() === personaUrl &&
            response.request().method() === 'PUT',
        );
        await savePersona.click();
        expect((await conflict).status()).toBe(409);
        await persona
          .getByRole('alert')
          .filter({ hasText: 'This profile changed elsewhere' })
          .waitFor();
        expect(await personaField.inputValue()).toBe(draft);
        expect(await readProfile(personaUrl)).toMatchObject({
          content: latest,
          version: newer.version,
        });

        await persona.getByRole('button', { name: 'Reload latest' }).click();
        await expect.poll(() => personaField.inputValue()).toBe(latest);
        await personaField.fill(draft);
        await savePersona.click();
        await editPersona.waitFor();
        await persona.getByText(draft, { exact: true }).waitFor();
        expect((await readProfile(personaUrl)).content).toBe(draft);
      } finally {
        await browser?.close();
        await web?.close();
        await api?.close();
        await runtime.cleanup();
        vi.unstubAllEnvs();
      }
    }, 120_000);
  },
);
