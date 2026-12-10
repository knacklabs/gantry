import path from 'node:path';

import { chromium, type Browser, type Locator } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
} from '@core/config/settings/runtime-settings.js';
import { SkillService } from '@core/application/skills/skill-service.js';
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

// Test audit:
// 1. Protects the browser-visible employee workflow map, its empty states,
//    navigation, keyboard access, immovable nodes, zoom, and fullscreen dismissal.
// 2. A missing relationship, wrong destination, draggable or inaccessible node,
//    incorrect zoom bound, or stuck fullscreen dialog would break this journey.
// 3. New browser test. Closest: console-employee-tabs.postgres.e2e.test.ts
//    proves detail tabs and the browser/Postgres setup; console-agent-reads
//    proves the backing map data. Neither proves the map renders and works.
// 4. No production seam is needed: the test seeds Postgres and uses the real UI.

const appId = 'default' as AppId;
const agentId = 'agent:employee-map-reader' as AgentId;
const emptyAgentId = 'agent:employee-map-empty' as AgentId;
const agentName = 'Employee map reader';
const emptyAgentName = 'Employee without relationships';
const providerAccountId =
  'channel-providerAccount:employee-map:slack' as ProviderAccountId;
const providerId = 'slack' as ProviderId;
const conversationId = 'conversation:employee-map:slack:design' as never;
const conversationInstallId = 'install:employee-map:design' as never;
const jobId = 'job:employee-map-daily';
const jobName = 'Employee map daily summary';
const skillName = 'Employee map notes';
const mcpServerName = 'Employee map tools';
const approverName = 'Priya Reviewer';

type EmployeeMapFixture = {
  agentId: AgentId;
  agentName: string;
  emptyAgentId: AgentId;
  emptyAgentName: string;
  jobName: string;
};

/**
 * These relationships are durable Postgres data. The browser journey below
 * reads and activates them through the real Console routes.
 */
