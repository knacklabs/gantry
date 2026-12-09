import { randomBytes } from 'node:crypto';
import { mkdir, rename, rmdir } from 'node:fs/promises';
import path from 'node:path';

import nock from 'nock';
import {
  chromium,
  type Browser,
  type Cookie,
  type Page,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OnboardingStatusResponse } from '@core/control/server/routes/browser-onboarding-contract.js';

import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import {
  assertOnboardingVisualBaseline,
  createOnboardingVisualPage,
  ONBOARDING_VISUAL_MOTIONS,
  ONBOARDING_VISUAL_THEMES,
  ONBOARDING_VISUAL_VIEWPORTS,
} from './support/onboarding-visual.js';

const CHANNEL = 'CVERIFY123';
const REPLIER = 'UREPLIER';
const APPROVER = 'UAPPROVER';
const isBaselinePlatform =
  process.platform === 'linux' && process.arch === 'x64';

// The browser owns loss/reload/retry and the handoff. B11 owns the correlation
// permutations; only Slack's HTTP edge is replaced here, never onboarding APIs.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding verification (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let origin: string;
    let cookies: Cookie[];
    let runtimeApp: import('@core/app/bootstrap/runtime-app.js').RuntimeApp;

    beforeEach(async () => {
      cookies = [];
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'verification_browser',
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
      settings.storage.postgres.schema = runtime.schemaName;
      saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
      const { createRuntimeApp } =
        await import('@core/app/bootstrap/runtime-app.js');
      runtimeApp = createRuntimeApp();
      api = await startTestControlServer({
        token: 'verification-browser-test',
        appId: 'default',
        scopes: ['memory:read'],
        runtimeApp,
      });
      vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
      web = await createServer({
        configFile: path.resolve('apps/web/vite.config.ts'),
        root: path.resolve('apps/web'),
        server: { host: '127.0.0.1', port, strictPort: true },
      });
      await web.listen();
      browser = await chromium.launch({ headless: true });
      nock.disableNetConnect();
      nock.enableNetConnect(/^(127\.0\.0\.1|localhost)(:\d+)?$/);
      installSlackFixtures();
    }, 60_000);

    afterEach(async () => {
      vi.useRealTimers();
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtimeApp?.queue.shutdown(0);
      await runtime?.cleanup();
      nock.cleanAll();
      nock.enableNetConnect();
      vi.unstubAllEnvs();
    }, 60_000);

    function installSlackFixtures() {
      const slack = nock('https://slack.com').persist();
      const auth = {
        ok: true,
        team: 'Verification workspace',
        team_id: 'TVERIFY',
        user_id: 'UBOT',
        bot_id: 'BVERIFY',
      };
      for (const method of ['get', 'post'] as const) {
        slack[method]('/api/auth.test').query(true).reply(200, auth, {
          'x-oauth-scopes':
            'app_mentions:read,channels:history,channels:read,channels:join,chat:write,groups:history,groups:read,im:history,im:read,im:write,mpim:history,mpim:read,reactions:read,reactions:write,users:read,files:read',
        });
        slack[method]('/api/apps.connections.open')
          .query(true)
          .reply(200, { ok: true, url: 'wss://slack.invalid/offline-fixture' });
        slack[method]('/api/conversations.list')
          .query(true)
          .reply(200, {
            ok: true,
            channels: [
              {
                id: CHANNEL,
                name: 'verification',
                is_member: true,
                is_private: false,
                is_channel: true,
              },
            ],
            response_metadata: { next_cursor: '' },
          });
        slack[method]('/api/conversations.members')
          .query(true)
          .reply(200, {
            ok: true,
            members: [APPROVER, REPLIER, 'UBOT'],
            response_metadata: { next_cursor: '' },
          });
        slack[method]('/api/conversations.info')
          .query(true)
          .reply(200, {
            ok: true,
            channel: {
              id: CHANNEL,
              name: 'verification',
              is_member: true,
              is_im: false,
            },
          });
        slack[method]('/api/users.info')
          .query(true)
          .reply(200, {
            ok: true,
            user: { id: APPROVER, real_name: 'Approver' },
          });
      }
    }

    async function signIn(page: Page) {
      page.setDefaultTimeout(10_000);
      if (cookies.length) await page.context().addCookies(cookies);
      else {
        const { createLocalAuthorizationUrl } =
          await import('@core/control/server/routes/browser-auth.js');
        await page.goto(
          await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
        );
        await expect
          .poll(async () =>
            (await page.context().cookies()).some(
              (cookie) => cookie.name === 'gantry_csrf',
            ),
          )
          .toBe(true);
        cookies = await page.context().cookies();
      }
      await page.goto(`${origin}/ui/onboarding`);
    }

    async function savedStatus(page: Page): Promise<OnboardingStatusResponse> {
      const response = await page.request.get(
        `${origin}/ui/api/onboarding/status`,
      );
      expect(response.ok()).toBe(true);
      return response.json();
    }

    async function createAssignedSetup(page: Page) {
      const status =
        await page.evaluate<OnboardingStatusResponse>(`(async () => {
      const { onboardingApi: api } = await import('/ui/src/features/onboarding/api.ts');
      const checked = await api.checkModel({ providerId: 'anthropic', authMode: 'api_key', modelAlias: 'sonnet', agentHarness: 'auto', credentialPayload: { apiKey: 'sk-ant-verification-browser-test' } }, { idempotencyKey: 'verification-model' });
      if (checked.status !== 'pass') throw new Error('Model configuration did not pass.');
      await api.setup({ name: 'Alex', jobTitle: 'Support', rolePrompt: 'Help the team.', providerId: 'anthropic', authMode: 'api_key', modelAlias: 'sonnet', agentHarness: 'auto' }, { idempotencyKey: 'verification-setup' });
      let saved = await api.status();
      await api.connectWorkspace({ expectedVersion: saved.setup.version, label: 'Verification workspace', botToken: 'xoxb-verification-offline', appToken: 'xapp-verification-offline' }, { idempotencyKey: 'verification-workspace' });
      saved = await api.status();
      await api.channels({ providerAccountId: saved.setup.providerAccountId });
      await api.assign({ expectedVersion: saved.setup.version, providerAccountId: saved.setup.providerAccountId, externalConversationId: '${CHANNEL}', approverExternalUserId: '${APPROVER}', replyAllowedExternalUserIds: ['${REPLIER}'] }, { idempotencyKey: 'verification-assignment' });
      return api.status();
    })()`);
      expect(status.step).toBe('verification');
      expect(status.setup?.conversationId).toBeTruthy();
      await page.reload();
      await page
        .getByRole('heading', { name: 'Say Hello', exact: true })
        .waitFor();
      return status;
    }

    async function clickForCode(page: Page, name: string) {
      const response = page.waitForResponse(
        (item) =>
          item.url().endsWith('/ui/api/onboarding/challenge') &&
          item.request().method() === 'POST',
      );
      await page.getByRole('button', { name, exact: true }).click();
      const result = await response;
      expect(result.ok()).toBe(true);
      const body = (await result.json()) as {
        challenge: string;
        verificationId: string;
        expiresAt: string;
      };
      expect(body.challenge).toMatch(/^GANTRY-[A-F0-9]{32}$/);
      expect(
        await page
          .getByRole('textbox', { name: 'Verification code', exact: true })
          .inputValue(),
      ).toBe(body.challenge);
      return { ...body, key: result.request().headers()['idempotency-key'] };
    }

    async function expectNoPersistedPlaintext(page: Page, code: string) {
      expect(JSON.stringify(await savedStatus(page))).not.toContain(code);
      expect(
        await page.evaluate(() =>
          JSON.stringify({
            local: { ...localStorage },
            session: { ...sessionStorage },
          }),
        ),
      ).not.toContain(code);
      const records = await runtime.service.pool.query(
        'SELECT challenge_hash FROM onboarding_verifications',
      );
      expect(JSON.stringify(records.rows)).not.toContain(code);
      const receipts = await runtime.service.pool.query(
        'SELECT result_json FROM onboarding_operations',
      );
      expect(JSON.stringify(receipts.rows)).not.toContain(code);
    }

    // Feed the existing live-admission/storage boundary as an offline Slack
    // transport would. The real verification service must discover the run.
    async function receiveSlackReply(
      status: OnboardingStatusResponse,
      code: string,
      id: string,
    ) {
      const setup = status.setup;
      if (!setup?.providerAccountId)
        throw new Error('Expected an assigned setup.');
      const account = setup.providerAccountId;
      const chat = `sl:${CHANNEL}`;
      const session = await runtime.ops.getAgentTurnContext({
        appId: 'default',
        agentFolder: setup.agentId.slice('agent:'.length),
        executionProviderId: 'anthropic:claude-agent-sdk',
        conversationJid: chat,
        providerAccountId: account,
        threadId: 'verification-thread',
        conversationKind: 'channel',
        hydrateMemory: false,
      });
      const admitted = await runtime.ops.storeMessageWithLiveAdmission(
        {
          id: `${id}-inbound`,
          chat_jid: chat,
          provider: 'slack',
          providerAccountId: account,
          thread_id: 'verification-thread',
          sender: REPLIER,
          sender_name: 'Reply person',
          content: `Here is the code ${code}`,
          timestamp: new Date().toISOString(),
        },
        {
          appId: 'default',
          agentId: setup.agentId,
          agentSessionId: session.agentSessionId,
          providerAccountId: account,
          sessionCommand: true,
        },
      );
      if (!admitted || admitted.outcome === 'overloaded')
        throw new Error('Slack input was not admitted.');
      const runId = await runtime.ops.createSessionAgentRun({
        agentSessionId: session.agentSessionId,
        executionProviderId: 'anthropic:claude-agent-sdk',
        cause: 'message',
      });
      if (!runId) throw new Error('Expected a correlated runtime run.');
      const consumed = await runtime.repositories.liveTurns.takeInput({
        scope: {
          appId: 'default',
          agentId: setup.agentId,
          providerAccountId: account,
          conversationId: chat,
          threadId: 'verification-thread',
        },
        consumedBy: `turn:${runId}`,
        limit: 10,
      });
      expect(consumed).toHaveLength(1);
      const now = new Date().toISOString();
      await runtime.ops.storeMessage({
        id: `${id}-outbound`,
        chat_jid: chat,
        provider: 'slack',
        providerAccountId: account,
        thread_id: 'verification-thread',
        sender: 'gantry',
        sender_name: 'Alex',
        content: 'Hello! I am ready to help.',
        timestamp: now,
        is_bot_message: true,
        runId,
        delivery_status: 'sent',
        delivered_at: now,
      });
      await runtime.ops.completeSessionAgentRun({ runId, status: 'completed' });
      return runId;
    }

    it('opens the Console only after a Slack reply and runtime update, preserving lost-code and satisfied retry progress', async () => {
      const visual = await createOnboardingVisualPage(browser, origin, {
        viewport: ONBOARDING_VISUAL_VIEWPORTS.desktop,
        theme: 'light',
        motion: 'none',
      });
      const { page } = visual;
      try {
        await signIn(page);
        const assigned = await createAssignedSetup(page);
        // Direct Console access keeps its existing browser-local reminder.
        await page.goto(`${origin}/ui/overview`);
        const reminder = page.getByRole('region', {
          name: 'Finish employee setup',
          exact: true,
        });
        await reminder
          .getByRole('link', { name: 'Resume setup', exact: true })
          .waitFor();
        await reminder
          .getByRole('button', { name: 'Dismiss setup reminder', exact: true })
          .click();
        await page.reload();
        await reminder.waitFor({ state: 'hidden' });
        await page.goto(`${origin}/ui/onboarding`);
        await page
          .getByRole('heading', { name: 'Say Hello', exact: true })
          .waitFor();
        const original = await clickForCode(page, 'Create verification code');
        await expectNoPersistedPlaintext(page, original.challenge);
        expect(
          await page
            .getByRole('button', { name: 'Open Console', exact: true })
            .isEnabled(),
        ).toBe(false);
        await page
          .getByRole('button', { name: 'Check for reply', exact: true })
          .click();
        expect((await savedStatus(page)).verification?.status).toBe('pending');

        let creationRequests = 0;
        const record = (request: import('playwright-core').Request) => {
          if (
            request.method() === 'POST' &&
            request.url().endsWith('/onboarding/challenge')
          )
            creationRequests += 1;
        };
        page.on('request', record);
        await page.reload();
        await page
          .getByRole('button', { name: 'Show code again', exact: true })
          .waitFor();
        expect(creationRequests).toBe(0);
        expect(
          await page
            .getByRole('textbox', { name: 'Verification code', exact: true })
            .count(),
        ).toBe(0);
        expect((await savedStatus(page)).verification?.id).toBe(
          original.verificationId,
        );
        if (isBaselinePlatform)
          await assertOnboardingVisualBaseline(visual, {
            screen: 'verification',
            name: 'code-lost',
          });
        const replacement = await clickForCode(page, 'Show code again');
        page.off('request', record);
        expect(replacement.key).not.toBe(original.key);
        expect(replacement.verificationId).not.toBe(original.verificationId);
        expect(replacement.challenge).not.toBe(original.challenge);
        await expectNoPersistedPlaintext(page, replacement.challenge);
        const old = await page.request.get(
          `${origin}/ui/api/onboarding/verification?verificationId=${original.verificationId}`,
        );
        expect(await old.json()).toMatchObject({ status: 'invalidated' });
        expect((await savedStatus(page)).setup).toEqual(assigned.setup);

        const runId = await receiveSlackReply(
          assigned,
          replacement.challenge,
          'verification',
        );
        await page
          .getByRole('button', { name: 'Check for reply', exact: true })
          .click();
        // A real local projection write fails, then recovers; no service result
        // or verification status is mocked. Keep the saved file for the retry.
        const settingsFile = path.join(
          process.env.GANTRY_HOME!,
          'settings.yaml',
        );
        const savedFile = `${settingsFile}.verification-test`;
        await rename(settingsFile, savedFile);
        await mkdir(settingsFile);
        try {
          await page
            .getByRole('button', { name: 'Apply runtime update', exact: true })
            .click();
          await page
            .getByRole('alert')
            .filter({ hasText: 'runtime update failed' })
            .waitFor();
        } finally {
          await rmdir(settingsFile);
          await rename(savedFile, settingsFile);
        }
        expect((await savedStatus(page)).verification).toMatchObject({
          id: replacement.verificationId,
          status: 'satisfied',
          projectionStatus: 'failed',
        });
        expect(
          await page
            .getByRole('button', { name: 'Open Console', exact: true })
            .isEnabled(),
        ).toBe(false);
        await page.reload();
        const retry = page.getByRole('button', {
          name: 'Retry runtime update',
          exact: true,
        });
        await retry.waitFor();
        expect((await savedStatus(page)).verification?.id).toBe(
          replacement.verificationId,
        );
        expect(
          await page
            .getByRole('button', { name: 'Show code again', exact: true })
            .count(),
        ).toBe(0);
        if (isBaselinePlatform)
          await assertOnboardingVisualBaseline(visual, {
            screen: 'verification',
            name: 'runtime-failed',
          });
        await retry.focus();
        expect(
          await retry.evaluate((element) => element === document.activeElement),
        ).toBe(true);
        await page.keyboard.press('Enter');
        const open = page.getByRole('link', {
          name: 'Open Console',
          exact: true,
        });
        await open.waitFor();
        expect(await open.getAttribute('href')).toBe('/ui/');
        const completed = await savedStatus(page);
        expect(completed).toMatchObject({
          step: 'complete',
          setup: {
            id: assigned.setup?.id,
            version: assigned.setup?.version,
            completedAt: expect.any(String),
          },
          verification: {
            id: replacement.verificationId,
            status: 'completed',
            projectionStatus: 'applied',
          },
        });
        const evidence = await runtime.service.pool.query(
          'SELECT run_id, inbound_message_id, outbound_message_id FROM onboarding_verifications WHERE id = $1',
          [replacement.verificationId],
        );
        expect(evidence.rows[0]).toMatchObject({
          run_id: runId,
          inbound_message_id: expect.any(String),
          outbound_message_id: expect.any(String),
        });
        if (isBaselinePlatform)
          await assertOnboardingVisualBaseline(visual, {
            screen: 'verification',
            name: 'completed',
          });
        await open.click();
        await page.waitForURL((url) => url.pathname !== '/ui/onboarding');
        await page
          .getByRole('region', { name: 'Finish employee setup', exact: true })
          .waitFor({ state: 'hidden' });
        expect(visual.blockedRequests).toEqual([]);
      } finally {
        await visual.context.close();
      }
    }, 90_000);

    it('shows expiry recovery without opening the Console or recreating the employee', async () => {
      const page = await browser.newPage();
      try {
        await signIn(page);
        const assigned = await createAssignedSetup(page);
        const issued = await clickForCode(page, 'Create verification code');
        // Only Date is advanced; browser, network and server timers remain real.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(Date.parse(issued.expiresAt) + 1));
        await page.reload();
        await page
          .getByRole('heading', {
            name: 'This code is no longer active',
            exact: true,
          })
          .waitFor();
        expect(
          await page
            .getByRole('button', { name: 'Open Console', exact: true })
            .isEnabled(),
        ).toBe(false);
        await page
          .getByRole('button', { name: 'Show code again', exact: true })
          .waitFor();
        expect((await savedStatus(page)).setup).toEqual(assigned.setup);
      } finally {
        vi.useRealTimers();
        await page.close();
      }
    }, 60_000);

    it('matches the verification contract in every viewport, theme and motion preference', async ({
      skip,
    }) => {
      skip(
        !isBaselinePlatform,
        'Exact PNG baselines use the nightly Ubuntu x86-64 Chromium platform.',
      );
      const seed = await browser.newPage();
      await signIn(seed);
      await createAssignedSetup(seed);
      await seed.close();
      for (const viewport of Object.values(ONBOARDING_VISUAL_VIEWPORTS)) {
        for (const theme of ONBOARDING_VISUAL_THEMES) {
          for (const motion of ONBOARDING_VISUAL_MOTIONS) {
            const visual = await createOnboardingVisualPage(browser, origin, {
              viewport,
              theme,
              motion,
            });
            try {
              await signIn(visual.page);
              await visual.page
                .getByRole('heading', { name: 'Say Hello', exact: true })
                .waitFor();
              await assertOnboardingVisualBaseline(visual, {
                screen: 'verification',
                name: 'ready',
              });
              expect(
                await visual.page.evaluate(
                  () => document.documentElement.scrollWidth <= innerWidth,
                ),
              ).toBe(true);
              const create = visual.page.getByRole('button', {
                name: 'Create verification code',
                exact: true,
              });
              await create.focus();
              expect(
                await create.evaluate(
                  (element) => element === document.activeElement,
                ),
              ).toBe(true);
              expect(
                await create.evaluate(
                  (element) => getComputedStyle(element).boxShadow,
                ),
              ).not.toBe('none');
            } finally {
              await visual.context.close();
            }
          }
        }
      }
    }, 240_000);
  },
);
