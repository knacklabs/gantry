import path from 'node:path';

import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
} from '@core/config/settings/runtime-settings.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import { RUNTIME_EVENT_TYPES } from '@core/domain/events/runtime-event-types.js';
import { systemPrincipal } from '@core/domain/identity/principal-ref.js';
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
import { expectSwitchKeepsScroll } from './support/page-scroll.js';

const appId = 'default' as AppId;
const agentId = 'agent:employee-tabs' as AgentId;
const agentName = 'Employee tabs reader';
const employeeWithoutJobs = 'employee-without-jobs';
const providerAccountId =
  'channel-providerAccount:employee-tabs:slack' as ProviderAccountId;
const providerId = 'slack' as ProviderId;
const designConversationId = 'conversation:employee-tabs:slack:design' as never;
const quietConversationId = 'conversation:employee-tabs:slack:quiet' as never;
const designInstallId = 'install:employee-tabs:design' as never;
const quietInstallId = 'install:employee-tabs:quiet' as never;
const jobId = 'job:employee-tabs-daily';

type EmployeeTabsFixture = {
  agentId: AgentId;
  agentName: string;
  jobName: string;
  jobSchedule: string;
};

/**
 * Base data is seeded through the repositories because provider credentials,
 * scheduled-job creation and audit-event creation are not browser actions in
 * this read-only journey. Every assertion after setup goes through the real
 * browser and HTTP routes backed by this Postgres runtime.
 */
