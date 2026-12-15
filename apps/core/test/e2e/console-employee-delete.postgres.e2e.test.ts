import { randomBytes } from 'node:crypto';
import { mkdir, rename } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import '@core/channels/register-builtins.js';
import * as s from '@core/adapters/storage/postgres/schema/schema.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  ensureConfiguredAgent,
  type RuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { settingsToRevisionDocument } from '@core/config/settings/settings-revision-document.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import { AppMemoryService } from '@core/memory/app-memory-service.js';
import {
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

function configure(settings: RuntimeSettings) {
  ensureConfiguredAgent(settings, { agentId: 'sales', agentName: 'Sales' });
  ensureConfiguredAgent(settings, { agentId: 'support', agentName: 'Support' });
  for (const agentName of ['Billing', 'Operations', 'Logistics']) {
    const agentId = agentName.toLowerCase();
    ensureConfiguredAgent(settings, { agentId, agentName });
    settings.providerAccounts[agentId] = {
      agentId,
      provider: 'slack',
      label: agentName + ' Slack',
      runtimeSecretRefs: {
        bot_token: 'gantry-secret:' + agentName.toUpperCase() + '_TOKEN',
      },
    };
  }
  settings.providers.slack.enabled = true;
  settings.providerAccounts.sales = {
    agentId: 'sales',
    provider: 'slack',
    label: 'Sales Slack',
    runtimeSecretRefs: { bot_token: 'gantry-secret:SALES_TOKEN' },
  };
}

async function seed(
  runtime: PostgresIntegrationRuntime,
  settings: RuntimeSettings,
) {
  const appId = 'default' as AppId;
  const agentId = 'agent:sales' as AgentId;
  const now = new Date().toISOString();
  const db = runtime.service.db;
  await new SettingsDesiredStateService({
    ops: runtime.ops,
    repositories: runtime.repositories,
    clock: { now: () => now },
  }).reconcile(settings);
  await runtime.repositories.settingsRevisions.appendSettingsRevision({
    appId,
    expectedRevision: 0,
    settingsDocument: settingsToRevisionDocument(settings),
    minReaderVersion: 1,
    createdBy: 'test',
    now,
  });
  await db.insert(s.capabilitySecretsPostgres).values({
    id: 'sales-token',
    appId,
    name: 'SALES_TOKEN',
    valueEncrypted: 'encrypted',
  });
  await db.insert(s.conversationsPostgres).values({
    id: 'room',
    appId,
    providerAccountId: 'sales',
    kind: 'channel',
    title: 'Sales team',
  });
  await db.insert(s.messagesPostgres).values({
    id: 'message',
    appId,
    providerId: 'slack',
    providerAccountId: 'sales',
    conversationId: 'room',
    direction: 'inbound',
    trust: 'untrusted',
    createdAt: now,
  });
  for (const account of ['billing', 'operations', 'logistics']) {
    const conversationId = 'room/' + account;
    await db.insert(s.conversationsPostgres).values({
      id: conversationId,
      appId,
      providerAccountId: account,
      kind: 'channel',
      title: 'Invoices',
    });
    await db.insert(s.messagesPostgres).values(
      Array.from({ length: account === 'logistics' ? 101 : 1 }, (_, index) => ({
        id: account === 'billing' ? 'invoice' : account + index,
        appId,
        providerId: 'slack',
        providerAccountId: account,
        conversationId,
        direction: 'inbound' as const,
        senderDisplayName: account === 'billing' ? 'Ada' : 'Sender ' + index,
        trust: 'untrusted' as const,
        createdAt: new Date(Date.parse(now) - index * 1000).toISOString(),
      })),
    );
  }
  await db.insert(s.messagePartsPostgres).values({
    messageId: 'invoice',
    ordinal: 0,
    kind: 'text',
    payloadJson: { text: 'Please review the invoice.' },
  });
  await db.insert(s.messageAttachmentsPostgres).values({
    id: 'pdf',
    messageId: 'invoice',
    kind: 'file',
    contentType: 'application/pdf',
    fileName: 'Invoice.pdf',
    trust: 'untrusted',
  });
  const memory = new AppMemoryService(db);
  for (const [owner, value] of [
    [agentId, 'Send reports on Fridays'],
    ['agent:operations' as AgentId, 'Prepare orders'],
    ['agent:logistics' as AgentId, 'Check deliveries'],
    ['agent:billing' as AgentId, 'Send invoices on Mondays'],
  ] as const) {
    await memory.save({
      appId,
      agentId: owner,
      subjectType: 'common',
      isAdminWrite: true,
      kind: 'fact',
      key: 'reports',
      value,
      source: 'test',
    });
  }
  await runtime.storageRuntime.fileArtifacts.writeFileArtifact({
    appId,
    agentId,
    virtualScope: 'prompt-profile',
    virtualPath: 'sales/SOUL.md',
    content: 'Prepare sales reports.',
  });
  await db
    .insert(s.llmProfilesPostgres)
    .values({ id: 'model', appId, purpose: 'chat', modelAlias: 'test' });
  await db.insert(s.agentConfigVersionsPostgres).values({
    id: 'config',
    appId,
    agentId: 'agent:support',
    version: 1,
    promptProfileRef: 'default',
    llmProfileId: 'model',
  });
  const retired = 'agent:retired' as AgentId;
  await runtime.repositories.agents.saveAgent({
    id: retired,
    appId,
    name: 'Retired',
    status: 'offboarded',
    createdAt: now,
    updatedAt: now,
  });
  const file = await runtime.storageRuntime.fileArtifacts.writeFileArtifact({
    appId,
    agentId: retired,
    virtualScope: 'workspace',
    virtualPath: 'report.txt',
    content: 'Report',
  });
  // A directory in place of the file makes cleanup fail even when CI runs as root.
  const target = path.join(runtime.artifactRoot, 'files', file.storageRef);
  await rename(target, target + '.original');
  await mkdir(target);

  await db.insert(s.agentRunsPostgres).values({
    id: 'busy',
    appId,
    agentId: 'agent:support',
    configVersionId: 'config',
    llmProfileId: 'model',
    executionProviderId: 'anthropic:claude',
    cause: 'test',
    status: 'leased',
    createdAt: now,
  });
}

// reason: The browser journey requires an isolated Postgres schema.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console employee deletion',
  () => {
    it('items 1 to 5 delete an employee keeping its memory, then view and delete the kept memory in Archives', async () => {
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      await withSignedInConsole(async ({ page, runtime, origin, settings }) => {
        await seed(runtime, settings);
        const openSettings = async (folder: string) => {
          await page.goto(
            `${origin}/ui/agents/${encodeURIComponent('agent:' + folder)}?tab=settings`,
          );
        };
        const button = { name: 'Delete AI employee', exact: true };
        const opener = page.getByRole('tabpanel').getByRole('button', button);
        await openSettings('main_agent');
        await page
          .getByText('The default AI employee cannot be deleted.', {
            exact: true,
          })
          .waitFor();
        expect(await opener.isDisabled()).toBe(true);
        await openSettings('support');
        await opener.click();
        const busy = page.getByRole('alertdialog', { name: 'Delete Support?' });
        await busy.getByRole('button', button).click();
        await busy
          .getByRole('alert')
          .getByText(
            'Support is working. Disable it and try again when its work stops.',
            { exact: true },
          )
          .waitFor();
        await page.keyboard.press('Escape');
        await busy.waitFor({ state: 'hidden' });

        await openSettings('retired');
        await opener.click();
        await page
          .getByRole('alertdialog', { name: 'Delete Retired?' })
          .getByRole('button', button)
          .click();
        await page.getByText('Retired was deleted', { exact: true }).waitFor();
        await page.getByText('Gantry could not finish cleanup.').waitFor();
        await page.getByText(/File .*report\.txt/).waitFor();

        await page.waitForURL(origin + '/ui/agents');
        const table = page.getByRole('table');
        const sales = table.getByRole('row', { name: /Sales/ });
        await sales.getByRole('link', { name: /Sales/ }).click();
        await page.getByRole('tab', { name: 'Settings' }).click();
        const dialog = page.getByRole('alertdialog', { name: 'Delete Sales?' });
        const memory = dialog.getByRole('checkbox', { name: 'Memory' });
        const requests: unknown[] = [];
        page.on('request', (request) => {
          if (
            request.method() === 'DELETE' &&
            request.url().startsWith(origin + '/ui/api/agents/')
          )
            requests.push(request.postDataJSON());
        });
        for (const close of ['Cancel', 'Escape']) {
          await opener.press('Enter');
          await memory.uncheck();
          if (close === 'Cancel')
            await dialog.getByRole('button', { name: 'Cancel' }).click();
          else await page.keyboard.press('Escape');
          await expect
            .poll(() => opener.evaluate((el) => el === document.activeElement))
            .toBe(true);
        }
        expect(requests).toEqual([]);
        await opener.click();
        expect(
          await dialog
            .getByRole('checkbox', { name: 'Conversations and messages' })
            .isChecked(),
        ).toBe(true);
        expect(await memory.isChecked()).toBe(true);
        await dialog
          .getByText('Unticked data moves to Settings → Archives.')
          .waitFor();
        await dialog
          .getByText(/Gantry always deletes .*credentials and channel accounts/)
          .waitFor();
        for (const theme of ['light', 'dark'] as const) {
          await page.emulateMedia({
            colorScheme: theme,
            reducedMotion: 'reduce',
          });
          await page.waitForFunction(
            (value) => document.documentElement.dataset.theme === value,
            theme,
          );
          await dialog.screenshot({
            animations: 'disabled',
            path: `.forge/screens/employee-delete-${theme}.png`,
          });
        }
        await memory.uncheck();
        await dialog.getByRole('button', button).click();
        await page.waitForURL(origin + '/ui/agents');
        await page.getByText('Sales was deleted', { exact: true }).waitFor();
        await page
          .getByRole('listitem')
          .filter({ hasText: 'Sales was deleted' })
          .getByText(/Kept data is in Settings → Archives$/)
          .waitFor();
        expect(requests).toEqual([{ keep: ['memory'] }]);
        const checkRoster = async () => {
          await table.getByRole('row', { name: /Support/ }).waitFor();
          await sales.waitFor({ state: 'detached' });
        };
        await checkRoster();
        await page.reload();
        await checkRoster();

        for (const name of ['Logistics', 'Operations', 'Billing']) {
          await openSettings(name.toLowerCase());
          await opener.click();
          const removal = page.getByRole('alertdialog', {
            name: 'Delete ' + name + '?',
          });
          for (const kind of ['Conversations and messages', 'Memory'])
            await removal.getByRole('checkbox', { name: kind }).uncheck();
          await removal.getByRole('button', button).click();
          await page.waitForURL(origin + '/ui/agents');
        }
        await page.getByRole('link', { name: 'Archives', exact: true }).click();
        const archivesPath = origin + '/ui/settings/archives';
        await page.waitForURL(archivesPath);
        const first = table.getByRole('row').nth(1);
        await first.getByRole('link', { name: 'Billing' }).waitFor();
        expect(await first.innerText()).toMatch(/1 conversation.*1 message/s);
        await first.getByText('1 memory item').waitFor();
        await sales.getByText('1 memory item').waitFor();
        expect(await first.locator('time').innerText()).toMatch(/\d{4}/);
        expect(await sales.innerText()).not.toContain('conversation');
        await checkScreen(page, {
          name: 'console-archives',
          path: archivesPath,
        });
        await page.screenshot({
          path: '.forge/screens/console-archives-dark.png',
          animations: 'disabled',
        });
        await first.getByRole('link', { name: 'Billing' }).press('Enter');
        const panel = page.getByRole('dialog');
        await panel
          .getByRole('button', { name: /Invoices.*1 message/ })
          .click();
        await panel.getByText('Ada', { exact: true }).waitFor();
        expect(
          await panel
            .getByRole('listitem')
            .filter({ hasText: 'Ada' })
            .last()
            .locator('time')
            .innerText(),
        ).toMatch(/\d{4}/);
        await panel.getByText('Please review the invoice.').waitFor();
        await panel.getByText('Invoice.pdf').waitFor();
        const removeMessages = panel.getByRole('button', {
          name: 'Delete conversations and messages',
        });
        await removeMessages.click();
        const confirm = page.getByRole('alertdialog', {
          name: 'Permanently delete conversations and messages kept from Billing?',
        });
        await confirm.getByRole('button', { name: 'Cancel' }).click();
        await panel.getByText('Invoice.pdf').waitFor();
        await removeMessages.click();
        await confirm
          .getByRole('button', { name: 'Delete', exact: true })
          .click();
        await confirm.waitFor({ state: 'hidden' });
        await panel
          .getByText('Send invoices on Mondays', { exact: true })
          .waitFor();
        await page.reload();
        await panel
          .getByText('Send invoices on Mondays', { exact: true })
          .waitFor();
        expect(
          await panel
            .getByRole('heading', { name: 'Conversations and messages' })
            .count(),
        ).toBe(0);
        const link = (name: string) =>
          table.getByRole('link', { name, exact: true });
        const deleteKept = async (employee: string, kind: string) => {
          await panel
            .getByRole('button', { name: 'Delete ' + kind, exact: true })
            .press('Enter');
          const prompt = page.getByRole('alertdialog', {
            name: 'Permanently delete ' + kind + ' kept from ' + employee + '?',
          });
          await prompt
            .getByRole('button', {
              name: kind === 'everything' ? 'Delete everything' : 'Delete',
              exact: true,
            })
            .press('Enter');
          await prompt.waitFor({ state: 'hidden' });
        };
        const focused = async (target: ReturnType<typeof link>) => {
          await panel.waitFor({ state: 'hidden' });
          await expect
            .poll(() => target.evaluate((el) => el === document.activeElement))
            .toBe(true);
        };
        await deleteKept('Billing', 'memory');
        await focused(link('Operations'));
        await link('Operations').press('Enter');
        await panel.getByText('Prepare orders').waitFor();
        await panel
          .getByRole('button', { name: /Invoices.*1 message/ })
          .waitFor();
        await deleteKept('Operations', 'everything');
        await focused(link('Logistics'));
        await page.reload();
        await link('Logistics').waitFor();
        expect(await link('Operations').count()).toBe(0);
        await link('Sales').press('Enter');
        await panel.getByText('fact', { exact: true }).waitFor();
        await panel.getByText('reports', { exact: true }).waitFor();
        await panel
          .getByText('Send reports on Fridays', { exact: true })
          .waitFor();
        await deleteKept('Sales', 'memory');
        await focused(link('Logistics'));
        await link('Logistics').press('Enter');
        await panel.getByText('Check deliveries').waitFor();
        await panel
          .getByRole('button', { name: /Invoices.*101 messages/ })
          .waitFor();
        await deleteKept('Logistics', 'memory');
        await page.reload();
        await panel
          .getByRole('button', { name: /Invoices.*101 messages/ })
          .click();
        expect(
          await panel.getByRole('heading', { name: 'Memory' }).count(),
        ).toBe(0);
        const sender = (index: number) =>
          panel.getByText('Sender ' + index, { exact: true });
        await sender(0).waitFor();
        await sender(99).waitFor();
        expect(await sender(100).count()).toBe(0);
        await panel
          .getByRole('button', { name: 'Show earlier messages' })
          .click();
        await sender(100).waitFor();
        await deleteKept('Logistics', 'conversations and messages');
        await focused(
          page.getByRole('heading', { name: 'Archives', exact: true }),
        );
        await page.getByText('No archived data').waitFor();
        await page.reload();
        await page.getByText('No archived data').waitFor();
      }, configure);
    }, 60000);
  },
);
