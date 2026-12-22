import { randomBytes } from 'node:crypto';
import path from 'node:path';

import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { toasts, waitForToast } from '../harness/console-toasts.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import { makeSkillZip } from '../harness/test-skill-zip.js';

const installPath = '/ui/api/skills/install';
const attachmentPath = /\/ui\/api\/skills\/[^/]+\/agents$/;

function installButton(page: Page) {
  return page.getByRole('button', { name: 'Install skill', exact: true });
}

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console skill installation (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let runtimeApp: ReturnType<
      (typeof import('@core/app/bootstrap/runtime-app.js'))['createRuntimeApp']
    >;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let session: Awaited<ReturnType<BrowserContext['storageState']>>;
    let origin: string;
    let employee: { id: string; name: string };

    beforeAll(async () => {
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_skills_install',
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
      const { createRuntimeApp } =
        await import('@core/app/bootstrap/runtime-app.js');
      runtimeApp = createRuntimeApp();
      api = await startTestControlServer({
        runtimeApp,
        token: 'console-skills-install-test',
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
      const setup = await browser.newPage();
      try {
        const { createLocalAuthorizationUrl } =
          await import('@core/control/server/routes/browser-auth.js');
        await setup.goto(
          await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
        );
        await setup.waitForURL((url) => /\/ui\/?$/.test(url.pathname));
        const csrf = (await setup.context().cookies()).find(
          (cookie) => cookie.name === 'gantry_csrf',
        )!.value;
        const created = await setup.request.post(`${origin}/ui/api/agents`, {
          headers: { origin, 'x-csrf-token': csrf },
          data: { name: 'Report reviewer' },
        });
        expect(created.status(), await created.text()).toBe(201);
        employee = (await created.json()).agent;
        session = await setup.context().storageState();
      } finally {
        await setup.close();
      }
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtimeApp?.queue.shutdown(0);
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it.each([
      { scenario: 'without failure', skillName: 'Weekly summary' },
      { scenario: 'after a refusal', skillName: 'Monthly summary' },
      { scenario: 'after a lost response', skillName: 'Annual summary' },
    ])(
      'item 5 installs and attaches $scenario',
      async ({ scenario, skillName }) => {
        const page = await browser.newPage({ storageState: session });
        page.setDefaultTimeout(10_000);
        try {
          const refused = scenario === 'after a refusal';
          const lost = scenario === 'after a lost response';
          let installs = 0;
          let saves = 0;
          let lostResponseStatus: number | undefined;
          page.on('request', (request) => {
            if (
              request.method() === 'POST' &&
              new URL(request.url()).pathname === installPath
            )
              installs++;
          });
          await page.route(attachmentPath, async (route) => {
            if (route.request().method() !== 'PUT' || ++saves !== 1) {
              await route.continue();
            } else if (refused) {
              await route.fulfill({
                status: 503,
                json: {
                  error: {
                    code: 'UNAVAILABLE',
                    message: 'The server is unavailable.',
                  },
                },
              });
            } else if (lost) {
              lostResponseStatus = (await route.fetch()).status();
              await route.abort('failed');
            } else {
              await route.continue();
            }
          });

          const skillsPage = `${origin}/ui/skills`;
          if (!refused && !lost) {
            // The install dialog opens from the Skills page and shares its URL.
            const installScreen = new Proxy(page, {
              get(target, key) {
                if (key === 'goto')
                  return async (url: string) => {
                    const response = await page.goto(url);
                    await installButton(page).click();
                    return response;
                  };
                const value = Reflect.get(target, key);
                return typeof value === 'function' ? value.bind(target) : value;
              },
            });
            await checkScreen(installScreen, {
              name: 'console-skill-install',
              path: skillsPage,
            });
          } else {
            await page.goto(skillsPage);
            await installButton(page).click();
          }

          const upload = page.getByRole('dialog', { name: 'Install skill' });
          const input = upload.getByLabel('Choose a skill ZIP', {
            exact: true,
          });
          const submit = upload.getByRole('button', { name: 'Install skill' });
          if (!refused && !lost) {
            expect(
              await upload
                .getByText(/same skill name updates it in place/)
                .isVisible(),
            ).toBe(true);
            await input.setInputFiles({
              name: 'notes.txt',
              mimeType: 'text/plain',
              buffer: Buffer.from('Notes'),
            });
            await upload
              .getByRole('alert')
              .filter({ hasText: 'Choose one ZIP skill package.' })
              .waitFor();
            expect(await submit.isEnabled()).toBe(false);
            await input.setInputFiles({
              name: 'too-large.zip',
              mimeType: 'application/zip',
              buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
            });
            await upload
              .getByRole('alert')
              .filter({ hasText: 'ZIP must be 5 MB or smaller.' })
              .waitFor();
            expect(await submit.isEnabled()).toBe(false);
          }
          await input.setInputFiles({
            name: 'summary.zip',
            mimeType: 'application/zip',
            buffer: makeSkillZip({
              'SKILL.md': `---\nname: ${skillName}\ndescription: Summarize reports\n---\n# ${skillName}\n`,
            }),
          });
          const installResponse = page.waitForResponse(
            (response) => new URL(response.url()).pathname === installPath,
          );
          await submit.click();
          const installed = await installResponse;
          expect(installed.status(), await installed.text()).toBe(201);
          const { skill } = await installed.json();

          const attach = page.getByRole('dialog', {
            name: 'Attach AI employees',
          });
          const employeeOption = attach.getByRole('checkbox', {
            name: `Attach ${skillName} to ${employee.name}`,
          });
          await employeeOption.click();
          const reconciled =
            refused || lost
              ? page.waitForResponse(
                  (response) =>
                    response.request().method() === 'GET' &&
                    attachmentPath.test(new URL(response.url()).pathname),
                )
              : undefined;
          await attach
            .getByRole('button', { name: 'Done', exact: true })
            .click();

          if (reconciled) {
            const response = await reconciled;
            expect(response.status(), await response.text()).toBe(200);
            const { agents } = await response.json();
            expect(agents).toContainEqual(
              expect.objectContaining({ id: employee.id, attached: lost }),
            );
          }
          if (refused) {
            await attach
              .getByText('Still to attach', { exact: true })
              .waitFor();
            expect(await employeeOption.isChecked()).toBe(false);
            await attach
              .getByRole('button', { name: 'Retry', exact: true })
              .click();
          }
          if (lost) {
            expect(lostResponseStatus).toBe(200);
            // The recheck confirms the lost save, so the step closes with one toast.
            await waitForToast(page, 'Skill attachments saved', 'success');
            expect(await toasts(page).count()).toBe(1);
          }
          await attach.waitFor({ state: 'hidden' });
          const inventory = await page.request.get(`${origin}/ui/api/skills`);
          expect(inventory.status()).toBe(200);
          const { skills } = await inventory.json();
          expect(
            skills.filter((row: { name: string }) => row.name === skillName),
          ).toEqual([
            expect.objectContaining({
              id: skill.id,
              attachedAgents: [expect.objectContaining({ id: employee.id })],
            }),
          ]);
          expect(installs).toBe(1);
          expect(saves).toBe(refused ? 2 : 1);
          // The card shows the name in title case, and a role name matches without case.
          await page.getByRole('heading', { name: skillName }).waitFor();
          if (!refused && !lost) {
            await installButton(page).click();
            await input.setInputFiles({
              name: `${skillName}.zip`,
              mimeType: 'application/zip',
              buffer: Buffer.alloc(0),
            });
            await upload
              .getByText(`This filename matches “${skillName}”.`, {
                exact: false,
              })
              .waitFor();
            await upload
              .getByRole('button', { name: 'Cancel', exact: true })
              .click();
          }
        } finally {
          await page.close();
        }
      },
      60_000,
    );
  },
);
