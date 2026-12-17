import { randomBytes } from 'node:crypto';
import { mkdir, rmdir } from 'node:fs/promises';
import path from 'node:path';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import nock from 'nock';
import {
  chromium,
  type Browser,
  type Cookie,
  type Page,
  type Locator,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import { CURRENT_SETTINGS_READER_VERSION } from '@core/config/settings/settings-import-service.js';
import {
  settingsFromRevisionDocument,
  settingsToRevisionDocument,
} from '@core/config/settings/settings-revision-document.js';
import type { AppId } from '@core/domain/app/app.js';
import type { Conversation } from '@core/domain/conversation/conversation.js';
import type { ProviderAccountId } from '@core/domain/provider/provider.js';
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
import { createVerificationRuntimeProof } from './support/onboarding-verification-runtime.js';
import {
  assertOnboardingVisualBaseline,
  createOnboardingVisualPage,
  ONBOARDING_VISUAL_MOTIONS,
  ONBOARDING_VISUAL_THEMES,
  ONBOARDING_VISUAL_VIEWPORTS,
} from './support/onboarding-visual.js';

const APP = 'default' as AppId;
const ACCOUNT = 'verification-slack' as ProviderAccountId;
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
    let runtimeProof:
      | Awaited<ReturnType<typeof createVerificationRuntimeProof>>
      | undefined;
    let runtimeApp: import('@core/app/bootstrap/runtime-app.js').RuntimeApp;

    beforeEach(async () => {
      runtimeProof = undefined;
      cookies = [];
      vi.stubEnv('VERIFICATION_SLACK_BOT_TOKEN', 'xoxb-verification-offline');
      vi.stubEnv('VERIFICATION_SLACK_APP_TOKEN', 'xapp-verification-offline');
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
      browser = await chromium.launch({
        headless: true,
        // Rasterize the whole frame so rounded borders do not reuse partial tiles.
        args: ['--disable-gpu', '--disable-partial-raster'],
      });
      nock.disableNetConnect();
      nock.enableNetConnect(/^(127\.0\.0\.1|localhost)(:\d+)?$/);
      installSlackFixtures();
    }, 60_000);

    afterEach(async () => {
      vi.useRealTimers();
      const cleanup = await Promise.allSettled([
        runtimeProof?.close(),
        browser?.close(),
        web?.close(),
        api?.close(),
        runtimeApp?.queue.shutdown(0),
      ]);
      try {
        await runtime?.cleanup();
      } finally {
        nock.cleanAll();
        nock.enableNetConnect();
        vi.unstubAllEnvs();
      }
      const failed = cleanup.find((result) => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
    }, 60_000);

    function installSlackFixtures() {
      const slack = nock('https://slack.com').persist();
      for (const method of ['get', 'post'] as const) {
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
        // A previous session's CSRF cookie must not satisfy the exchange wait.
        await page.context().clearCookies();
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
      await page.evaluate(`(async () => {
        const { onboardingApi: api } = await import('/ui/src/features/onboarding/api.ts');
        const checked = await api.checkModel({ providerId: 'anthropic', authMode: 'api_key', modelAlias: 'sonnet', agentHarness: 'auto', credentialPayload: { apiKey: 'sk-ant-verification-browser-test' } }, { idempotencyKey: 'verification-model' });
        if (checked.status !== 'pass') throw new Error('Model configuration did not pass.');
        await api.setup({ name: 'Alex', jobTitle: 'Support', rolePrompt: 'Help the team.', providerId: 'anthropic', authMode: 'api_key', modelAlias: 'sonnet', agentHarness: 'auto' }, { idempotencyKey: 'verification-setup' });
      })()`);
      // B7 owns workspace connection/discovery. Seed only those prerequisites;
      // employee creation, B9 assignment and all B11 verification remain real.
      const setups = new PostgresOnboardingSetupRepository(runtime.service.db);
      const setup = await setups.getByAppId(APP);
      const revision =
        await runtime.repositories.settingsRevisions.getLatestSettingsRevision(
          APP,
        );
      if (!setup || !revision) throw new Error('Expected a saved employee.');
      const desired = settingsFromRevisionDocument(revision.settingsDocument);
      desired.providers.slack.enabled = true;
      desired.providerAccounts[ACCOUNT] = {
        agentId: setup.agentId.slice('agent:'.length),
        provider: 'slack',
        label: 'Verification workspace',
        runtimeSecretRefs: {
          bot_token: 'env:VERIFICATION_SLACK_BOT_TOKEN',
          app_token: 'env:VERIFICATION_SLACK_APP_TOKEN',
        },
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
      const now = new Date().toISOString();
      await runtime.repositories.conversations.saveConversation({
        id: `conversation:${ACCOUNT}:sl:${CHANNEL}` as Conversation['id'],
        appId: APP,
        providerAccountId: ACCOUNT,
        externalRef: { kind: 'conversation', value: CHANNEL },
        kind: 'channel',
        title: 'verification',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      await setups.updateChoices({
        appId: APP,
        setupId: setup.id,
        expectedVersion: setup.version,
        choices: {
          ...setup,
          providerAccountId: ACCOUNT,
          workspaceChoiceFingerprint: 'checked-workspace',
          workspaceVersion: 1,
        },
        now,
      });
      const status =
        await page.evaluate<OnboardingStatusResponse>(`(async () => {
        const { onboardingApi: api } = await import('/ui/src/features/onboarding/api.ts');
        const saved = await api.status();
        await api.assign({ expectedVersion: saved.setup.version, providerAccountId: saved.setup.providerAccountId, channels: [{ externalConversationId: '${CHANNEL}', approverExternalUserId: '${APPROVER}', replyAllowedExternalUserIds: ['${APPROVER}', '${REPLIER}'] }] }, { idempotencyKey: 'verification-assignment' });
        return api.status();
      })()`);
      expect(status.step).toBe('verification');
      expect(status.setup?.conversationId).toBeTruthy();
      return status;
    }

    const challengeUrl = '**/ui/api/onboarding/challenge';
    const projectUrl = '**/ui/api/onboarding/verification/project';
    const retryLabel = 'Retry with a new challenge';
    const consoleLabel = 'Open the console';
    const waiting = 'Waiting for your Slack message';
    const failed = 'The verification run failed';
    const button = (page: Page, name: string) =>
      page.getByRole('button', { name, exact: true });
    const ping = (page: Page) => page.locator('.onboarding-ping code');

    async function waitStatus(page: Page, label: string) {
      const line = page
        .getByRole('status')
        .and(page.getByText(label, { exact: true }));
      await line.waitFor();
      return line;
    }

    async function currentCheck(page: Page) {
      const response = await page.request.get(
        `${origin}/ui/api/onboarding/verification`,
      );
      expect(response.ok()).toBe(true);
      return response.json();
    }

    // A visit now creates the message automatically. Only recovery needs a click.
    async function prepareMessage(page: Page, retry = false) {
      const response = page.waitForResponse(challengeUrl);
      if (retry) await button(page, retryLabel).click();
      else await page.reload();
      await page
        .getByRole('heading', { name: 'Ping Alex', exact: true })
        .waitFor();
      const result = await response;
      expect(result.ok()).toBe(true);
      const body = (await result.json()) as {
        challenge: string;
        verificationId: string;
        expiresAt: string;
      };
      expect(body.challenge).toMatch(/^GANTRY-[A-F0-9]{32}$/);
      await waitStatus(page, waiting);
      const text = await ping(page).innerText();
      expect(text).toBe(`@Alex are you there? · ${body.challenge}`);
      return { ...body, text };
    }

    async function expectNoPersistedPlaintext(page: Page, code: string) {
      expect(JSON.stringify(await savedStatus(page)).includes(code)).toBe(
        false,
      );
      const browserStorage = await page.evaluate(() =>
        JSON.stringify({
          url: location.href,
          local: { ...localStorage },
          session: { ...sessionStorage },
        }),
      );
      expect(browserStorage.includes(code)).toBe(false);
      const records = await runtime.service.pool.query(
        'SELECT challenge_hash FROM onboarding_verifications',
      );
      expect(JSON.stringify(records.rows).includes(code)).toBe(false);
      const receipts = await runtime.service.pool.query(
        'SELECT result_json FROM onboarding_operations',
      );
      expect(JSON.stringify(receipts.rows).includes(code)).toBe(false);
    }

    async function failRuntimeProjection(
      page: Page,
      start: () => Promise<unknown>,
    ) {
      // Block the atomic write without blocking browser authentication's reads.
      vi.useFakeTimers({ toFake: ['Date'] });
      const blocked = path.join(
        process.env.GANTRY_HOME!,
        `.settings.yaml.${process.pid}.${Date.now()}.tmp`,
      );
      await mkdir(blocked);
      try {
        const response = page.waitForResponse(
          (item) =>
            item.url().endsWith('/onboarding/verification/project') &&
            item.request().method() === 'POST',
        );
        await start();
        const { error } = await (await response).json();
        await waitStatus(page, failed);
        expect(error.code).toBe('RUNTIME_PROJECTION_FAILED');
        expect(error.message).toContain('Please retry');
        await page
          .getByRole('alert')
          .filter({ hasText: error.message })
          .waitFor();
        await page
          .getByRole('button', { name: 'Retry runtime update', exact: true })
          .waitFor();
      } finally {
        await rmdir(blocked);
        vi.useRealTimers();
      }
    }

    async function sendAndPause(
      page: Page,
      text: string,
      whilePaused: () => Promise<void>,
    ) {
      runtimeProof = await createVerificationRuntimeProof(runtime, {
        appId: APP,
        providerAccountId: ACCOUNT,
      });
      await runtimeProof.refresh();
      const release = runtimeProof.pauseReply();
      const processing = runtimeProof.send({
        channelId: CHANNEL,
        sender: APPROVER,
        text,
      });
      try {
        await expect
          .poll(async () => (await currentCheck(page)).status, {
            timeout: 15000,
          })
          .toBe('inbound_received');
        await whilePaused();
      } finally {
        release();
        await processing;
      }
      await expect
        .poll(async () => (await currentCheck(page)).status)
        .toMatch(/^(satisfied|completed)$/);
    }

    async function replyEvidence(status: OnboardingStatusResponse) {
      if (!runtimeProof || !status.setup)
        throw new Error('Expected a verification reply.');
      expect(
        runtimeProof.replies.some((reply) =>
          reply.text.includes('Verification answer'),
        ),
      ).toBe(true);
      const { rows } = await runtime.service.pool.query<{ run_id: string }>(
        `SELECT run_id FROM messages WHERE app_id = $1 AND provider_account_id = $2
         AND conversation_id = $3 AND direction = 'outbound' AND delivery_status = 'sent'`,
        [APP, ACCOUNT, status.setup.conversationId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].run_id).toBeTruthy();
      return rows[0].run_id;
    }

    it('finishes setup by itself after the Slack reply and opens the console only at Ready', async () => {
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
          .getByRole('heading', { name: 'Ping Alex', exact: true })
          .waitFor();
        await waitStatus(page, waiting);
        const verificationId = (await currentCheck(page)).id;
        expect(await button(page, consoleLabel).isDisabled()).toBe(true);
        await sendAndPause(page, await ping(page).innerText(), async () => {
          await waitStatus(page, 'Message received');
          expect(await button(page, consoleLabel).isDisabled()).toBe(true);
          // Leave before satisfaction so the next visit owns the automatic update.
          await page.goto(`${origin}/ui/overview`);
        });
        expect(await currentCheck(page)).toMatchObject({
          status: 'satisfied',
          projectionStatus: 'pending',
        });
        const runId = await replyEvidence(assigned);
        const keys: string[] = [];
        page.on('request', (request) => {
          if (
            request.url().endsWith('/verification/project') &&
            request.method() === 'POST'
          )
            keys.push(request.headers()['idempotency-key']);
        });
        await page.route(projectUrl, (route) => route.abort('failed'));
        cookies = [];
        await signIn(page);
        await waitStatus(page, failed);
        await page
          .getByRole('alert')
          .filter({
            hasText: 'Gantry could not finish setup. Retry runtime update.',
          })
          .waitFor();
        const retry = button(page, 'Retry runtime update');
        await expect.poll(() => retry.isEnabled()).toBe(true);
        expect(await button(page, consoleLabel).isDisabled()).toBe(true);
        expect((await currentCheck(page)).projectionStatus).toBe('pending');
        await page.unroute(projectUrl);
        await failRuntimeProjection(page, () => retry.click());
        expect(keys[0]).toBeTruthy();
        expect(keys).toEqual([keys[0], keys[0]]);
        expect((await savedStatus(page)).verification).toMatchObject({
          id: verificationId,
          status: 'satisfied',
          projectionStatus: 'failed',
        });
        expect(await button(page, consoleLabel).isDisabled()).toBe(true);
        await expect.poll(() => retry.isEnabled()).toBe(true);
        await retry.focus();
        await page.keyboard.press('Enter');
        await waitStatus(page, 'Ready');
        expect(keys).toEqual([keys[0], keys[0], keys[0]]);
        const open = page.getByRole('link', {
          name: consoleLabel,
          exact: true,
        });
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
            id: verificationId,
            status: 'completed',
            projectionStatus: 'applied',
          },
        });
        const evidence = await runtime.service.pool.query(
          'SELECT run_id, inbound_message_id, outbound_message_id FROM onboarding_verifications WHERE id = $1',
          [verificationId],
        );
        expect(evidence.rows[0]).toMatchObject({
          run_id: runId,
          inbound_message_id: expect.any(String),
          outbound_message_id: expect.any(String),
        });
        await open.click();
        await page.waitForURL(`${origin}/ui/overview`);
        await page
          .getByRole('region', { name: 'Finish employee setup', exact: true })
          .waitFor({ state: 'hidden' });
        expect(visual.blockedRequests).toEqual([]);
      } finally {
        await visual.context.close();
      }
    }, 90_000);

    it('prepares the Slack message on arrival, copies it and makes a fresh one when needed', async () => {
      const visual = await createOnboardingVisualPage(browser, origin, {
        viewport: ONBOARDING_VISUAL_VIEWPORTS.phone,
        theme: 'dark',
        motion: 'saved',
      });
      const { page, context } = visual;
      try {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
          origin,
        });
        await signIn(page);
        const assigned = await createAssignedSetup(page);
        const requests: import('playwright-core').Request[] = [];
        page.on('request', (request) => {
          if (
            request.url().endsWith('/onboarding/challenge') &&
            request.method() === 'POST'
          )
            requests.push(request);
        });
        const first = await prepareMessage(page);
        expect(requests).toHaveLength(1);
        expect(requests[0].postDataJSON()).toMatchObject({ reissue: true });
        await button(page, 'Copy').click();
        await button(page, 'Copied').waitFor();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
          first.text,
        );
        await expectNoPersistedPlaintext(page, first.challenge);
        const second = await prepareMessage(page);
        expect(requests).toHaveLength(2);
        expect(second.challenge).not.toBe(first.challenge);
        const old = await page.request.get(
          `${origin}/ui/api/onboarding/verification?verificationId=${first.verificationId}`,
        );
        expect(await old.json()).toMatchObject({ status: 'invalidated' });

        // The server committed, but this tab lost the single-use plaintext.
        await page.route(challengeUrl, async (route) => {
          expect((await route.fetch()).ok()).toBe(true);
          await route.abort('failed');
        });
        await page.reload();
        const alert = page.getByRole('alert').filter({
          hasText:
            'Gantry could not prepare your Slack message. Retry with a new challenge.',
        });
        await alert.waitFor();
        await expectReadableText(alert);
        await button(page, retryLabel).waitFor();
        expect(await button(page, 'Copy').count()).toBe(0);
        const lost = (await savedStatus(page)).verification!;
        expect(lost.id).not.toBe(second.verificationId);
        await page.unroute(challengeUrl);
        const issued = await prepareMessage(page, true);
        expect(issued.verificationId).not.toBe(lost.id);
        expect((await savedStatus(page)).verification?.id).toBe(
          issued.verificationId,
        );
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.parse(issued.expiresAt) + 1);
        await waitStatus(page, 'This challenge expired');
        expect(await button(page, consoleLabel).isDisabled()).toBe(true);
        // Challenges last 15 minutes, but writes require a sign-in within 10.
        cookies = [];
        await signIn(page);
        await waitStatus(page, 'This challenge expired');
        const replacement = await prepareMessage(page, true);
        expect(replacement.challenge).not.toBe(issued.challenge);
        await expectNoPersistedPlaintext(page, replacement.challenge);
        expect((await savedStatus(page)).setup).toEqual(assigned.setup);
        vi.useRealTimers();
        // Reissue at real time so Slack's event follows the verification.
        const stale = await context.newPage();
        await signIn(stale);
        await waitStatus(stale, waiting);
        const latest = await prepareMessage(page);
        await waitStatus(stale, 'A newer challenge replaced this one');
        const keys = requests.map(
          (request) => request.headers()['idempotency-key'],
        );
        expect(keys.every(Boolean)).toBe(true);
        expect(new Set(keys).size).toBe(6);
        await sendAndPause(page, latest.text, async () => {
          await page.reload();
          await waitStatus(page, 'Message received');
          expect(await page.locator('.onboarding-ping').count()).toBe(0);
          expect(requests).toHaveLength(6);
          // A retry in the replaced tab must join this delivery, never cancel it.
          await button(stale, retryLabel).click();
          await expect.poll(() => button(stale, 'Back').isEnabled()).toBe(true);
          expect(await currentCheck(page)).toMatchObject({
            id: latest.verificationId,
            status: 'inbound_received',
          });
          await waitStatus(stale, 'Message received');
          expect(await ping(stale).count()).toBe(0);
          await page.goto(`${origin}/ui/overview`);
        });
        await waitStatus(stale, 'Ready');
        expect(visual.blockedRequests).toEqual([]);
      } finally {
        vi.useRealTimers();
        await context.close();
      }
    }, 90_000);

    async function captureReview(page: Page, state: 'waiting' | 'ready') {
      for (const theme of ONBOARDING_VISUAL_THEMES) {
        await page.emulateMedia({
          colorScheme: theme,
          reducedMotion: 'reduce',
        });
        await page.locator(`html[data-theme="${theme}"]`).waitFor();
        for (const viewport of [
          { width: 1440, height: 900 },
          ONBOARDING_VISUAL_VIEWPORTS.phone,
        ]) {
          await page.setViewportSize(viewport);
          await page.screenshot({
            path: `.forge/screens/say-hello-${state}-${theme}-${viewport.width}.png`,
            fullPage: true,
            animations: 'disabled',
          });
        }
      }
    }

    async function maskCode(page: Page) {
      // Random glyphs can overhang Playwright's mask by a fraction of a pixel.
      await page.addStyleTag({
        content: '.onboarding-ping code { color: transparent !important }',
      });
      return [ping(page)];
    }

    async function expectFocus(control: Locator) {
      const outline = await control.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          focused: element === document.activeElement,
          style: style.outlineStyle,
          width: parseFloat(style.outlineWidth),
          offset: parseFloat(style.outlineOffset),
        };
      });
      expect(outline.focused).toBe(true);
      expect(outline.style).not.toBe('none');
      expect(outline.width).toBeGreaterThanOrEqual(2);
      expect(outline.offset).toBeGreaterThanOrEqual(2);
    }

    it('keeps verification controls visibly focused from the keyboard', async ({
      skip,
    }) => {
      skip(
        !isBaselinePlatform,
        'Focus PNG baselines use nightly Ubuntu x86-64 Chromium.',
      );
      const seed = await browser.newPage();
      try {
        await signIn(seed);
        await createAssignedSetup(seed);
        for (const viewport of Object.values(ONBOARDING_VISUAL_VIEWPORTS)) {
          for (const theme of ONBOARDING_VISUAL_THEMES) {
            const visual = await createOnboardingVisualPage(browser, origin, {
              viewport,
              theme,
              motion: 'none',
            });
            const { page } = visual;
            try {
              await signIn(page);
              await waitStatus(page, waiting);
              const back = button(page, 'Back');
              await expect.poll(() => back.isEnabled()).toBe(true);
              await back.focus();
              await page.keyboard.press('Shift+Tab');
              await expectFocus(button(page, 'Copy'));
              await page.mouse.move(0, 0);
              await assertOnboardingVisualBaseline(visual, {
                screen: 'verification',
                name: 'keyboard-focus',
                fullPage: viewport.width < 768,
                mask: await maskCode(page),
              });
              await page.keyboard.press('Tab');
              await expectFocus(back);
              expect(visual.blockedRequests).toEqual([]);
            } finally {
              await visual.context.close();
            }
          }
        }
        const issued = await prepareMessage(seed);
        const other = await browser.newPage();
        try {
          await signIn(other);
          await waitStatus(other, waiting);
          await waitStatus(seed, 'A newer challenge replaced this one');
        } finally {
          await other.close();
        }
        const back = button(seed, 'Back');
        await back.focus();
        await seed.keyboard.press('Shift+Tab');
        await expectFocus(button(seed, retryLabel));
        const next = await prepareMessage(seed, true);
        expect(next.challenge).not.toBe(issued.challenge);
        await captureReview(seed, 'waiting');
        await sendAndPause(seed, next.text, async () => {
          await waitStatus(seed, 'Message received');
        });
        await waitStatus(seed, 'Ready');
        expect(await ping(seed).innerText()).toBe(next.text);
        await captureReview(seed, 'ready');
        await back.focus();
        await seed.keyboard.press('Tab');
        await expectFocus(seed.getByRole('link', { name: consoleLabel }));
        await checkScreen(seed, {
          name: 'onboarding-verification',
          path: seed.url(),
          phone: true,
        });
      } finally {
        await seed.close();
      }
    }, 180_000);

    it('matches the Say Hello design in every viewport, theme and motion preference', async ({
      skip,
    }) => {
      skip(
        !isBaselinePlatform,
        'Exact PNG baselines use the nightly Ubuntu x86-64 Chromium platform.',
      );
      const seed = await browser.newPage();
      try {
        await signIn(seed);
        const assigned = await createAssignedSetup(seed);
        async function captureMatrix(name: string, label: string) {
          for (const theme of ONBOARDING_VISUAL_THEMES) {
            for (const motion of ONBOARDING_VISUAL_MOTIONS) {
              const visual = await createOnboardingVisualPage(browser, origin, {
                viewport: ONBOARDING_VISUAL_VIEWPORTS.wide,
                theme,
                motion,
              });
              const { page } = visual;
              try {
                // Listen before navigation. The entrance can end before the first poll.
                await page.addInitScript(() => {
                  document.addEventListener('animationstart', (event) => {
                    if (
                      event.animationName === 'onboarding-rise' &&
                      event.target instanceof Element &&
                      event.target.matches('.verification-step')
                    )
                      document.documentElement.dataset.sawEntrance = 'yes';
                  });
                });
                await signIn(page);
                const mask = await maskCode(page);
                for (const viewport of Object.values(
                  ONBOARDING_VISUAL_VIEWPORTS,
                )) {
                  await page.setViewportSize(viewport);
                  // Undo the previous capture's freeze before inspecting live motion.
                  await page
                    .locator('style[data-onboarding-visual-freeze]')
                    .evaluateAll((styles) =>
                      styles.forEach((style) => style.remove()),
                    );
                  const line = await waitStatus(page, label);
                  await expect
                    .poll(() => button(page, 'Back').isEnabled())
                    .toBe(true);
                  await expectReadableText(line);
                  expect(
                    await page.evaluate(
                      () => document.documentElement.scrollWidth <= innerWidth,
                    ),
                  ).toBe(true);
                  const running = () =>
                    page.evaluate(() =>
                      document
                        .getAnimations()
                        .filter((a) => a.playState === 'running')
                        .map((a) =>
                          a instanceof CSSAnimation ? a.animationName : 'other',
                        ),
                    );
                  if (motion !== 'none') await expect.poll(running).toEqual([]);
                  else if (name !== 'ready')
                    expect(await running()).toContain('onboarding-sweep');
                  if (name === 'ready')
                    expect(
                      await page.locator('.onboarding-sweep').count(),
                    ).toBe(0);
                  const entrance = page.locator('html[data-saw-entrance]');
                  if (motion === 'none') await entrance.waitFor();
                  else {
                    expect(await entrance.count()).toBe(0);
                    if (name === 'ready') {
                      const link = page.getByRole('link', {
                        name: consoleLabel,
                      });
                      await link.hover();
                      const before = await link.boundingBox();
                      await page.mouse.down();
                      expect(
                        await link.evaluate((el) => el.matches(':active')),
                      ).toBe(true);
                      expect(await link.boundingBox()).toEqual(before);
                      await page.mouse.move(0, 0);
                      await page.mouse.up();
                    }
                  }
                  await page.mouse.move(0, 0);
                  await assertOnboardingVisualBaseline(
                    { ...visual, viewport },
                    {
                      screen: 'verification',
                      name,
                      fullPage: viewport.width < 768,
                      mask,
                    },
                  );
                  expect(visual.blockedRequests).toEqual([]);
                }
              } finally {
                await visual.context.close();
              }
            }
          }
        }
        await captureMatrix('waiting', waiting);
        const issued = await currentCheck(seed);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.parse(issued.expiresAt) + 1);
        await captureMatrix('expired', 'This challenge expired');
        // Expiry is computed on read. Restore real time before issuing the
        // message that will be matched against Slack's event timestamp.
        vi.useRealTimers();
        const replacement = await prepareMessage(seed);
        await sendAndPause(seed, replacement.text, async () => {
          await seed.goto(`${origin}/ui/overview`);
          await captureMatrix('received', 'Message received');
        });
        expect((await currentCheck(seed)).status).toBe('satisfied');
        await failRuntimeProjection(seed, () =>
          seed.goto(`${origin}/ui/onboarding`),
        );
        await captureMatrix('runtime-failed', failed);
        await button(seed, 'Retry runtime update').click();
        await waitStatus(seed, 'Ready');
        await captureMatrix('ready', 'Ready');
        expect((await savedStatus(seed)).setup?.id).toBe(assigned.setup?.id);
      } finally {
        vi.useRealTimers();
        await seed.close();
      }
    }, 1_200_000);
  },
);

async function expectReadableText(locator: Locator) {
  const ratio = await locator.evaluate((element) => {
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
    throw new Error('Expected an opaque background.');
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
}