async function seedEmployeeTabs(
  runtime: PostgresIntegrationRuntime,
): Promise<EmployeeTabsFixture> {
  const now = '2026-12-10T12:00:00.000Z';
  const settings = createDefaultRuntimeSettings();
  ensureConfiguredAgent(settings, {
    agentId: 'employee-tabs',
    agentFolder: 'employee-tabs',
    agentName,
  });
  ensureConfiguredAgent(settings, {
    agentId: employeeWithoutJobs,
    agentFolder: employeeWithoutJobs,
    agentName: 'Employee without jobs',
  });
  await new SettingsDesiredStateService({
    ops: runtime.ops,
    repositories: runtime.repositories,
    clock: { now: () => now },
  }).reconcile(settings);

  await runtime.repositories.providerAccounts.saveProviderAccount({
    id: providerAccountId,
    appId,
    agentId,
    providerId,
    label: 'Employee tabs workspace',
    status: 'active',
    config: {},
    runtimeSecretRefs: {},
    createdAt: now,
    updatedAt: now,
  });

  await runtime.repositories.conversations.saveConversation({
    id: designConversationId,
    appId,
    providerAccountId,
    externalRef: { kind: 'conversation', value: 'C-EMPLOYEE-TABS-DESIGN' },
    kind: 'channel',
    title: 'Design room',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
  await runtime.repositories.conversations.saveConversation({
    id: quietConversationId,
    appId,
    providerAccountId,
    externalRef: { kind: 'conversation', value: 'C-EMPLOYEE-TABS-QUIET' },
    kind: 'channel',
    title: 'Quiet room',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });

  await runtime.repositories.providerAccounts.saveConversationInstall({
    id: designInstallId,
    appId,
    agentId,
    providerAccountId,
    conversationId: designConversationId,
    displayName: 'Installed design room',
    status: 'active',
    senderPolicy: 'provider_native',
    controlPolicy: 'conversation_approvers',
    memoryScope: 'conversation',
    memorySubject: {
      kind: 'conversation',
      appId,
      conversationId: designConversationId,
    },
    permissionPolicyIds: [],
    createdAt: now,
    updatedAt: now,
  });
  await runtime.repositories.providerAccounts.saveConversationInstall({
    id: quietInstallId,
    appId,
    agentId,
    providerAccountId,
    conversationId: quietConversationId,
    displayName: 'Installed quiet room',
    status: 'active',
    senderPolicy: 'provider_native',
    controlPolicy: 'conversation_approvers',
    memoryScope: 'conversation',
    memorySubject: {
      kind: 'conversation',
      appId,
      conversationId: quietConversationId,
    },
    permissionPolicyIds: [],
    createdAt: now,
    updatedAt: now,
  });

  const people = new PostgresPersonIdentityRepository(runtime.service.db);
  await people.resolveIdentity({
    appId,
    provider: providerId,
    providerAccountId,
    externalUserId: 'U_EMPLOYEE_TABS_PRIYA',
    displayName: 'Priya Reviewer',
    evidenceType: 'provider_user',
    createIfMissing: true,
  });
  await people.resolveIdentity({
    appId,
    provider: providerId,
    providerAccountId,
    externalUserId: 'U_EMPLOYEE_TABS_JON',
    displayName: 'Jon Bell',
    evidenceType: 'provider_user',
    createIfMissing: true,
  });
  await runtime.repositories.conversations.replaceConversationApprovers({
    appId,
    conversationId: designConversationId,
    externalUserIds: ['U_EMPLOYEE_TABS_PRIYA', 'U_EMPLOYEE_TABS_JON'],
    updatedAt: now,
  });
  await runtime.repositories.conversations.replaceConversationApprovers({
    appId,
    conversationId: quietConversationId,
    externalUserIds: [],
    updatedAt: now,
  });

  // The job's session supplies app and workspace ownership to the real job
  // read, matching the closest workflow-map integration fixture.
  const session = await runtime.control.ensureAppSession({
    appId,
    conversationId: 'employee-tabs-job',
    chatJid: 'employee-tabs-job',
    workspaceFolder: 'employee-tabs',
  });
  const jobName = 'Employee tabs daily summary';
  const jobSchedule = 'cron · 0 9 * * *';
  await runtime.ops.upsertJob({
    id: jobId,
    name: jobName,
    prompt: 'Summarize the employee tabs fixture.',
    schedule_type: 'cron',
    schedule_value: '0 9 * * *',
    workspace_key: 'employee-tabs',
    session_id: session.sessionId,
    execution_context: {
      conversationJid: 'employee-tabs-job',
      threadId: null,
      workspaceKey: 'employee-tabs',
      sessionId: session.sessionId,
    },
    status: 'active',
    next_run: '2026-12-11T09:00:00.000Z',
  });

  // Give each record a distinct actor so every page boundary is visible.
  for (let index = 1; index <= 101; index += 1) {
    await runtime.repositories.runtimeEvents.appendRuntimeEvent({
      appId,
      agentId,
      eventType: RUNTIME_EVENT_TYPES.JOB_STARTED,
      actor: systemPrincipal(`reader-${index}`),
      payload: {},
      createdAt: new Date(
        Date.parse('2026-06-01T00:00:00.000Z') + index * 60_000,
      ).toISOString(),
    });
  }

  return { agentId, agentName, jobName, jobSchedule };
}

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console employee detail tabs (Postgres)',
  () => {
    it('Audit sizes cross a server boundary. item 4 walks the employee tabs and reads jobs, approvers, audit pages and settings. Employee dialogs fit both widths, use the shared sizes and show plain action labels', async () => {
      let api: Awaited<ReturnType<typeof startTestControlServer>> | undefined;
      let web: ViteDevServer | undefined;
      let browser: Browser | undefined;
      const runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_employee_tabs',
      });

      try {
        const fixture = await seedEmployeeTabs(runtime);
        const { _setRuntimeStorageForTest } =
          await import('@core/adapters/storage/postgres/runtime-store.js');
        _setRuntimeStorageForTest(runtime.storageRuntime);
        const { saveRuntimeSettings } =
          await import('@core/config/settings/runtime-settings.js');
        const port = await reserveControlPort();
        const origin = `http://127.0.0.1:${port}`;
        const settings = createDefaultRuntimeSettings();
        settings.authentication.canonicalOrigin = origin;
        ensureConfiguredAgent(settings, {
          agentId: 'employee-tabs',
          agentFolder: 'employee-tabs',
          agentName: fixture.agentName,
        });
        saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
        api = await startTestControlServer({
          token: 'console-employee-tabs-test',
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
        await page.waitForURL((url) => !url.pathname.includes('/auth/'));

        const employeePath = (
          tab: string,
          auditPage?: number,
          employeeId = fixture.agentId,
        ) => {
          const search = new URLSearchParams({ tab });
          if (auditPage !== undefined)
            search.set('auditPage', String(auditPage));
          return `${origin}/ui/agents/${encodeURIComponent(employeeId)}?${search.toString()}`;
        };
        const waitForTab = async (tab: string, auditPage?: number) => {
          await page.waitForURL((url) => {
            const expectedPath = new URL(employeePath(tab, auditPage)).pathname;
            return (
              url.pathname === expectedPath &&
              url.searchParams.get('tab') === tab &&
              (auditPage === undefined ||
                url.searchParams.get('auditPage') === String(auditPage))
            );
          });
        };

        await page.goto(employeePath('overview'));
        await waitForTab('overview');
        const tabNames = [
          ['overview', 'Overview'],
          ['conversations', 'Conversations'],
          ['jobs', 'Jobs'],
          ['access', 'Access'],
          ['audit', 'Audit'],
          ['approvals', 'Approvals'],
          ['usage', 'Usage'],
          ['settings', 'Settings'],
        ] as const;
        const tabs = page.getByRole('tab');
        await expect
          .poll(() => tabs.allInnerTexts())
          .toEqual(tabNames.map(([, label]) => label));
        await tabs.first().focus();
        for (const [tab, label] of tabNames) {
          if (tab !== 'overview') await page.keyboard.press('ArrowRight');
          await waitForTab(tab);
          const selected = page.getByRole('tab', {
            name: label,
            selected: true,
          });
          await selected.waitFor();
          expect(
            await selected.evaluate(
              (element) => element === document.activeElement,
            ),
          ).toBe(true);
          await page.getByRole('tabpanel').waitFor();
        }

        // Switching tabs keeps the reader where they scrolled to, even when a
        // click swaps in a short tab.
        await expectSwitchKeepsScroll(page, {
          viewports: [
            { width: 1024, height: 768 },
            { width: 768, height: 1024 },
          ],
          open: async () => {
            await page.goto(employeePath('settings'));
            await waitForTab('settings');
            await page.getByRole('tabpanel').waitFor();
          },
          switchTab: async () => {
            await page.getByRole('tab', { name: 'Jobs', exact: true }).click();
            await waitForTab('jobs');
            await page.getByText(fixture.jobName).first().waitFor();
          },
        });
        await page.setViewportSize({ width: 1440, height: 900 });

        for (const viewport of [
          { width: 360, height: 640 },
          { width: 1280, height: 800 },
        ]) {
          await page.setViewportSize(viewport);
          for (const [openerLabel, title, action, help] of [
            [
              'Edit sources',
              'Connect existing sources',
              'Save sources',
              'Sources become available on the next run.',
            ],
            [
              'Edit capabilities',
              'Allow capabilities',
              'Save capabilities',
              'Saved capabilities are durable AI employee authority.',
            ],
            [
              'Disable AI employee',
              `Disable ${fixture.agentName}?`,
              'Disable AI employee',
              '',
            ],
          ]) {
            const access = Boolean(help);
            await page.goto(employeePath(access ? 'access' : 'settings'));
            const opener = page.getByRole('button', {
              name: openerLabel,
              exact: true,
            });
            await opener.click();
            const panel = page.getByRole(access ? 'dialog' : 'alertdialog', {
              name: title,
              exact: true,
            });
            const footer = panel.locator('[data-slot$="dialog-footer"]');
            const cancel = footer.getByRole('button', {
              name: 'Cancel',
              exact: true,
            });
            await cancel.waitFor();
            await footer
              .getByRole('button', { name: action, exact: true })
              .waitFor();
            if (access) {
              await footer.getByText(help, { exact: true }).waitFor();
              await panel.getByRole('textbox').waitFor();
              await panel
                .getByRole('button', { name: 'Close access editor' })
                .waitFor();
            }
            if (action === 'Save sources') {
              await panel.getByRole('tab', { name: /Skills/ }).waitFor();
              await panel.getByRole('tab', { name: /MCP servers/ }).click();
              await panel.getByLabel('Search MCP servers').waitFor();
            }
            const layout = await panel.evaluate(async (element) => {
              await document.fonts.ready;
              await Promise.all(
                element.getAnimations().map((animation) => animation.finished),
              );
              const box = element.getBoundingClientRect();
              const heading = element
                .querySelector('h2')!
                .getBoundingClientRect();
              const close = element
                .querySelector('[data-slot="dialog-close"]')
                ?.getBoundingClientRect();
              const footer = element.querySelector(
                '[data-slot$="dialog-footer"]',
              )!;
              const footerBox = footer.getBoundingClientRect();
              const actions = Array.from(footer.querySelectorAll('button'));
              const controls = element.querySelectorAll(
                'button, [data-slot$="dialog-footer"] p',
              );
              return {
                width: box.width,
                radius: getComputedStyle(element).borderRadius,
                fits:
                  box.left >= 0 &&
                  box.top >= 0 &&
                  box.right <= innerWidth &&
                  box.bottom <= innerHeight,
                titleClear: heading.right <= (close?.left ?? box.right),
                overflow: [element, ...element.children]
                  .filter(
                    (region) => region.scrollWidth > region.clientWidth + 1,
                  )
                  .map((region) => region.tagName),
                outside: Array.from(controls)
                  .filter((control) => {
                    const rect = control.getBoundingClientRect();
                    return (
                      rect.left < box.left ||
                      rect.right > box.right ||
                      (footer.contains(control) &&
                        (rect.top < Math.max(box.top, footerBox.top) ||
                          rect.bottom > Math.min(box.bottom, footerBox.bottom)))
                    );
                  })
                  .map((control) => control.textContent),
                actions: actions.map((button) => button.innerText.trim()),
                aligned:
                  Math.abs(
                    heading.left -
                      box.left -
                      (box.right -
                        actions.at(-1)!.getBoundingClientRect().right),
                  ) < 1,
              };
            });
            expect(layout).toEqual({
              width: Math.min(access ? 940 : 860, viewport.width - 32),
              radius: '11px',
              fits: true,
              titleClear: true,
              overflow: [],
              outside: [],
              actions: ['Cancel', action],
              aligned: true,
            });
            await cancel.click();
            await expect
              .poll(() =>
                opener.evaluate(
                  (element) => element === document.activeElement,
                ),
              )
              .toBe(true);
          }
        }
        await page.setViewportSize({ width: 1440, height: 900 });

        // Start Jobs from the requested deep URL, not from a guessed click.
        await page.goto(employeePath('jobs'));
        await waitForTab('jobs');
        const jobsPanel = page.getByRole('tabpanel');
        await jobsPanel
          .getByRole('heading', { name: 'Scheduled work', exact: true })
          .waitFor();
        await jobsPanel.getByText(fixture.jobName, { exact: true }).waitFor();
        await jobsPanel
          .getByText(fixture.jobSchedule, { exact: true })
          .waitFor();
        await jobsPanel.getByText(/Read-only jobs scoped/i).waitFor();
        expect(await jobsPanel.getByRole('link').count()).toBe(0);
        expect(await jobsPanel.getByRole('button').count()).toBe(0);

        await page.goto(
          employeePath(
            'jobs',
            undefined,
            `agent:${employeeWithoutJobs}` as AgentId,
          ),
        );
        await jobsPanel
          .getByText('No jobs for this AI employee yet.', { exact: true })
          .waitFor();

        await page.goto(employeePath('approvals'));
        await waitForTab('approvals');
        const approvalsPanel = page.getByRole('tabpanel');
        await approvalsPanel
          .getByRole('heading', {
            name: 'Conversation approvers',
            exact: true,
          })
          .waitFor();
        const designApprovers = approvalsPanel
          .getByRole('listitem')
          .filter({ hasText: 'Design room' });
        await designApprovers.waitFor();
        expect(await designApprovers.innerText()).toContain('Priya Reviewer');
        expect(await designApprovers.innerText()).toContain('Jon Bell');
        const quietApprovers = approvalsPanel
          .getByRole('listitem')
          .filter({ hasText: 'Quiet room' });
        await quietApprovers.waitFor();
        expect(await quietApprovers.innerText()).toContain(
          'No approver assigned',
        );

        await page.goto(employeePath('audit', 1));
        await waitForTab('audit', 1);
        const auditPanel = page.getByRole('tabpanel');
        await auditPanel
          .getByRole('heading', { name: 'Audit record', exact: true })
          .waitFor();
        const auditActors = () =>
          auditPanel
            .getByRole('cell', { name: /^System · reader-/ })
            .allTextContents();
        const expectedActors = (newest: number, oldest: number) =>
          Array.from(
            { length: newest - oldest + 1 },
            (_, index) => `System · reader-${newest - index}`,
          );
        // The default now shows ten events. A 50-row selection still exposes the full block.
        await expect.poll(auditActors).toEqual(expectedActors(101, 92));
        const pager = auditPanel.getByRole('navigation', {
          name: 'Audit pagination',
        });
        const previousAuditPage = pager.getByRole('button', {
          name: 'Previous page',
        });
        const nextAuditPage = pager.getByRole('button', { name: 'Next page' });
        const size = pager.getByRole('combobox', { name: 'Rows per page' });
        const chooseSize = async (rows: number) => {
          await size.click();
          await page
            .getByRole('option', { name: String(rows), exact: true })
            .click();
          await expect
            .poll(auditActors)
            .toEqual(expectedActors(101, 102 - rows));
        };
        expect(await previousAuditPage.isDisabled()).toBe(true);
        for (const newest of [91, 81, 71, 61, 51]) {
          await nextAuditPage.click();
          await expect
            .poll(auditActors)
            .toEqual(expectedActors(newest, newest - 9));
        }
        await chooseSize(25);
        await pager
          .getByRole('button', { name: 'Page 2', exact: true })
          .click();
        await expect.poll(auditActors).toEqual(expectedActors(76, 52));
        await nextAuditPage.click();
        await waitForTab('audit', 3);
        await expect.poll(auditActors).toEqual(expectedActors(51, 27));
        const gate = Promise.withResolvers<void>();
        await page.route(
          '**/audit?page=2',
          async (route) => {
            await gate.promise;
            await route.continue();
          },
          { times: 1 },
        );
        try {
          await page.reload();
          const busy = auditPanel.getByRole('status', {
            name: 'Loading the audit record',
          });
          await busy.locator('[data-slot="skeleton"]').first().waitFor();
          expect(await previousAuditPage.isEnabled()).toBe(true);
        } finally {
          gate.resolve();
        }
        await expect.poll(auditActors).toEqual(expectedActors(51, 27));
        await chooseSize(50);
        expect(await previousAuditPage.isDisabled()).toBe(true);

        await nextAuditPage.click();
        await waitForTab('audit', 2);
        await expect.poll(auditActors).toEqual(expectedActors(51, 2));

        await nextAuditPage.click();
        await waitForTab('audit', 3);
        await expect.poll(auditActors).toEqual(expectedActors(1, 1));
        expect(await nextAuditPage.isDisabled()).toBe(true);

        await page.reload();
        await waitForTab('audit', 3);
        await expect.poll(auditActors).toEqual(expectedActors(1, 1));
        await previousAuditPage.click();
        await waitForTab('audit', 2);
        await expect.poll(auditActors).toEqual(expectedActors(51, 2));

        await page.goto(employeePath('settings'));
        await waitForTab('settings');
        const settingsPanel = page.getByRole('tabpanel');
        await settingsPanel
          .getByRole('heading', {
            name: /^(Employee settings|General settings)$/,
            exact: true,
          })
          .waitFor();
        await settingsPanel
          .getByRole('button', { name: 'Save changes', exact: true })
          .waitFor();
        await settingsPanel
          .getByRole('button', {
            name: /^(Disable|Enable) AI employee$/,
            exact: true,
          })
          .waitFor();
        await settingsPanel
          .getByRole('button', {
            name: 'Version history',
            exact: true,
          })
          .waitFor();

        await checkScreen(page, {
          name: 'console-employee-tabs-overview',
          path: employeePath('overview'),
        });
        await checkScreen(page, {
          name: 'console-employee-tabs-conversations',
          path: employeePath('conversations'),
        });
        await checkScreen(page, {
          name: 'console-employee-tabs-jobs',
          path: employeePath('jobs'),
        });
        await checkScreen(page, {
          name: 'console-employee-tabs-access',
          path: employeePath('access'),
        });
        await checkScreen(page, {
          name: 'console-employee-tabs-audit',
          path: employeePath('audit', 1),
        });
        await checkScreen(page, {
          name: 'console-employee-tabs-approvals',
          path: employeePath('approvals'),
        });
        await checkScreen(page, {
          name: 'console-employee-tabs-usage',
          path: employeePath('usage'),
        });
        await checkScreen(page, {
          name: 'console-employee-tabs-settings',
          path: employeePath('settings'),
        });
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
