import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  chromium,
  type Browser,
  type Locator,
  type Page,
  type Response as BrowserResponse,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { invalidateOnboardingChoices } from '@core/application/onboarding/invalidation.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  createDefaultRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { CURRENT_SETTINGS_READER_VERSION } from '@core/config/settings/settings-import-service.js';
import {
  settingsFromRevisionDocument,
  settingsToRevisionDocument,
} from '@core/config/settings/settings-revision-document.js';
import type { AppId } from '@core/domain/app/app.js';
import type { Conversation } from '@core/domain/conversation/conversation.js';
import type { ProviderAccountId } from '@core/domain/provider/provider.js';
import type { IsoTimestamp } from '@core/shared/time/primitives.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import { createAssignmentRuntimeProof } from './support/onboarding-assignment-runtime.js';
import {
  assertOnboardingVisualBaseline,
  createOnboardingVisualPage,
  freezeOnboardingVisual,
  type OnboardingVisualPage,
  ONBOARDING_VISUAL_MOTIONS,
  ONBOARDING_VISUAL_THEMES,
  ONBOARDING_VISUAL_VIEWPORTS,
} from './support/onboarding-visual.js';
import { captureAssignmentState } from './support/workspace-browser.js';

async function expectReadableText(locator: Locator) {
  const contrast = await locator.evaluate((element) => {
    const luminance = (color: string) => {
      const channels = color
        .match(/[\d.]+/g)
        ?.slice(0, 3)
        .map(Number);
      if (!channels || channels.length !== 3)
        throw new Error('Expected RGB text.');
      const linear = channels.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      });
      return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
    };
    let background: Element | null = element;
    while (background) {
      const color = getComputedStyle(background).backgroundColor;
      if (color !== 'transparent' && !color.endsWith(', 0)')) {
        const values = [
          luminance(getComputedStyle(element).color),
          luminance(color),
        ];
        return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
      }
      background = background.parentElement;
    }
    throw new Error('Expected a painted page background.');
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
}

const APP = 'default' as AppId;
const ACCOUNT = 'assignment-slack' as ProviderAccountId;
const channels = [
  { id: 'COLD00001', name: 'team-support', kind: 'channel' as const },
  { id: 'CNEXT0001', name: 'customer-success', kind: 'channel' as const },
  { id: 'DDIRECT01', name: 'Alex Morgan', kind: 'direct' as const },
  { id: 'CMANUAL01', name: 'restricted-members', kind: 'channel' as const },
];
const names: Record<string, string> = {
  UAPPROVER: 'Alex Morgan',
  USECOND: 'Priya Raman',
  UREPLIER: 'Sam Rivera',
  UOUTSIDER: 'Taylor Chen',
};