async function seedEmployeeMap(
  runtime: PostgresIntegrationRuntime,
): Promise<EmployeeMapFixture> {
  const now = '2026-12-10T12:00:00.000Z';
  const settings = createDefaultRuntimeSettings();
  ensureConfiguredAgent(settings, {
    agentId: 'employee-map-reader',
    agentFolder: 'employee-map-reader',
    agentName,
  });
  ensureConfiguredAgent(settings, {
    agentId: 'employee-map-empty',
    agentFolder: 'employee-map-empty',
    agentName: emptyAgentName,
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
    label: 'Employee map Slack',
    status: 'active',
    config: {},
    runtimeSecretRefs: {},
    createdAt: now,
    updatedAt: now,
  });
  await runtime.repositories.conversations.saveConversation({
    id: conversationId,
    appId,
    providerAccountId,
    externalRef: { kind: 'conversation', value: 'C-EMPLOYEE-MAP-DESIGN' },
    kind: 'channel',
    title: 'Design room',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
  await runtime.repositories.providerAccounts.saveConversationInstall({
    id: conversationInstallId,
    appId,
    agentId,
    providerAccountId,
    conversationId,
    displayName: 'Installed design room',
    status: 'active',
    senderPolicy: 'provider_native',
    controlPolicy: 'conversation_approvers',
    memoryScope: 'conversation',
    memorySubject: { kind: 'conversation', appId, conversationId },
    permissionPolicyIds: [],
    createdAt: now,
    updatedAt: now,
  });

  const people = new PostgresPersonIdentityRepository(runtime.service.db);
  await people.resolveIdentity({
    appId,
    provider: providerId,
    providerAccountId,
    externalUserId: 'U_EMPLOYEE_MAP_PRIYA',
    displayName: approverName,
    evidenceType: 'provider_user',
    createIfMissing: true,
  });
  await runtime.repositories.conversations.replaceConversationApprovers({
    appId,
    conversationId,
    externalUserIds: ['U_EMPLOYEE_MAP_PRIYA'],
    updatedAt: now,
  });

  const skill = await new SkillService(
    runtime.repositories.skills,
    runtime.storageRuntime.skillArtifacts,
  ).installSkill({
    appId,
    name: skillName,
    now,
    assets: [
      {
        path: 'SKILL.md',
        content: Buffer.from(
          '---\nname: employee-map-notes\ndescription: Test map skill\n---\n# Notes\n',
        ),
      },
    ],
  });
  await runtime.repositories.skills.saveAgentSkillBinding({
    id: 'agent-skill-binding:employee-map-reader:notes' as never,
    appId,
    agentId,
    skillId: skill.id,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });

  const mcpServerId = 'mcp:employee-map-tools' as never;
  await runtime.repositories.mcpServers.saveServer({
    id: mcpServerId,
    appId,
    name: 'employee-map-tools',
    displayName: mcpServerName,
    status: 'active',
    createdSource: 'admin',
    riskClass: 'low',
    transport: 'http',
    config: { transport: 'http', url: 'https://example.com/mcp' },
    allowedToolPatterns: [],
    autoApproveToolPatterns: [],
    credentialRefs: [],
    networkHosts: [],
    createdAt: now,
    updatedAt: now,
  });
  await runtime.repositories.mcpServers.saveAgentBinding({
    id: 'agent-mcp-binding:employee-map-reader:tools' as never,
    appId,
    agentId,
    serverId: mcpServerId,
    status: 'active',
    required: false,
    permissionPolicyIds: [],
    allowedToolPatterns: [],
    createdAt: now,
    updatedAt: now,
  });

  // The job session supplies ownership to the employee-scoped job read.
  const session = await runtime.control.ensureAppSession({
    appId,
    conversationId: 'employee-map-job',
    chatJid: 'employee-map-job',
    workspaceFolder: 'employee-map-reader',
  });
  await runtime.ops.upsertJob({
    id: jobId,
    name: jobName,
    prompt: 'Summarize the employee map fixture.',
    schedule_type: 'cron',
    schedule_value: '0 9 * * *',
    workspace_key: 'employee-map-reader',
    session_id: session.sessionId,
    execution_context: {
      conversationJid: 'employee-map-job',
      threadId: null,
      workspaceKey: 'employee-map-reader',
      sessionId: session.sessionId,
    },
    status: 'active',
    next_run: '2026-12-11T09:00:00.000Z',
  });

  const agent = await runtime.repositories.agents.getAgent(agentId);
  const config = agent?.currentConfigVersionId
    ? await runtime.repositories.agentConfigs.getConfigVersion(
        agent.currentConfigVersionId,
      )
    : null;
  if (!agent || !config)
    throw new Error('The employee map fixture has no agent configuration.');
  const modelConfig = {
    ...config,
    id: 'agent-config:employee-map-reader:2' as typeof config.id,
    version: 2,
    modelAliasSnapshot: 'sonnet',
  };
  await runtime.repositories.agentConfigs.saveConfigVersion(modelConfig);
  await runtime.repositories.agents.saveAgent({
    ...agent,
    currentConfigVersionId: modelConfig.id,
  });

  return { agentId, agentName, emptyAgentId, emptyAgentName, jobName };
}

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console employee workflow map (Postgres)',
  () => {
    it('item 3 renders every relationship, opens tabs accessibly, and supports fullscreen', async () => {
      let api: Awaited<ReturnType<typeof startTestControlServer>> | undefined;
      let web: ViteDevServer | undefined;
      let browser: Browser | undefined;
      const runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_employee_map',
      });

      try {
        const fixture = await seedEmployeeMap(runtime);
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
          agentId: 'employee-map-reader',
          agentFolder: 'employee-map-reader',
          agentName: fixture.agentName,
        });
        saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
        api = await startTestControlServer({
          token: 'console-employee-map-test',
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

        const employeePath = (tab: string, id = fixture.agentId) =>
          `${origin}/ui/agents/${encodeURIComponent(id)}?tab=${tab}`;
        const waitForTab = async (tab: string, id = fixture.agentId) => {
          const expectedPath = new URL(employeePath(tab, id)).pathname;
          await page.waitForURL(
            (url) =>
              url.pathname === expectedPath &&
              url.searchParams.get('tab') === tab,
          );
        };
        const tabLabels: Record<string, string> = {
          overview: 'Overview',
          conversations: 'Conversations',
          jobs: 'Jobs',
          access: 'Access',
          approvals: 'Approvals',
        };
        const expectFocusedTab = async (tab: keyof typeof tabLabels) => {
          const selected = page.getByRole('tab', {
            name: tabLabels[tab],
            selected: true,
          });
          await selected.waitFor();
          const element = await selected.elementHandle();
          if (!element)
            throw new Error(`The ${tabLabels[tab]} tab disappeared.`);
          await page.waitForFunction(
            (target) => document.activeElement === target,
            element,
          );
        };
        const expectFocusedElement = async (locator: Locator) => {
          await locator.waitFor();
          const element = await locator.elementHandle();
          if (!element) throw new Error('The focused map control disappeared.');
          await page.waitForFunction(
            (target) => document.activeElement === target,
            element,
          );
        };

        await page.goto(employeePath('overview'));
        await waitForTab('overview');
        const map = page.getByRole('region', {
          name: `Workflow map for ${fixture.agentName}`,
        });
        await map.waitFor();
        await map
          .getByRole('heading', { name: 'How the work flows', exact: true })
          .waitFor();

        const channelNode = map.getByRole('button', {
          name: 'Channel: Design room. Open Conversations.',
          exact: true,
        });
        const scheduleNode = map.getByRole('button', {
          name: `Schedule: ${fixture.jobName}. Open Jobs.`,
          exact: true,
        });
        const employeeNode = map.getByRole('button', {
          name: `${fixture.agentName}. Open Overview.`,
          exact: true,
        });
        const modelNode = map.getByRole('button', {
          name: 'Model: Sonnet 4.6. Open Access.',
          exact: true,
        });
        const skillNode = map.getByRole('button', {
          name: `Skill: ${skillName}. Open Access.`,
          exact: true,
        });
        const mcpNode = map.getByRole('button', {
          name: `MCP server: ${mcpServerName}. Open Access.`,
          exact: true,
        });
        const approverNode = map.getByRole('button', {
          name: `Approval: ${approverName}. Open Approvals.`,
          exact: true,
        });
        for (const node of [
          channelNode,
          scheduleNode,
          employeeNode,
          modelNode,
          skillNode,
          mcpNode,
          approverNode,
        ]) {
          await node.waitFor();
          expect(await node.count()).toBe(1);
        }

        const openNodeTab = async (
          node: Locator,
          tab: keyof typeof tabLabels,
        ) => {
          await node.click();
          await waitForTab(tab);
          await expectFocusedTab(tab);
        };
        await openNodeTab(channelNode, 'conversations');
        await openNodeTab(scheduleNode, 'jobs');
        await openNodeTab(employeeNode, 'overview');
        await openNodeTab(skillNode, 'access');
        await openNodeTab(approverNode, 'approvals');

        // Native button tab order makes the model node keyboard usable.
        await employeeNode.focus();
        await page.keyboard.press('Tab');
        await expectFocusedElement(modelNode);
        await page.keyboard.press('Enter');
        await waitForTab('access');
        await expectFocusedTab('access');

        // A pointer drag over a node must leave its place in the diagram intact.
        const beforeDrag = await channelNode.boundingBox();
        if (!beforeDrag) throw new Error('The channel node is not visible.');
        await page.mouse.move(
          beforeDrag.x + beforeDrag.width / 2,
          beforeDrag.y + beforeDrag.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(
          beforeDrag.x + beforeDrag.width / 2 + 90,
          beforeDrag.y + beforeDrag.height / 2 + 55,
          { steps: 5 },
        );
        await page.mouse.up();
        const afterDrag = await channelNode.boundingBox();
        if (!afterDrag)
          throw new Error('The channel node disappeared after drag.');
        expect(Math.abs(afterDrag.x - beforeDrag.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(afterDrag.y - beforeDrag.y)).toBeLessThanOrEqual(1);

        await map
          .getByRole('button', { name: 'Open diagram fullscreen', exact: true })
          .click();
        const dialog = page.getByRole('dialog');
        await dialog.waitFor();
        const fullscreenMap = dialog.getByRole('region', {
          name: `Workflow map for ${fixture.agentName}`,
        });
        await fullscreenMap
          .getByRole('heading', { name: 'How the work flows', exact: true })
          .waitFor();

        // Measure rendered card size at the bounds using the visible controls.
        const fullscreenJobNode = fullscreenMap.getByRole('button', {
          name: `Schedule: ${fixture.jobName}. Open Jobs.`,
          exact: true,
        });
        const jobCard = await fullscreenJobNode.elementHandle();
        for (const [name, expectedZoom] of [
          ['Zoom In', 1.25],
          ['Zoom Out', 0.45],
        ] as const) {
          const control = dialog.getByRole('button', { name, exact: true });
          for (
            let step = 0;
            step < 12 && !(await control.isDisabled());
            step += 1
          ) {
            await control.click();
          }
          const controlButton = await control.elementHandle();
          await page.waitForFunction(
            ({ button, card, expectedZoom }) => {
              const width = (card as HTMLElement).offsetWidth;
              const scale = card.getBoundingClientRect().width / width;
              return (
                (button as HTMLButtonElement).disabled &&
                Math.abs(scale - expectedZoom) < 0.01
              );
            },
            { button: controlButton, card: jobCard, expectedZoom },
          );
        }

        await dialog
          .getByRole('button', { name: 'Exit diagram fullscreen', exact: true })
          .waitFor();
        await fullscreenJobNode.click();
        await waitForTab('jobs');
        await expectFocusedTab('jobs');
        await map
          .getByRole('button', { name: 'Open diagram fullscreen', exact: true })
          .click();
        const reopenedDialog = page.getByRole('dialog');
        await reopenedDialog.waitFor();
        await page.keyboard.press('Escape');
        await reopenedDialog.waitFor({ state: 'detached' });
        const fullscreenTrigger = map.getByRole('button', {
          name: 'Open diagram fullscreen',
          exact: true,
        });
        await expectFocusedElement(fullscreenTrigger);

        await page.goto(employeePath('overview', fixture.emptyAgentId));
        await waitForTab('overview', fixture.emptyAgentId);
        const emptyMap = page.getByRole('region', {
          name: `Workflow map for ${fixture.emptyAgentName}`,
        });
        await emptyMap.waitFor();
        for (const placeholder of [
          'No channel connected',
          'No schedule yet',
          'Deployment default',
          'No sources attached',
          'No approver assigned',
        ]) {
          await emptyMap.getByText(placeholder, { exact: true }).waitFor();
        }

        await checkScreen(page, {
          name: 'console-employee-map-overview',
          path: employeePath('overview'),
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
