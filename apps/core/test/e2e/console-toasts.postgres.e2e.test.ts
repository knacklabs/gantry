import { randomBytes } from 'node:crypto';

import type { Page } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_LLM_PROFILE_ID } from '@core/adapters/storage/postgres/seeds.js';
import { OwnerAttentionService } from '@core/application/attention/owner-attention-service.js';
import { beginDurableQuestionInteraction } from '@core/application/interactions/durable-interaction-handler.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  ensureConfiguredAgent,
  type RuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import type {
  AgentConfigVersionId,
  AgentId,
  LlmProfileId,
} from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';

import {
  toastRegion,
  toasts,
  waitForToast,
} from '../harness/console-toasts.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

const appId = 'default' as AppId;
const employeeId = 'agent:toast-employee';
const employeeName = 'Support coordinator';
const requestId = 'console-toasts-question';
const questionText = 'Which checks should run?';
const checks = ['Smoke test', 'Alert coverage'];

function configure(settings: RuntimeSettings) {
  ensureConfiguredAgent(settings, {
    agentId: 'toast-employee',
    agentFolder: 'toast-employee',
    agentName: employeeName,
  });
}

async function seedQuestion() {
  await beginDurableQuestionInteraction({
    request: {
      requestId,
      appId,
      sourceAgentFolder: 'toast-employee',
      questions: [
        {
          question: questionText,
          header: 'Release plan',
          options: checks.map((label) => ({ label, description: '' })),
          multiSelect: true,
        },
      ],
    },
    sourceAgentFolder: 'toast-employee',
  });
}

/** Closes every toast, so the next step starts with none showing. */
async function clearToasts(page: Page) {
  for (const close of await toastRegion(page)
    .getByRole('button', { name: 'Close toast' })
    .all()) {
    // A toast can end on its own, or sit behind an open dialog. Then wait it out.
    await close.click({ timeout: 1000 }).catch(() => undefined);
  }
  await expect
    .poll(() => page.locator('[data-sonner-toast]').count(), {
      timeout: 15_000,
    })
    .toBe(0);
}

async function openQuestion(page: Page, choice = 0) {
  await page.goto(`${page.url().split('/ui')[0]}/ui/interactions`);
  await page
    .getByRole('list', { name: 'Waiting on you' })
    .getByRole('listitem')
    .filter({ hasText: questionText })
    .getByRole('button', { name: 'Open details' })
    .click();
  const drawer = page.getByRole('dialog', { name: questionText });
  await drawer.getByRole('checkbox', { name: checks[choice]! }).check();
  return drawer;
}