// Authoring gate: this owns the browser-to-B9 contract, which storage integration
// cannot observe. A broken selection, cursor, form payload or navigation fails it.
// No production seam: Slack HTTP is faked at the provider boundary.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding assignment (Postgres browser)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let origin: string;
    const memberPages: Array<{
      channel: string;
      cursor: string | null;
      limit: string | null;
    }> = [];
    const slackCalls: URL[] = [];
    let paginatedChannelFixture = false;
    let profiles: Record<string, { display_name: string; image_72?: string }> =
      {};
    let extraMembers: string[] = [];
    let rateLimited = false;
    let customerJoined = true;
    const originalFetch = globalThis.fetch;
    const latest = async () => {
      const revision =
        await runtime.repositories.settingsRevisions.getLatestSettingsRevision(
          APP,
        );
      if (!revision) throw new Error('Missing desired settings');
      return revision;
    };
    const readSettings = async () =>
      settingsFromRevisionDocument((await latest()).settingsDocument);

    beforeEach(async () => {
      memberPages.length = 0;
      slackCalls.length = 0;
      paginatedChannelFixture = false;
      profiles = {};
      extraMembers = [];
      rateLimited = false;
      customerJoined = true;
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      vi.stubEnv('ASSIGNMENT_SLACK_TOKEN', 'xoxb-assignment-fixture');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'onboarding_assignment_browser',
      });
      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const port = await reserveControlPort();
      origin = `http://127.0.0.1:${port}`;
      const settings = createDefaultRuntimeSettings();
      settings.authentication.canonicalOrigin = origin;
      saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
      vi.stubGlobal(
        'fetch',
        async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(
            typeof input === 'string' || input instanceof URL
              ? input
              : input.url,
          );
          if (url.origin !== 'https://slack.com')
            return originalFetch(input, init);
          slackCalls.push(url);
          const channel = url.searchParams.get('channel') ?? '';
          if (url.pathname === '/api/conversations.list') {
            const second = Boolean(url.searchParams.get('cursor'));
            let listedChannels = second
              ? channels.slice(1)
              : channels.slice(0, 1);
            if (paginatedChannelFixture) {
              const earlyChannels = [
                {
                  id: 'GPRIVATE1',
                  name: 'private-project',
                  kind: 'channel' as const,
                },
                ...Array.from({ length: 19 }, (_, index) => ({
                  id: `CFILL${String(index).padStart(5, '0')}`,
                  name: `filler-${index}`,
                  kind: 'channel' as const,
                })),
              ];
              listedChannels = second ? channels.slice(1) : earlyChannels;
            }
            return Response.json({
              ok: true,
              channels: listedChannels.map(({ id, name, kind }) => ({
                id,
                name,
                is_private: id === 'GPRIVATE1',
                is_im: kind === 'direct',
                is_member: id !== 'CNEXT0001' || customerJoined,
              })),
              response_metadata: {
                next_cursor: !second ? 'channels-page-2' : '',
              },
            });
          }
          if (url.pathname === '/api/conversations.info')
            return Response.json({
              ok: true,
              channel: {
                id: channel,
                name:
                  channel === 'GPRIVATE1'
                    ? 'private-project'
                    : channels.find((entry) => entry.id === channel)?.name,
                is_private: channel === 'GPRIVATE1',
                is_im: channel === 'DDIRECT01',
                is_member: channel !== 'CNEXT0001' || customerJoined,
                user: 'UAPPROVER',
              },
            });
          if (url.pathname === '/api/auth.test')
            return Response.json({
              ok: true,
              user_id: 'UBOTSELF1',
            });
          if (url.pathname === '/api/users.list' && rateLimited)
            return new Response(null, { status: 429 });
          if (url.pathname === '/api/users.list')
            return Response.json({
              ok: true,
              members: [
                ...Object.entries(names).map(([id, real_name]) => ({
                  id,
                  real_name,
                  profile: profiles[id],
                })),
                ...extraMembers.map((id, index) => ({
                  id,
                  real_name: 'Person ' + index,
                })),
                { id: 'UBOTSELF1' },
                { id: 'UOTHERBOT', is_bot: true },
                { id: 'UGONE0001', deleted: true },
                { id: 'USLACKBOT' },
              ],
              response_metadata: { next_cursor: '' },
            });
          if (url.pathname === '/api/users.info') {
            const id = url.searchParams.get('user') ?? '';
            return Response.json({
              ok: true,
              user: { id, profile: { display_name: names[id] } },
            });
          }
          if (url.pathname !== '/api/conversations.members')
            throw new Error(`Unexpected Slack endpoint ${url.pathname}`);
          const request = {
            channel,
            cursor: url.searchParams.get('cursor'),
            limit: url.searchParams.get('limit'),
          };
          memberPages.push(request);
          // Listing can be temporarily unavailable while a later save can validate membership.
          if (channel === 'CMANUAL01' && request.limit !== '1000')
            return Response.json({ ok: false, error: 'missing_scope' });
          const second = Boolean(request.cursor);
          const pages =
            channel === 'CNEXT0001'
              ? [
                  ['USECOND', 'UREPLIER'],
                  ['UOUTSIDER', ...extraMembers],
                ]
              : [
                  [
                    'UAPPROVER',
                    'UBOTSELF1',
                    'UOTHERBOT',
                    'UGONE0001',
                    'USLACKBOT',
                  ],
                  ['UREPLIER', 'UOUTSIDER'],
                ];
          return Response.json({
            ok: true,
            members: pages[second ? 1 : 0],
            response_metadata: { next_cursor: second ? '' : 'members-page-2' },
          });
        },
      );
      api = await startTestControlServer({
        token: 'assignment-browser',
        appId: APP,
        scopes: ['memory:read'],
      });
      vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
      web = await createServer({
        configFile: path.resolve('apps/web/vite.config.ts'),
        root: path.resolve('apps/web'),
        server: { host: '127.0.0.1', port, strictPort: true },
      });
      await web.listen();
      // Software rasterization keeps rounded control edges stable across captures.
      browser = await chromium.launch({
        headless: true,
        args: ['--disable-gpu'],
      });
      page = await browser.newPage({
        viewport: ONBOARDING_VISUAL_VIEWPORTS.compactDesktop,
      });
      page.setDefaultTimeout(5_000);
      await signIn(page);
      await page.evaluate(`(async () => {
      const { onboardingApi } = await import('/ui/src/features/onboarding/api.ts');
      await onboardingApi.checkModel({ providerId: 'anthropic', authMode: 'api_key', modelAlias: 'sonnet', agentHarness: 'auto', credentialPayload: { apiKey: 'sk-ant-browser-assignment' } }, { idempotencyKey: 'assignment-model' });
      await onboardingApi.setup({ name: 'Alex', jobTitle: 'Support', rolePrompt: 'Help the team.', providerId: 'anthropic', authMode: 'api_key', modelAlias: 'sonnet', agentHarness: 'auto' }, { idempotencyKey: 'assignment-employee' });
    })()`);
      // B6/B7 are deferred. Seed exactly their workspace/discovery prerequisite;
      // member requests, assignment writes and runtime projection remain real B9.
      const setups = new PostgresOnboardingSetupRepository(runtime.service.db);
      const setup = await setups.getByAppId(APP);
      if (!setup) throw new Error('Missing employee setup');
      const revision = await latest();
      const desired = settingsFromRevisionDocument(revision.settingsDocument);
      desired.providers.slack.enabled = true;
      desired.providerAccounts[ACCOUNT] = {
        agentId: setup.agentId.slice('agent:'.length),
        provider: 'slack',
        label: 'Gantry team',
        runtimeSecretRefs: { bot_token: 'env:ASSIGNMENT_SLACK_TOKEN' },
      };
      await runtime.repositories.settingsRevisions.appendSettingsRevision({
        appId: APP,
        settingsDocument: settingsToRevisionDocument(desired),
        minReaderVersion: CURRENT_SETTINGS_READER_VERSION,
        createdBy: 'administrator',
        expectedRevision: revision.revision,
      });
      await new SettingsDesiredStateService({
        appId: APP,
        ops: runtime.ops,
        repositories: runtime.repositories,
      }).reconcile(desired);
      const now = new Date().toISOString() as IsoTimestamp;
      for (const channel of channels)
        await runtime.repositories.conversations.saveConversation({
          id: `conversation:${ACCOUNT}:sl:${channel.id}` as Conversation['id'],
          appId: APP,
          providerAccountId: ACCOUNT,
          externalRef: { kind: 'conversation', value: channel.id },
          kind: channel.kind,
          title: channel.name,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
      await setups.updateChoices({
        appId: APP,
        setupId: setup.id,
        expectedVersion: setup.version,
        choices: invalidateOnboardingChoices(setup, {
          kind: 'workspace',
          channel: 'slack',
          providerAccountId: ACCOUNT,
          validated: true,
        })!,
        now,
      });
    }, 60_000);

    afterEach(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }, 60_000);

    async function signIn(target: Page) {
      const { createLocalAuthorizationUrl } =
        await import('@core/control/server/routes/browser-auth.js');
      await target.goto(
        await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
      );
      await target.waitForURL(`${origin}/ui/onboarding`, { timeout: 15_000 });
    }
    async function openAssignment(target: Page = page) {
      const failures: Array<{ pathname: string; status: number }> = [];
      const recordFailure = (response: BrowserResponse) => {
        if (response.status() >= 400)
          failures.push({
            pathname: new URL(response.url()).pathname,
            status: response.status(),
          });
      };
      target.on('response', recordFailure);
      try {
        await target.goto(`${origin}/ui/onboarding`);
        await target.locator('.onboarding-content h1').waitFor();
        const heading = target.getByRole('heading', {
          name: 'Put Alex to work',
          exact: true,
        });
        const step = target.getByRole('button', { name: /Assign Work/ });
        if (!(await heading.isVisible()) && (await step.isEnabled()))
          await step.click();
        await heading.waitFor();
      } catch (error) {
        await mkdir(path.resolve('.tmp'), { recursive: true });
        await target.screenshot({
          path: path.resolve('.tmp/assignment-load-failure.png'),
        });
        const body = await target.locator('body').innerText();
        throw new Error(
          JSON.stringify({
            pathname: new URL(target.url()).pathname,
            body,
            failedResponses: failures.slice(-10),
          }),
          { cause: error },
        );
      } finally {
        target.off('response', recordFailure);
      }
    }
    async function save(keyboard = false) {
      const button = page.getByRole('button', {
        name: 'Continue',
        exact: true,
      });
      if (keyboard) await button.focus();
      const [response] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().endsWith('/ui/api/onboarding/assignment') &&
            res.request().method() === 'POST',
        ),
        keyboard ? page.keyboard.press('Enter') : button.click(),
      ]);
      expect(response.status()).toBe(200);
      await page
        .getByRole('heading', { name: 'Ping Alex', exact: true })
        .waitFor();
    }

    async function prepareStaticVisual(visual: OnboardingVisualPage) {
      await visual.page.waitForFunction(
        ({ theme, motion }) =>
          document.documentElement.dataset.theme === theme &&
          document.documentElement.dataset.motion === motion,
        {
          theme: visual.theme,
          motion: visual.motion === 'none' ? 'standard' : 'reduced',
        },
      );
      await freezeOnboardingVisual(visual.page);
    }

    async function assertAssignmentVisual(
      visual: OnboardingVisualPage,
      name: string,
    ) {
      if (visual.viewport.width >= 768) {
        const next = await visual.page
          .getByRole('button', { name: 'Continue', exact: true })
          .boundingBox();
        expect(next).not.toBeNull();
        expect(next!.y + next!.height).toBeLessThanOrEqual(
          visual.viewport.height,
        );
      }
      try {
        await assertOnboardingVisualBaseline(visual, {
          screen: 'assignment',
          name,
        });
      } catch (error) {
        await mkdir(path.resolve('.tmp'), { recursive: true });
        const metadata = await visual.page.evaluate(() => {
          const style = (selector: string) => {
            const element = document.querySelector(selector);
            if (!element) return null;
            const computed = getComputedStyle(element);
            return Object.fromEntries(
              [
                'background-color',
                'border-color',
                'border-radius',
                'box-shadow',
                'outline',
                'transform',
                'transition',
                'animation',
              ].map((property) => [
                property,
                computed.getPropertyValue(property),
              ]),
            );
          };
          return {
            theme: document.documentElement.dataset.theme,
            motion: document.documentElement.dataset.motion,
            selectedConversation: style(
              '.assignment-conversations [aria-pressed="true"]',
            ),
            approver: style('[role="combobox"]'),
            animations: document.getAnimations().length,
          };
        });
        await writeFile(
          path.resolve(
            '.tmp',
            `assignment-${name}-${visual.viewport.width}x${visual.viewport.height}-${visual.theme}-${visual.motion}-actual.json`,
          ),
          JSON.stringify(metadata, null, 2),
        );
        await freezeOnboardingVisual(visual.page);
        await visual.page.screenshot({
          path: path.resolve(
            '.tmp',
            `assignment-${name}-${visual.viewport.width}x${visual.viewport.height}-${visual.theme}-${visual.motion}-actual.png`,
          ),
          type: 'png',
          animations: 'allow',
          caret: 'hide',
          scale: 'css',
        });
        throw error;
      }
    }

    it('picks the conversation, approver and reply list with paged lists and switches only the onboarding installation', async () => {
      await openAssignment();
      await page
        .getByRole('region', { name: 'Slack channel list' })
        .getByRole('button', { name: /team-support/ })
        .click();
      await page
        .getByRole('combobox', { name: 'Approver', exact: true })
        .waitFor();
      expect(
        memberPages.filter((entry) => entry.channel === 'COLD00001'),
      ).toHaveLength(1);
      await page
        .getByRole('button', { name: 'Load more members', exact: true })
        .click();
      await page.keyboard.press('Tab');
      const approver = page.getByRole('combobox', {
        name: 'Approver',
        exact: true,
      });
      await approver.focus();
      await page.keyboard.press('Space');
      await page
        .getByRole('option', { name: 'Alex Morgan', exact: true })
        .focus();
      await page.keyboard.press('Enter');
      await page.getByLabel('Selected people', { exact: true }).check();
      const replyMember = page.getByRole('checkbox', {
        name: 'Sam Rivera',
        exact: true,
      });
      await replyMember.focus();
      await page.keyboard.press('Space');
      expect(await replyMember.isChecked()).toBe(true);
      const continueButton = page.getByRole('button', {
        name: 'Continue',
        exact: true,
      });
      await continueButton.focus();
      expect(
        await continueButton.evaluate(
          (element) => element === document.activeElement,
        ),
      ).toBe(true);
      expect(
        await continueButton.evaluate((element) => {
          const style = getComputedStyle(element);
          return (
            style.boxShadow !== 'none' ||
            (style.outlineStyle !== 'none' &&
              parseFloat(style.outlineWidth) > 0)
          );
        }),
      ).toBe(true);
      await expectReadableText(continueButton);
      await save(true);
      const first = await new PostgresOnboardingSetupRepository(
        runtime.service.db,
      ).getByAppId(APP);
      const selected = Object.values((await readSettings()).conversations).find(
        (entry) => entry.externalId === 'COLD00001',
      );
      expect(selected?.controlApprovers).toEqual(['UAPPROVER']);
      expect(selected?.senderPolicy).toEqual({
        allow: ['UAPPROVER', 'UREPLIER'],
        mode: 'trigger',
      });
      const proof = await createAssignmentRuntimeProof(runtime, {
        appId: APP,
        providerAccountId: ACCOUNT,
      });
      try {
        await proof.refresh();
        await proof.send({
          channelId: 'COLD00001',
          sender: 'UREPLIER',
          text: '@Alex listed request',
        });
        expect(proof.replies).toHaveLength(1);
        await proof.send({
          channelId: 'COLD00001',
          sender: 'UOUTSIDER',
          text: '@Alex outsider request',
        });
        expect(
          (await proof.messages('COLD00001')).some(
            (message) => message.content === '@Alex outsider request',
          ),
        ).toBe(true);
        expect(proof.replies).toHaveLength(1);
        expect(proof.prompts).toHaveLength(1);
        await openAssignment();
        expect(
          await page
            .getByRole('combobox', { name: 'Approver', exact: true })
            .textContent(),
        ).toContain('Alex Morgan');
        expect(
          await page.getByLabel('Selected people', { exact: true }).isChecked(),
        ).toBe(true);
        await page
          .getByRole('button', { name: 'Load more members', exact: true })
          .click();
        expect(
          await page
            .getByRole('checkbox', { name: 'Sam Rivera', exact: true })
            .isChecked(),
        ).toBe(true);
        await page
          .getByLabel('Search Slack channels', { exact: true })
          .fill('customer');
        // Pills now toggle independently. Remove the old installation before replacing it.
        await page
          .getByRole('region', { name: 'Slack channel list' })
          .getByRole('button', { name: /team-support/ })
          .click();
        await page.getByRole('button', { name: /customer-success/ }).click();
        await page
          .getByRole('combobox', { name: 'Approver', exact: true })
          .click();
        await page
          .getByRole('option', { name: 'Priya Raman', exact: true })
          .click();
        await page
          .getByLabel('Everyone in the channel', { exact: true })
          .check();
        await save();
        const current = await new PostgresOnboardingSetupRepository(
          runtime.service.db,
        ).getByAppId(APP);
        const installations =
          await runtime.repositories.providerAccounts.listConversationInstalls(
            APP,
            current!.agentId as never,
          );
        expect(
          installations.find((entry) => entry.id === first!.installationId)
            ?.status,
        ).toBe('disabled');
        expect(
          installations.find((entry) => entry.id === current!.installationId)
            ?.status,
        ).toBe('active');
        expect(
          Object.values((await readSettings()).conversations).find(
            (entry) => entry.externalId === 'CNEXT0001',
          )?.senderPolicy,
        ).toEqual({ allow: '*', mode: 'trigger' });
        await proof.refresh();
        await proof.send({
          channelId: 'COLD00001',
          sender: 'UREPLIER',
          text: '@Alex old request',
        });
        expect(proof.replies).toHaveLength(1);
        expect(proof.prompts).toHaveLength(1);
        await proof.send({
          channelId: 'CNEXT0001',
          sender: 'UOUTSIDER',
          text: '@Alex new request',
        });
        expect(proof.replies).toHaveLength(2);
        expect(proof.replies.at(-1)?.chatJid).toBe('sl:CNEXT0001');
      } finally {
        await proof.close();
      }
    }, 60_000);

    it('returns to Connect Workspace from Say Hello and moves forward again with the step list', async () => {
      await openAssignment();
      await page
        .getByRole('button', { name: /Direct message Alex Morgan/ })
        .click();
      await save();

      const steps = page.getByRole('navigation', { name: 'Onboarding steps' });
      const workspace = steps.getByRole('button', {
        name: /Connect Workspace/,
      });
      const hello = steps.getByRole('button', { name: /Say Hello/ });
      await workspace.click();
      await page
        .getByRole('heading', { name: 'Give Alex a place to work' })
        .waitFor();
      await page.getByText('Slack connected', { exact: true }).waitFor();
      const assignment = steps.getByRole('button', { name: /Assign Work/ });
      expect(await assignment.isEnabled()).toBe(true);
      expect(await hello.isEnabled()).toBe(true);
      await page.locator('[data-sonner-toast]').waitFor({ state: 'hidden' });
      for (const [width, height] of [
        [1440, 900],
        [375, 812],
      ]) {
        await page.setViewportSize({ width, height });
        await page.screenshot({
          path: `.forge/screens/workspace-connected-${width}.png`,
        });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button', { name: 'Use different tokens' }).click();
      const token = page.getByLabel('Bot user OAuth token', { exact: true });
      await token.fill('xoxb-replacement');
      expect(await assignment.isDisabled()).toBe(true);
      expect(await hello.isDisabled()).toBe(true);
      await token.clear();
      expect(await assignment.isEnabled()).toBe(true);
      expect(await hello.isEnabled()).toBe(true);
      await hello.focus();
      await page.keyboard.press('Enter');
      await page
        .getByRole('heading', { name: 'Ping Alex', exact: true })
        .waitFor();
      await assignment.click();
      await page.getByRole('heading', { name: 'Put Alex to work' }).waitFor();
      const saved = page.getByRole('button', {
        name: /Direct message Alex Morgan/,
      });
      await expect.poll(() => saved.getAttribute('aria-pressed')).toBe('true');
    }, 60_000);

    async function chooseApprover(name: string) {
      await page
        .getByRole('combobox', { name: 'Approver', exact: true })
        .click();
      await page.getByRole('option', { name, exact: true }).click();
    }

    it("hides bots, removed people and the employee's own bot from the approver and reply lists", async () => {
      await openAssignment();
      await page
        .getByRole('region', { name: 'Slack channel list' })
        .getByRole('button', { name: /team-support/ })
        .click();
      const approver = page.getByRole('combobox', {
        name: 'Approver',
        exact: true,
      });
      const expectPeople = async (
        role: 'option' | 'checkbox',
        people: string[],
      ) => {
        for (const name of people)
          await page.getByRole(role, { name, exact: true }).waitFor();
        expect(await page.getByRole(role).count()).toBe(people.length);
      };
      await approver.click();
      await expectPeople('option', ['Alex Morgan']);
      await page.keyboard.press('Escape');
      await page
        .getByRole('button', { name: 'Load more members', exact: true })
        .click();
      await page
        .getByRole('button', { name: /Load(ing)? more members/ })
        .waitFor({ state: 'hidden' });
      const people = ['Alex Morgan', 'Sam Rivera', 'Taylor Chen'];
      await approver.click();
      await expectPeople('option', people);
      await page
        .getByRole('option', { name: 'Alex Morgan', exact: true })
        .click();
      await page.getByRole('radio', { name: 'Selected people' }).check();
      await expectPeople('checkbox', people);
    }, 60_000);

    it('shows people by name, @name and photo, searches the approver list and names saved approvers in every channel row', async () => {
      profiles = {
        UAPPROVER: {
          display_name: 'alex',
          image_72: 'https://avatars.slack-edge.com/fake/alex.png',
        },
        USECOND: { display_name: 'priya' },
        UREPLIER: { display_name: 'Sam Rivera' },
      };
      await page.route('https://avatars.slack-edge.com/**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAMAAABEpIrGAAAADFBMVEXC3tJKaXvcnnU4KiIilHdnAAAAb0lEQVR4nM3SQQ6AIAxE0Q5z/zsbAkjRDo3GhV24+S81gmY/G/bJuhLkXpB7QbLUkWKAYTa9m+eglFW8A+7x/Svs+hXBQY0zEmBZIW7LgajPHfkfo7pZ26AqgAYAxNmBG0EwWfci7lOofooM6F7FAeMhA3IxnYG7AAAAAElFTkSuQmCC',
            'base64',
          ),
        }),
      );
      await openAssignment();
      const box = page.getByRole('region', { name: 'Slack channel list' });
      await box.getByRole('button', { name: /team-support/ }).click();
      await box.getByRole('button', { name: /customer-success/ }).click();

      const settings = page.getByRole('region', { name: 'Channel settings' });
      const first = settings.getByRole('button', { name: /team-support/ });
      const second = settings.getByRole('button', {
        name: /customer-success/,
      });
      const approver = page.getByRole('combobox', {
        name: 'Approver',
        exact: true,
      });
      // The pills and the approver picker are the shared components the dialog uses.
      expect(
        await page.locator('[data-slot="conversation-pill-list"]').count(),
      ).toBe(1);
      expect(
        await box
          .getByRole('button', { name: /team-support/ })
          .getAttribute('data-slot'),
      ).toBe('conversation-pill');
      expect(await approver.getAttribute('data-slot')).toBe('person-picker');
      await approver.click();
      const alex = page.getByRole('option', {
        name: 'Alex Morgan',
        exact: true,
      });
      await alex.waitFor();
      const alexDetail = await alex.getAttribute('aria-describedby');
      expect(alexDetail).toBeTruthy();
      expect(await page.locator(`[id="${alexDetail}"]`).textContent()).toBe(
        '@alex',
      );
      const alexImage = alex.locator('img');
      expect(await alexImage.getAttribute('src')).toBe(
        'https://avatars.slack-edge.com/fake/alex.png',
      );
      expect(await alexImage.getAttribute('referrerpolicy')).toBe(
        'no-referrer',
      );
      await expect
        .poll(() =>
          alexImage.evaluate((image: HTMLImageElement) => image.naturalWidth),
        )
        .toBeGreaterThan(0);
      await page
        .getByRole('button', { name: 'Show more', exact: true })
        .click();
      const sam = page.getByRole('option', {
        name: 'Sam Rivera',
        exact: true,
      });
      await sam.waitFor();
      expect(await sam.getAttribute('aria-describedby')).toBeNull();
      expect(
        await page.getByText('3 people · bots and apps are not listed').count(),
      ).toBe(1);
      await captureAssignmentState(page, 'approver-picker', approver);
      await alex.click();
      expect(await approver.innerText()).toContain('Alex Morgan');
      expect(await approver.innerText()).toContain('@alex');
      await page.getByRole('radio', { name: 'Selected people' }).check();
      await page
        .getByRole('checkbox', { name: 'Sam Rivera', exact: true })
        .check();

      await second.click();
      await approver.click();
      const priya = page.getByRole('option', {
        name: 'Priya Raman',
        exact: true,
      });
      await priya.waitFor();
      const priyaDetail = await priya.getAttribute('aria-describedby');
      expect(priyaDetail).toBeTruthy();
      expect(await page.locator(`[id="${priyaDetail}"]`).textContent()).toBe(
        '@priya',
      );
      expect(await priya.locator('.person-avatar').innerText()).toContain('PR');
      const search = page.getByRole('combobox', {
        name: 'Search by name or @name',
        exact: true,
      });
      await search.fill('@PRI');
      await expect.poll(() => page.getByRole('option').count()).toBe(1);
      await priya.waitFor();
      await search.fill('pri');
      await expect.poll(() => page.getByRole('option').count()).toBe(1);
      await priya.waitFor();
      await captureAssignmentState(page, 'approver-search', approver);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      expect(await approver.innerText()).toContain('Priya Raman');
      expect(await approver.innerText()).toContain('@priya');
      await expect
        .poll(() =>
          approver.evaluate((trigger) => trigger === document.activeElement),
        )
        .toBe(true);
      await page.getByRole('radio', { name: 'Selected people' }).check();
      await page
        .getByRole('checkbox', { name: 'Sam Rivera', exact: true })
        .check();
      expect(
        await page
          .getByRole('checkbox', { name: 'Priya Raman', exact: true })
          .isChecked(),
      ).toBe(true);
      await captureAssignmentState(
        page,
        'reply-list',
        page.locator('.assignment-members'),
      );

      await save();
      await openAssignment();
      await expect
        .poll(() => first.textContent())
        .toContain('Alex Morgan@alex · 2 people');
      await expect
        .poll(() => second.textContent())
        .toContain('Priya Raman@priya · 2 people');
      await captureAssignmentState(page, 'channel-row-summaries', settings);
      expect(await second.getAttribute('aria-expanded')).toBe('false');
      expect(
        slackCalls.filter((url) => url.pathname === '/api/users.list'),
      ).toHaveLength(1);
      expect(
        slackCalls.filter((url) => url.pathname === '/api/users.info'),
      ).toHaveLength(0);
    }, 60_000);

    async function saveAssignment(
      channels: Array<{
        externalConversationId: string;
        approverExternalUserId: string;
        replyAllowedExternalUserIds: string[];
      }>,
    ) {
      await openAssignment();
      await page.evaluate(`(async () => {
        const { onboardingApi } = await import('/ui/src/features/onboarding/api.ts');
        const { setup } = await onboardingApi.status();
        await onboardingApi.assign({
          expectedVersion: setup.version,
          providerAccountId: setup.providerAccountId,
          channels: ${JSON.stringify(channels)}
        }, { idempotencyKey: 'saved-assignment' });
      })()`);
    }

    it('names more than 100 saved people across channels after a reload', async () => {
      extraMembers = Array.from(
        { length: 105 },
        (_, index) => `UFILL${String(index).padStart(4, '0')}`,
      );
      await saveAssignment([
        {
          externalConversationId: 'COLD00001',
          approverExternalUserId: 'UAPPROVER',
          replyAllowedExternalUserIds: ['UREPLIER'],
        },
        {
          externalConversationId: 'CNEXT0001',
          approverExternalUserId: 'USECOND',
          replyAllowedExternalUserIds: extraMembers,
        },
      ]);
      const peopleRequests: Array<{ ids: string[]; status: number }> = [];
      page.on('response', (response) => {
        const url = new URL(response.url());
        if (url.pathname !== '/ui/api/onboarding/people') return;
        const requestIds =
          url.searchParams.get('externalUserIds')?.split(',') ?? [];
        peopleRequests.push({ ids: requestIds, status: response.status() });
      });
      await openAssignment();
      const settings = page.getByRole('region', { name: 'Channel settings' });
      const first = settings.getByRole('button', { name: /team-support/ });
      const second = settings.getByRole('button', {
        name: /customer-success/,
      });
      await expect.poll(() => peopleRequests.length).toBe(2);
      expect(peopleRequests.every((request) => request.ids.length <= 100)).toBe(
        true,
      );
      expect(peopleRequests.map((request) => request.status)).toEqual([
        200, 200,
      ]);
      expect(peopleRequests.flatMap((request) => request.ids)).toEqual(
        ['UREPLIER', 'USECOND', ...extraMembers].sort(),
      );
      await expect
        .poll(() => first.textContent())
        .toContain('Alex Morgan · 2 people');
      await expect
        .poll(() => second.textContent())
        .toContain('Priya Raman · 106 people');
      await second.click();
      for (const name of ['Person 0', 'Person 104']) {
        expect(
          await page.getByRole('checkbox', { name, exact: true }).isChecked(),
        ).toBe(true);
      }
    }, 60_000);

    it('retries saved names without losing selected replies when the lookup fails', async () => {
      await saveAssignment([
        {
          externalConversationId: 'COLD00001',
          approverExternalUserId: 'UAPPROVER',
          replyAllowedExternalUserIds: ['UREPLIER'],
        },
      ]);
      await page.route(
        '**/ui/api/onboarding/people?*',
        (route) => route.abort(),
        { times: 1 },
      );
      await openAssignment();
      await page
        .getByText(
          'Could not load saved names. Your selections are still here.',
        )
        .waitFor();
      expect(
        await page.getByRole('checkbox', { name: 'UREPLIER' }).isChecked(),
      ).toBe(true);
      await page.getByRole('button', { name: 'Retry saved names' }).click();
      expect(
        await page.getByRole('checkbox', { name: 'Sam Rivera' }).isChecked(),
      ).toBe(true);
    }, 60_000);

    it('warns about bots and offers code search when Slack rate limits names', async () => {
      rateLimited = true;
      await openAssignment();
      await page
        .getByRole('region', { name: 'Slack channel list' })
        .getByRole('button', { name: /team-support/ })
        .click();
      await page.getByText('Slack did not send names just now.').waitFor();
      await page
        .getByRole('combobox', { name: 'Approver', exact: true })
        .click();
      await page.getByRole('option').filter({ hasText: 'UOTHERBOT' }).waitFor();
      expect(
        await page
          .getByRole('combobox', { name: 'Search by member code' })
          .isVisible(),
      ).toBe(true);
      expect(
        await page
          .getByText(/Other bots are hidden once Slack shares names/)
          .isVisible(),
      ).toBe(true);
    }, 60_000);

    it('keeps bots out of saved selected people after a reload', async () => {
      await saveAssignment([
        {
          externalConversationId: 'COLD00001',
          approverExternalUserId: 'UAPPROVER',
          replyAllowedExternalUserIds: [
            'UAPPROVER',
            'UREPLIER',
            'UBOTSELF1',
            'UOTHERBOT',
          ],
        },
      ]);
      await openAssignment();
      const settings = page.getByRole('region', { name: 'Channel settings' });
      const row = settings.getByRole('button', { name: /team-support/ });
      await expect
        .poll(() => row.textContent())
        .toContain('Alex Morgan · 2 people');
      await row.click();
      const replyList = page.locator('.assignment-members');
      expect(
        await replyList
          .getByRole('checkbox')
          .evaluateAll((elements) =>
            elements.map((el) => el.getAttribute('aria-label')),
          ),
      ).toEqual(['Alex Morgan', 'Sam Rivera']);
      await save();
      const saved = Object.values((await readSettings()).conversations).find(
        (entry) => entry.externalId === 'COLD00001',
      );
      expect(saved?.controlApprovers).toEqual(['UAPPROVER']);
      expect(saved?.senderPolicy).toEqual({
        allow: ['UAPPROVER', 'UREPLIER'],
        mode: 'trigger',
      });
    }, 60_000);

    it('sets the approver and replies for each channel, with explainers and Same for all', async () => {
      await openAssignment();
      const box = page.getByRole('region', { name: 'Slack channel list' });
      await box.getByRole('button', { name: /team-support/ }).click();
      await box.getByRole('button', { name: /customer-success/ }).click();
      const settings = page.getByRole('region', { name: 'Channel settings' });
      const first = settings.getByRole('button', { name: /team-support/ });
      const second = settings.getByRole('button', { name: /customer-success/ });
      expect(await settings.getByRole('listitem').count()).toBe(2);
      expect(await first.innerText()).toContain('Say Hello channel');
      expect(await first.getAttribute('aria-expanded')).toBe('true');
      await chooseApprover('Alex Morgan');
      expect(await second.innerText()).toContain('Needs an approver');
      expect(
        await page
          .getByRole('button', { name: 'Continue', exact: true })
          .isDisabled(),
      ).toBe(true);
      expect(memberPages.map((entry) => entry.channel)).toEqual(['COLD00001']);
      await second.click();
      await page.getByRole('combobox', { name: 'Approver' }).click();
      const options = page.getByRole('option');
      await options.first().waitFor();
      expect(
        await options.evaluateAll((elements) =>
          elements.map((el) => el.getAttribute('aria-label')),
        ),
      ).toEqual(['Priya Raman', 'Sam Rivera']);
      await page.getByRole('option', { name: 'Priya Raman' }).click();
      await page.getByRole('radio', { name: 'Selected people' }).check();
      await page.getByRole('checkbox', { name: 'Sam Rivera' }).click();
      const tooltipCopy = [
        {
          label: 'Everyone in the channel',
          copy: 'Anyone in this channel can message Alex and get a reply.',
        },
        {
          label: 'Selected people',
          copy: 'Only the people you tick can get a reply. Alex does not reply to messages from anyone else in this channel. The approver is always included.',
        },
      ];
      for (const { label, copy } of tooltipCopy) {
        const radio = page.getByLabel(label, { exact: true });
        const describedBy = await radio.getAttribute('aria-describedby');
        expect(describedBy).toBeTruthy();
        expect(await page.locator(`[id="${describedBy}"]`).textContent()).toBe(
          copy,
        );
        const info = page.getByRole('button', { name: `About ${label}` });
        await info.hover();
        const tooltip = page.getByRole('tooltip');
        await tooltip.waitFor();
        expect(await tooltip.textContent()).toBe(copy);
        await expectReadableText(tooltip);
        await page.mouse.move(0, 0);
        await page.keyboard.press('Escape');
        await expect.poll(() => tooltip.count()).toBe(0);
        await info.focus();
        await tooltip.waitFor();
        expect(await tooltip.textContent()).toBe(copy);
      }

      await first.click();
      await page.getByRole('combobox', { name: 'Approver' }).waitFor();
      expect(memberPages.map((entry) => entry.channel)).toEqual([
        'COLD00001',
        'CNEXT0001',
      ]);
      await save();
      const saved = Object.values((await readSettings()).conversations);
      expect(
        saved.find((entry) => entry.externalId === 'COLD00001'),
      ).toMatchObject({
        controlApprovers: ['UAPPROVER'],
        senderPolicy: { allow: '*' },
      });
      expect(
        saved.find((entry) => entry.externalId === 'CNEXT0001'),
      ).toMatchObject({
        controlApprovers: ['USECOND'],
        senderPolicy: { allow: ['UREPLIER', 'USECOND'] },
      });
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      const sameForAll = settings.getByRole('switch', {
        name: 'Same for all channels',
      });
      expect(await sameForAll.getAttribute('aria-checked')).toBe('false');
      await sameForAll.click();
      expect(await sameForAll.getAttribute('aria-checked')).toBe('true');
      const everyoneInfo = page.getByRole('button', {
        name: 'About Everyone in the channel',
      });
      await page
        .getByText('Channels and reply access saved.', { exact: true })
        .waitFor({ state: 'hidden' });
      await mkdir('.forge/screens', { recursive: true });
      for (const [width, height] of [
        [1440, 900],
        [375, 812],
      ]) {
        await page.setViewportSize({ width, height });
        // Scrolling closes a tooltip. Bring the whole card into view before opening it.
        await settings.scrollIntoViewIfNeeded();
        await first.hover();
        await everyoneInfo.hover();
        await page.getByRole('tooltip').waitFor();
        await page.screenshot({
          path: `.forge/screens/assignment-channel-settings-${width}.png`,
        });
        expect(await page.getByRole('tooltip').isVisible()).toBe(true);
      }
      await page.setViewportSize({ width: 1440, height: 900 });

      const [refused] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().endsWith('/ui/api/onboarding/assignment') &&
            response.request().method() === 'POST',
        ),
        page.getByRole('button', { name: 'Continue', exact: true }).click(),
      ]);
      expect(refused.status()).toBe(400);
      const saveError = settings.getByRole('alert').filter({
        hasText:
          'UAPPROVER is not a member of #customer-success. Choose a member of that channel.',
      });
      await saveError.waitFor();
      await expectReadableText(saveError);
      expect(await second.getAttribute('aria-expanded')).toBe('true');
      expect(await saveError.textContent()).toContain('#customer-success');

      await page
        .getByRole('combobox', { name: 'Approver', exact: true })
        .click();
      await page
        .getByRole('option', { name: 'Sam Rivera', exact: true })
        .click();
      await save();
      const copied = Object.values((await readSettings()).conversations);
      for (const id of ['COLD00001', 'CNEXT0001']) {
        expect(copied.find((entry) => entry.externalId === id)).toMatchObject({
          controlApprovers: ['UREPLIER'],
          senderPolicy: { allow: '*', mode: 'trigger' },
        });
      }

      await page.getByRole('button', { name: 'Back', exact: true }).click();
      expect(await sameForAll.getAttribute('aria-checked')).toBe('true');
      await sameForAll.click();
      await chooseApprover('Alex Morgan');
      expect(await second.textContent()).toContain('Sam Rivera · Everyone');

      await second.click();
      await page.getByRole('radio', { name: 'Selected people' }).check();
      await page.getByRole('button', { name: 'Load more members' }).click();
      await page.getByRole('checkbox', { name: 'Taylor Chen' }).click();
      await sameForAll.click();
      await first.click();
      // Sam is known from the second channel, but not on the first page here.
      const trigger = page.getByRole('combobox', { name: 'Approver' });
      expect(await trigger.innerText()).toContain('Sam Rivera');
      await trigger.click();
      expect(
        await page
          .getByRole('option')
          .evaluateAll((elements) =>
            elements.map((el) => el.getAttribute('aria-label')),
          ),
      ).toEqual(['Alex Morgan']);
      await page.keyboard.press('Escape');
      await save();
      const restricted = Object.values((await readSettings()).conversations);
      for (const id of ['COLD00001', 'CNEXT0001']) {
        expect(
          restricted.find((entry) => entry.externalId === id),
        ).toMatchObject({
          controlApprovers: ['UREPLIER'],
          senderPolicy: { allow: ['UOUTSIDER', 'UREPLIER'], mode: 'trigger' },
        });
      }
      await openAssignment();
      await trigger.waitFor();
      // Saved people now resolve before their member page is opened.
      await expect.poll(() => trigger.innerText()).toContain('Sam Rivera');
      await page.getByRole('button', { name: 'Load more members' }).click();
      await expect.poll(() => trigger.innerText()).toContain('Sam Rivera');
    }, 60000);

    it('saves each channel with its own settings and shows them again on return', async () => {
      paginatedChannelFixture = true;
      await openAssignment();
      const box = page.getByRole('region', { name: 'Slack channel list' });
      const privateChannel = box.getByRole('button', {
        name: /private-project/,
      });
      await privateChannel.click();
      const firstJoin = page.getByRole('button', {
        name: 'Join selected channels (1)',
      });
      const panel = page.getByRole('region', { name: 'Channel settings' });
      const first = panel.getByRole('button', { name: /private-project/ });
      expect(await first.isDisabled()).toBe(true);
      expect(await first.innerText()).toContain('Join first');
      await box.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const laterChannel = box.getByRole('button', {
        name: /customer-success/,
      });
      await laterChannel.waitFor();
      await laterChannel.click();
      expect(await privateChannel.getAttribute('aria-pressed')).toBe('true');
      expect(await laterChannel.getAttribute('aria-pressed')).toBe('true');
      const second = panel.getByRole('button', { name: /customer-success/ });
      expect(await second.innerText()).toContain('Say Hello channel');
      expect(await first.innerText()).not.toContain('Say Hello channel');
      await firstJoin.click();
      await expect.poll(() => privateChannel.innerText()).toContain('Joined');
      await page
        .getByRole('combobox', { name: 'Approver', exact: true })
        .click();
      await page
        .getByRole('option', { name: 'Alex Morgan', exact: true })
        .click();
      expect(await first.innerText()).toContain('Say Hello channel');
      await second.click();
      await chooseApprover('Priya Raman');
      await page.getByRole('radio', { name: 'Selected people' }).check();
      const sam = page.getByRole('checkbox', { name: 'Sam Rivera' });
      await sam.click();
      await save();
      // Step four now gives generic instructions. Check the actual saved channel.
      const saved = await page.request.get(
        `${origin}/ui/api/onboarding/status`,
      );
      expect((await saved.json()).conversation.title).toBe('private-project');
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect
        .poll(() => first.textContent())
        .toContain('Alex Morgan · Everyone');
      expect(await second.textContent()).toContain('Priya Raman · 2 people');
      await second.click();
      expect(
        await page.getByRole('radio', { name: 'Selected people' }).isChecked(),
      ).toBe(true);
      expect(await sam.isChecked()).toBe(true);
      // Reload with an off-page selection so discovery cannot supply its privacy.
      await openAssignment();
      for (const pill of [privateChannel, laterChannel]) {
        await pill.waitFor();
        expect(await pill.getAttribute('aria-pressed')).toBe('true');
        expect(await pill.innerText()).toContain('Joined');
      }
      slackCalls.length = 0;
      await page.getByRole('button', { name: 'Refresh channels' }).click();
      const join = page.getByRole('button', {
        name: 'Join selected channels (2)',
      });
      await join.waitFor();
      await join.click();
      for (const pill of [privateChannel, laterChannel])
        await expect.poll(() => pill.innerText()).toContain('Joined');
      // Loading approvers also checks membership of the first ready channel.
      const checked = slackCalls
        .filter((url) => url.pathname === '/api/conversations.info')
        .map((url) => url.searchParams.get('channel'));
      expect([...new Set(checked)]).toEqual(['GPRIVATE1', 'CNEXT0001']);
      // An off-page channel may be public. Don't assume it needs an invite.
      customerJoined = false;
      await page.getByRole('button', { name: 'Refresh channels' }).click();
      await join.click();
      await expect.poll(() => laterChannel.innerText()).toContain('Failed');
      const description = await laterChannel.getAttribute('aria-describedby');
      expect(await page.locator(`[id="${description}"]`).textContent()).toBe(
        'The bot is not in this channel. Join the public channel or invite the bot, then retry.',
      );
      expect(
        slackCalls.filter((url) => url.pathname === '/api/conversations.join'),
      ).toHaveLength(0);
    }, 60_000);

    it('automatically assigns a DM counterpart and validates a manual approver when member discovery is unavailable', async () => {
      await openAssignment();
      // A direct message replaces any selected channels.
      const support = page.getByRole('button', { name: /team-support/ });
      await support.click();
      await page
        .getByRole('button', { name: /Direct message Alex Morgan/ })
        .click();
      expect(await support.getAttribute('aria-pressed')).toBe('false');
      await save();
      expect(
        Object.values((await readSettings()).conversations).find(
          (entry) => entry.externalId === 'DDIRECT01',
        )?.controlApprovers,
      ).toEqual(['UAPPROVER']);
      await openAssignment();
      await page.getByRole('button', { name: /restricted-members/ }).click();
      const manual = page.getByLabel('Approver Slack member ID', {
        exact: true,
      });
      const discoveryError = page.getByRole('alert').filter({
        hasText:
          'Slack could not be reached. Check workspace access, then retry.',
      });
      await discoveryError.waitFor();
      await manual.fill('UOUTSIDE');
      const [failed] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().endsWith('/ui/api/onboarding/assignment') &&
            res.request().method() === 'POST',
        ),
        page.getByRole('button', { name: 'Continue', exact: true }).click(),
      ]);
      expect(failed.status()).toBe(400);
      const saveError = page.getByRole('alert').filter({
        hasText:
          'UOUTSIDE is not a member of #restricted-members. Choose a member of that channel.',
      });
      await saveError.waitFor();
      await expectReadableText(saveError);
      await manual.fill('UAPPROVER');
      await save();
      expect(
        Object.values((await readSettings()).conversations).find(
          (entry) => entry.externalId === 'CMANUAL01',
        )?.controlApprovers,
      ).toEqual(['UAPPROVER']);
    }, 60_000);

    // Exact PNGs use Ubuntu x86-64 with the pinned Chromium; other hosts still run the browser behavior.
    it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')(
      'matches the reviewed assignment design in every viewport, theme and motion preference',
      async () => {
        for (const viewport of Object.values(ONBOARDING_VISUAL_VIEWPORTS))
          for (const theme of ONBOARDING_VISUAL_THEMES)
            for (const motion of ONBOARDING_VISUAL_MOTIONS) {
              const visual = await createOnboardingVisualPage(browser, origin, {
                viewport,
                theme,
                motion,
              });
              try {
                await visual.context.addCookies(await page.context().cookies());
                await openAssignment(visual.page);
                await prepareStaticVisual(visual);
                await visual.page
                  .getByRole('button', { name: /team-support/ })
                  .click();
                await visual.page
                  .getByRole('combobox', { name: 'Approver', exact: true })
                  .click();
                await visual.page
                  .getByRole('option', { name: 'Alex Morgan', exact: true })
                  .click();
                expect(
                  await visual.page.evaluate(
                    () => document.documentElement.scrollWidth <= innerWidth,
                  ),
                ).toBe(true);
                await assertAssignmentVisual(visual, 'selected-conversation');
              } finally {
                await visual.context.close();
              }
            }
        for (const state of [
          'initial',
          'focused',
          'empty',
          'discovery-error',
          'manual-guidance',
        ] as const) {
          const visual = await createOnboardingVisualPage(browser, origin, {
            viewport: ONBOARDING_VISUAL_VIEWPORTS.compactDesktop,
            theme: 'light',
            motion: 'none',
          });
          try {
            await visual.context.addCookies(await page.context().cookies());
            if (state === 'empty' || state === 'discovery-error') {
              await visual.page.route(
                '**/ui/api/onboarding/slack/channels?*',
                async (route) => {
                  await route.fulfill(
                    state === 'empty'
                      ? { json: { items: [], nextCursor: null } }
                      : {
                          status: 503,
                          json: { error: { code: 'INTERNAL_ERROR' } },
                        },
                  );
                },
              );
            }
            await openAssignment(visual.page);
            await prepareStaticVisual(visual);
            if (state === 'initial' || state === 'focused') {
              await visual.page
                .getByRole('button', { name: /restricted-members/ })
                .waitFor();
            }
            if (state === 'initial') {
              await visual.page
                .getByRole('button', { name: /team-support/ })
                .waitFor();
              expect(
                await visual.page
                  .getByRole('button', { name: 'Continue', exact: true })
                  .isDisabled(),
              ).toBe(true);
            } else if (state === 'focused') {
              await visual.page
                .getByRole('button', { name: /team-support/ })
                .waitFor();
              await visual.page.keyboard.press('Tab');
              await visual.page
                .getByLabel('Search Slack channels', { exact: true })
                .focus();
            } else if (state === 'empty') {
              await visual.page
                .getByText(
                  'Invite the bot to a Slack conversation, then refresh this list.',
                  { exact: true },
                )
                .waitFor();
            } else if (state === 'discovery-error') {
              await visual.page.getByRole('alert').waitFor();
            } else {
              await visual.page
                .getByRole('button', { name: /restricted-members/ })
                .click();
              await visual.page
                .getByLabel('Approver Slack member ID', { exact: true })
                .waitFor();
            }
            await assertAssignmentVisual(visual, state);
          } finally {
            await visual.context.close();
          }
        }
      },
      240_000,
    );
  },
);