async function addOpenAiCredential(page: Page, key: string) {
  await page.goto(`${page.url().split('/ui')[0]}/ui/providers`);
  const row = page.getByRole('listitem').filter({
    has: page.getByText('OpenAI', { exact: true }),
  });
  await row.getByRole('button', { name: 'Add credential' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add OpenAI credential' });
  await dialog.getByLabel('OpenAI key').fill(key);
  await dialog.getByRole('button', { name: 'Save credential' }).click();
  return { row, dialog };
}

/** Saves the employee with a config version, so a rename can be stored. */
async function seedEmployee(
  runtime: Parameters<Parameters<typeof withSignedInConsole>[0]>[0]['runtime'],
  settings: RuntimeSettings,
) {
  await new SettingsDesiredStateService({
    ops: runtime.ops,
    repositories: runtime.repositories,
    clock: { now: () => new Date().toISOString() },
  }).reconcile(settings);
  const id = 'agent:toast-employee:config' as AgentConfigVersionId;
  await runtime.repositories.agentConfigs.saveConfigVersion({
    id,
    appId,
    agentId: employeeId as AgentId,
    version: 1,
    promptProfileRef: 'default',
    llmProfileId: DEFAULT_LLM_PROFILE_ID as LlmProfileId,
    modelAliasSnapshot: null,
    roleSnapshot: { displayName: 'Support', prompt: 'Help.' },
    toolIds: [],
    skillIds: [],
    permissionPolicyIds: [],
    createdAt: new Date().toISOString(),
  });
  const agent = await runtime.repositories.agents.getAgent(
    employeeId as AgentId,
  );
  await runtime.repositories.agents.saveAgent({
    ...agent!,
    currentConfigVersionId: id,
  });
}

// reason: The console needs a real session in an isolated Postgres schema.
describe.skipIf(!hasPostgresIntegrationDatabase)('Console toasts', () => {
  it('shows one short toast with a fitting icon after Console actions and no result banner on the page', async () => {
    vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
    // Saving an employee validates the settings, which need a database url.
    vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
    await withSignedInConsole(async ({ page, origin, runtime, settings }) => {
      await seedEmployee(runtime, settings);
      await seedQuestion();
      await new OwnerAttentionService(() => runtime.repositories).record({
        appId,
        agentId: employeeId,
        event: { kind: 'internal_error', toolName: 'request_access' },
      });
      const main = page.getByRole('main');
      const oneToast = async (text: string, kind: 'success' | 'error') => {
        await waitForToast(page, text, kind);
        expect(await toasts(page).count()).toBe(1);
        expect(await main.getByText(text).count()).toBe(0);
      };

      // Answer a question: the toast shows, the drawer closes and the question is gone.
      const drawer = await openQuestion(page);
      await drawer.getByRole('button', { name: 'Send answer' }).click();
      await oneToast('Answer saved', 'success');
      await drawer.waitFor({ state: 'hidden' });
      await page.reload();
      await page.getByRole('list', { name: 'Waiting on you' }).waitFor();
      expect(await page.getByText(questionText).count()).toBe(0);
      await clearToasts(page);

      // Dismiss a stuck item.
      await page
        .getByRole('listitem')
        .filter({ hasText: /hit an internal error/ })
        .getByRole('button', { name: 'Dismiss' })
        .click();
      await oneToast('Item dismissed', 'success');
      await page.reload();
      await page.getByText('Nothing is waiting on you').waitFor();
      await clearToasts(page);

      // Save a model provider credential.
      const { dialog } = await addOpenAiCredential(page, 'sk-test-toast-key');
      await oneToast('OpenAI saved', 'success');
      await dialog.waitFor({ state: 'hidden' });
      await clearToasts(page);

      // Save the employee's settings with a new name.
      await page.goto(
        `${origin}/ui/agents/${encodeURIComponent(employeeId)}?tab=settings`,
      );
      const name = page.getByRole('textbox', { name: 'AI employee name' });
      await name.fill('Renamed coordinator');
      await page.getByRole('button', { name: 'Save changes' }).click();
      await oneToast('Settings saved', 'success');
      await page.reload();
      await expect
        .poll(() =>
          page.getByRole('textbox', { name: 'AI employee name' }).inputValue(),
        )
        .toBe('Renamed coordinator');
      await clearToasts(page);

      // Delete a custom role that a second page already deleted: the real server refuses.
      const csrf = (await page.context().cookies()).find(
        (cookie) => cookie.name === 'gantry_csrf',
      )?.value;
      const headers = { origin, 'x-csrf-token': csrf ?? '' };
      const created = await page.request.post(`${origin}/ui/api/roles`, {
        headers,
        data: { name: 'Stale role', prompt: 'Instructions for the stale role' },
      });
      expect(created.status(), await created.text()).toBe(201);
      const { role } = (await created.json()) as { role: { id: string } };
      await page.goto(`${origin}/ui/roles`);
      await page
        .getByRole('button', { name: 'Actions for Stale role' })
        .click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      const confirm = page.getByRole('alertdialog', {
        name: 'Delete Stale role?',
      });
      const deleted = await page.request.delete(
        `${origin}/ui/api/roles/${encodeURIComponent(role.id)}`,
        { headers },
      );
      expect(deleted.ok(), await deleted.text()).toBe(true);
      await confirm.getByRole('button', { name: 'Delete role' }).click();
      await oneToast("Couldn't delete Stale role", 'error');
    }, configure);
  }, 180_000);

  it('keeps field errors, errors in open dialogs and page load errors where they are', async () => {
    vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
    // Saving an employee validates the settings, which need a database url.
    vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
    await withSignedInConsole(async ({ page, origin, runtime, settings }) => {
      await seedEmployee(runtime, settings);
      await seedQuestion();

      // A page that cannot load keeps its message, with Retry, and shows no toast.
      await page.route(`${origin}/ui/api/questions`, (route) => route.abort(), {
        times: 1,
      });
      await page.goto(`${origin}/ui/interactions`);
      await page.getByText('Could not load questions').waitFor();
      expect(await toasts(page).count()).toBe(0);
      await page.getByRole('button', { name: 'Retry' }).first().click();
      await page
        .getByRole('list', { name: 'Waiting on you' })
        .getByText(questionText)
        .waitFor();
      expect(await toasts(page).count()).toBe(0);

      // A field error stays in the open dialog.
      const { dialog, row } = await addOpenAiCredential(page, 'sk-test-first');
      await dialog.waitFor({ state: 'hidden' });
      await row.getByRole('button', { name: 'Manage credential' }).click();
      const manage = page.getByRole('dialog', {
        name: 'Manage OpenAI credential',
      });
      await clearToasts(page);
      await manage.getByRole('button', { name: 'Update credential' }).click();
      await manage
        .getByText('Enter a value to update this credential.')
        .waitFor();
      expect(await toasts(page).count()).toBe(0);

      // A refused answer stays in the open drawer, because the question is still there.
      const stalePage = await page.context().newPage();
      await stalePage.goto(`${origin}/ui/interactions`);
      // The older page picks another answer, which the saved one must not be replaced by.
      const staleDrawer = await openQuestion(stalePage, 1);
      await stalePage.route(
        `${origin}/ui/api/questions/*/answer`,
        (route) =>
          route.fulfill({
            status: 503,
            json: { error: { code: 'UNAVAILABLE', message: 'Unavailable.' } },
          }),
        { times: 1 },
      );
      await staleDrawer.getByRole('button', { name: 'Send answer' }).click();
      await staleDrawer
        .getByRole('alert')
        .filter({ hasText: 'Your answer could not be saved.' })
        .waitFor();
      expect(await toasts(stalePage).count()).toBe(0);

      // An answer a second page already sent is refused. The refreshed list closes the drawer,
      // so the same failure is then a toast.
      const drawer = await openQuestion(page);
      await drawer.getByRole('button', { name: 'Send answer' }).click();
      await waitForToast(page, 'Answer saved', 'success');
      await staleDrawer
        .getByRole('checkbox', { name: checks[1]! })
        .setChecked(true);
      await staleDrawer.getByRole('button', { name: 'Send answer' }).click();
      await waitForToast(stalePage, "Couldn't save your answer", 'error');
      await staleDrawer.waitFor({ state: 'hidden' });
    }, configure);
  }, 180_000);

  it('asks to sign in again, keeping the edit, when a hosted profile save needs a recent sign-in', async () => {
    await withSignedInConsole(async ({ page, origin, runtime, settings }) => {
      await seedEmployee(runtime, settings);
      await page.route(
        `${origin}/ui/api/agents/*/profile-files/soul`,
        (route) =>
          route.request().method() === 'PUT'
            ? route.fulfill({
                status: 401,
                json: {
                  error: {
                    code: 'REAUTHENTICATION_REQUIRED',
                    message: 'Sign in again to continue.',
                  },
                },
              })
            : route.continue(),
      );
      await page.goto(
        `${origin}/ui/agents/${encodeURIComponent(employeeId)}?tab=settings`,
      );
      const persona = page.getByRole('region', { name: 'Persona · SOUL.md' });
      await persona.getByRole('button', { name: 'Edit persona' }).click();
      const field = persona.getByRole('textbox', {
        name: 'Persona instructions',
      });
      await field.fill('Use a friendly voice.');
      await persona.getByRole('button', { name: 'Save persona' }).click();
      const toast = await waitForToast(
        page,
        'Sign in again to save this profile',
        'error',
      );
      expect(await toasts(page).count()).toBe(1);
      expect(await page.getByRole('main').getByRole('alert').count()).toBe(0);
      expect(await field.inputValue()).toBe('Use a friendly voice.');
      const popup = page.waitForEvent('popup');
      await toast.getByRole('button', { name: 'Sign in again' }).click();
      expect((await popup).url()).toContain('/ui/auth/reauthenticate');
    }, configure);
  }, 120_000);
});
