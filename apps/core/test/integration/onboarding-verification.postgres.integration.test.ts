import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { handleBrowserOnboardingRoutes } from '@core/control/server/routes/browser-onboarding.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import { PostgresOnboardingAssignmentStore } from '@core/adapters/storage/postgres/repositories/onboarding/assignment-store.postgres.js';
import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { PostgresOnboardingSetupStore } from '@core/adapters/storage/postgres/repositories/onboarding/setup-store.postgres.js';
import { PostgresOnboardingVerificationStore } from '@core/adapters/storage/postgres/repositories/onboarding/verification-store.postgres.js';
import { PostgresSettingsRevisionRepository } from '@core/adapters/storage/postgres/repositories/settings-revision-repository.postgres.js';
import { OnboardingAssignmentService } from '@core/application/onboarding/assignment-service.js';
import { OnboardingSetupService } from '@core/application/onboarding/setup-service.js';
import { OnboardingVerificationService } from '@core/application/onboarding/verification-service.js';
import { editOnboardingAssignmentSettings } from '@core/config/settings/onboarding-assignment-settings.js';
import { allowsOnboardingVerificationReply } from '@core/config/settings/onboarding-verification-policy.js';
import { parseRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import {
  applySettingsRevisionWithMcpFenceRecovery,
  CURRENT_SETTINGS_READER_VERSION,
} from '@core/config/settings/settings-import-service.js';
import {
  settingsFromRevisionDocument,
  settingsToRevisionDocument,
} from '@core/config/settings/settings-revision-document.js';
import type { OnboardingSetup } from '@core/domain/onboarding/types.js';
import type { Conversation } from '@core/domain/conversation/conversation.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const APP = 'default' as never;
const ACCOUNT = 'verification-slack';
const EXTERNAL_CONVERSATION = 'CVERIFY123';
const CHAT_JID = `sl:${EXTERNAL_CONVERSATION}`;
const VERIFY_THREAD = 'onboarding-verification';
const REPLY_USER = 'UREPLIER';
const APPROVER_USER = 'UAPPROVER';

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding verification (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let verification: OnboardingVerificationService;
    let setupRepository: PostgresOnboardingSetupRepository;
    let setup: OnboardingSetup;
    let primarySession: Awaited<ReturnType<typeof getContext>>;
    let conversation: Conversation;

    const query = (text: string, values: unknown[] = []) =>
      runtime.service.pool.query(text, values);
    const context = (idempotencyKey: string) => ({
      appId: APP,
      actorId: 'administrator',
      idempotencyKey,
    });
    const service = (
      applyRuntime: (appId: string) => Promise<void> = async () => {},
    ) =>
      new OnboardingVerificationService(
        new PostgresOnboardingVerificationStore(
          runtime.service.db,
          allowsOnboardingVerificationReply,
          'slack',
        ),
        applyRuntime,
      );

    beforeEach(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'onboarding_verification',
      });
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      vi.stubEnv('SLACK_VERIFICATION_BOT_TOKEN', 'xoxb-fixture');
      vi.stubEnv('SLACK_VERIFICATION_APP_TOKEN', 'xapp-fixture');
      vi.stubEnv(
        'SECRET_ENCRYPTION_KEY',
        createHash('sha256')
          .update('verification fixture encryption')
          .digest('base64'),
      );
      await query(
        `INSERT INTO apps (id, slug, name) VALUES ($1, $1, 'Verification app') ON CONFLICT DO NOTHING`,
        [APP],
      );
      const setupReceipt = await new OnboardingSetupService(
        new PostgresOnboardingSetupStore(
          runtime.service.db,
          settingsToRevisionDocument(parseRuntimeSettings('')),
          CURRENT_SETTINGS_READER_VERSION,
        ),
      ).create(
        {
          ...context('setup'),
          validatedModel: {
            modelChoiceFingerprint: 'validated-model-choice',
            modelValidationFingerprint: 'validated-model',
          },
        },
        {
          name: 'Alex',
          jobTitle: 'Developer',
          rolePrompt: 'Help the team.',
          modelAlias: 'sonnet',
          agentHarness: 'auto',
        },
      );
      if (!setupReceipt.setupId) throw new Error('Missing setup id');
      setupRepository = new PostgresOnboardingSetupRepository(
        runtime.service.db,
      );
      setup = (await setupRepository.getByAppId(APP))!;
      conversation = {
        id: `conversation:${ACCOUNT}:sl:${EXTERNAL_CONVERSATION}` as never,
        appId: APP,
        providerAccountId: ACCOUNT as never,
        externalRef: {
          kind: 'conversation',
          value: EXTERNAL_CONVERSATION,
        } as never,
        title: 'Verification channel',
        kind: 'channel',
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await runtime.repositories.providerAccounts.saveProviderAccount({
        id: ACCOUNT as never,
        appId: APP,
        agentId: setup.agentId as never,
        providerId: 'slack' as never,
        label: 'Verification workspace',
        status: 'active',
        config: {},
        runtimeSecretRefs: {
          bot_token: 'env:SLACK_VERIFICATION_BOT_TOKEN',
          app_token: 'env:SLACK_VERIFICATION_APP_TOKEN',
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await runtime.repositories.conversations.saveConversation(conversation);

      const revisions = new PostgresSettingsRevisionRepository(
        runtime.service.db,
      );
      const latest = await revisions.getLatestSettingsRevision(APP);
      if (!latest) throw new Error('Missing initial settings revision');
      const settings = settingsFromRevisionDocument(latest.settingsDocument);
      settings.providers.slack.enabled = true;
      settings.storage.postgres.schema = runtime.schemaName;
      const folder = setup.agentId.slice('agent:'.length);
      settings.providerAccounts[ACCOUNT] = {
        agentId: folder,
        provider: 'slack',
        label: 'Verification workspace',
        runtimeSecretRefs: {
          bot_token: 'env:SLACK_VERIFICATION_BOT_TOKEN',
          app_token: 'env:SLACK_VERIFICATION_APP_TOKEN',
        },
      };
      await revisions.appendSettingsRevision({
        appId: APP,
        settingsDocument: settingsToRevisionDocument(settings),
        minReaderVersion: CURRENT_SETTINGS_READER_VERSION,
        createdBy: 'administrator',
        expectedRevision: latest.revision,
      });

      const workspace = await setupRepository.updateChoices({
        appId: APP,
        setupId: setup.id,
        expectedVersion: setup.version,
        choices: {
          ...setup,
          providerAccountId: ACCOUNT,
          workspaceChoiceFingerprint: 'validated-workspace',
          workspaceVersion: 1,
        },
        now: new Date().toISOString(),
      });
      if (!workspace) throw new Error('Could not save workspace choice');
      setup = workspace;
      await new OnboardingAssignmentService(
        new PostgresOnboardingAssignmentStore(
          runtime.service.db,
          {
            validateControlApprovers: async ({ userIds }) => ({
              validUserIds: userIds,
              invalidUserIds: [],
            }),
          },
          editOnboardingAssignmentSettings,
        ),
      ).save(context('assignment'), {
        setupId: setup.id,
        expectedVersion: setup.version,
        conversationId: conversation.id,
        approverUserId: APPROVER_USER,
        replyUserIds: [REPLY_USER],
      });
      setup = (await setupRepository.getByAppId(APP))!;
      primarySession = await getContext(ACCOUNT, VERIFY_THREAD);
      verification = service();
    }, 60_000);

    afterEach(async () => {
      try {
        await runtime?.cleanup();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    async function getContext(providerAccountId: string, threadId: string) {
      return runtime.ops.getAgentTurnContext({
        appId: APP,
        agentFolder: setup.agentId.slice('agent:'.length),
        executionProviderId: 'anthropic:claude-agent-sdk',
        conversationJid: CHAT_JID,
        providerAccountId,
        threadId,
        conversationKind: 'channel',
        hydrateMemory: false,
      });
    }

    async function challenge(idempotencyKey = 'challenge') {
      const result = await verification.create(context(idempotencyKey), {
        setupId: setup.id,
        expectedVersion: setup.version,
        reissue: false,
      });
      if (!result.challenge || !result.verificationId)
        throw new Error('Expected a new verification challenge');
      return {
        ...result,
        challenge: result.challenge,
        verificationId: result.verificationId,
      };
    }

    async function inbound(input: {
      id: string;
      content: string;
      sender?: string;
      account?: string;
      thread?: string;
      admit?: boolean;
      session?: Awaited<ReturnType<typeof getContext>>;
      timestamp?: string;
    }) {
      const account = input.account ?? ACCOUNT;
      const thread = input.thread ?? VERIFY_THREAD;
      const session = input.session ?? primarySession;
      const message = {
        id: input.id,
        chat_jid: CHAT_JID,
        provider: 'slack',
        providerAccountId: account,
        ...(thread ? { thread_id: thread } : {}),
        sender: input.sender ?? REPLY_USER,
        sender_name: input.sender ?? REPLY_USER,
        content: input.content,
        timestamp: input.timestamp ?? new Date().toISOString(),
      };
      if (input.admit === false) {
        await runtime.ops.storeMessage(message);
      } else {
        const admitted = await runtime.ops.storeMessageWithLiveAdmission(
          message,
          {
            appId: APP,
            agentId: setup.agentId,
            agentSessionId: session.agentSessionId,
            providerAccountId: account,
            sessionCommand: true,
          },
        );
        if (!admitted || admitted.outcome === 'overloaded')
          throw new Error('Could not admit the verification reply');
      }
      const { rows } = await query(
        `SELECT id FROM messages WHERE provider_account_id = $1 AND external_message_id = $2 ORDER BY id LIMIT 1`,
        [account, input.id],
      );
      if (!rows[0]) throw new Error('Message was not persisted');
      return { id: rows[0].id as string, timestamp: message.timestamp };
    }

    async function runForMessage(
      messageId: string,
      session: Awaited<ReturnType<typeof getContext>> = primarySession,
      input: { account?: string; thread?: string } = {},
    ) {
      const runId = await runtime.ops.createSessionAgentRun({
        agentSessionId: session.agentSessionId,
        executionProviderId: 'anthropic:claude-agent-sdk',
        cause: 'message',
      });
      if (!runId) throw new Error('Could not create agent run');
      const consumed = await runtime.repositories.liveTurns.takeInput({
        scope: {
          appId: APP,
          conversationId: CHAT_JID,
          threadId: (input.thread ?? VERIFY_THREAD) || null,
          agentId: setup.agentId,
          providerAccountId: input.account ?? ACCOUNT,
        },
        consumedBy: `turn:${runId}`,
        limit: 10,
      });
      if (!consumed.some((item) => item.messageId === messageId))
        throw new Error('Agent run did not consume the inbound message');
      return runId;
    }

    async function outbound(input: {
      id: string;
      content: string;
      runId: string;
      timestamp?: string;
      account?: string;
      thread?: string;
      finishRun?: boolean;
    }) {
      await runtime.ops.storeMessage({
        id: input.id,
        chat_jid: CHAT_JID,
        provider: 'slack',
        providerAccountId: input.account ?? ACCOUNT,
        ...((input.thread ?? VERIFY_THREAD)
          ? { thread_id: input.thread ?? VERIFY_THREAD }
          : {}),
        sender: 'gantry',
        sender_name: 'Gantry',
        content: input.content,
        timestamp: input.timestamp ?? new Date().toISOString(),
        is_bot_message: true,
        runId: input.runId,
        delivery_status: 'sent',
      });
      if (input.finishRun !== false)
        await runtime.ops.completeSessionAgentRun({
          runId: input.runId,
          status: 'completed',
        });
    }

    async function validReply(challengeText: string, id: string) {
      const received = await inbound({
        id: `${id}-inbound`,
        content: `Here is the verification code: ${challengeText}`,
      });
      const runId = await runForMessage(received.id);
      await outbound({
        id: `${id}-outbound`,
        content: `Verification received: ${challengeText}`,
        runId,
      });
      return { received, runId };
    }

    it('correlates challenge reply and run before projection', async () => {
      const thread = (
        await runtime.repositories.conversations.listThreads(conversation.id)
      )[0]!;
      await query(
        'UPDATE conversation_installs SET thread_id = $1 WHERE id = $2',
        [thread.id, setup.installationId],
      );
      const issued = await challenge();

      // Similar messages from the wrong sender, account, or thread cannot prove the setup.
      await inbound({
        id: 'wrong-sender',
        content: issued.challenge,
        sender: 'UOUTSIDER',
        admit: false,
      });
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('pending');

      const otherAccount = 'verification-other-slack-account';
      await runtime.repositories.providerAccounts.saveProviderAccount({
        id: otherAccount as never,
        appId: APP,
        agentId: setup.agentId as never,
        providerId: 'slack' as never,
        label: 'Other workspace',
        status: 'active',
        config: {},
        runtimeSecretRefs: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      const otherAccountSession = await getContext(otherAccount, VERIFY_THREAD);
      const otherAccountMessage = await inbound({
        id: 'wrong-account',
        content: issued.challenge,
        account: otherAccount,
        session: otherAccountSession,
      });
      const otherAccountRun = await runForMessage(
        otherAccountMessage.id,
        otherAccountSession,
        {
          account: otherAccount,
        },
      );
      await outbound({
        id: 'wrong-account-outbound',
        content: issued.challenge,
        runId: otherAccountRun,
        account: otherAccount,
      });
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('pending');

      const otherThread = 'unassigned-thread';
      const otherThreadSession = await getContext(ACCOUNT, otherThread);
      const otherThreadMessage = await inbound({
        id: 'wrong-thread',
        content: issued.challenge,
        thread: otherThread,
        session: otherThreadSession,
      });
      const otherThreadRun = await runForMessage(
        otherThreadMessage.id,
        otherThreadSession,
        { thread: otherThread },
      );
      await outbound({
        id: 'wrong-thread-outbound',
        content: issued.challenge,
        runId: otherThreadRun,
        thread: otherThread,
      });
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('pending');

      const wrongRunInbound = await inbound({
        id: 'wrong-run-reply',
        content: issued.challenge,
      });
      const wrongRunId = await runForMessage(wrongRunInbound.id);
      const unrelatedInbound = await inbound({
        id: 'unrelated-run-input',
        content: 'A different user request.',
      });
      const unrelatedRunId = await runForMessage(unrelatedInbound.id);
      await outbound({
        id: 'wrong-run-outbound',
        content: issued.challenge,
        runId: unrelatedRunId,
      });
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('inbound_received');
      expect(wrongRunId).not.toBe(unrelatedRunId);

      const tooEarly = await inbound({
        id: 'outbound-before-inbound-reply',
        content: issued.challenge,
      });
      const runId = await runForMessage(tooEarly.id);
      await outbound({
        id: 'outbound-before-inbound',
        content: issued.challenge,
        runId,
        timestamp: new Date(
          Date.parse(tooEarly.timestamp) - 1_000,
        ).toISOString(),
      });
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('inbound_received');
      await expect(
        verification.project(context('early-projection'), {
          setupId: setup.id,
          expectedVersion: setup.version,
          verificationId: issued.verificationId,
        }),
      ).rejects.toMatchObject({ code: 'OUTBOUND_BEFORE_INBOUND' });
      await outbound({
        id: 'correlated-outbound',
        content: issued.challenge,
        runId,
      });

      const evidence = await verification.get({
        appId: APP,
        setupId: setup.id,
        verificationId: issued.verificationId,
      });
      expect(evidence).toMatchObject({
        id: issued.verificationId,
        status: 'satisfied',
        inboundMessageId: tooEarly.id,
        outboundMessageId: expect.any(String),
        runId,
      });
      const persisted = await query(
        `SELECT status, inbound_message_id, outbound_message_id, run_id FROM onboarding_verifications WHERE id = $1`,
        [issued.verificationId],
      );
      expect(persisted.rows[0]).toEqual({
        status: 'inbound_received',
        inbound_message_id: tooEarly.id,
        outbound_message_id: null,
        run_id: null,
      });
    });

    it('returns the challenge once through the administrator browser API', async () => {
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const authentication = new PostgresAuthenticationRepository(
        runtime.service.db,
      );
      const now = new Date().toISOString();
      const userId = await authentication.ensureLocalAdministrator(APP, now);
      const token = 'verification-browser-session';
      const csrf = 'verification-browser-csrf';
      const expires = new Date(Date.now() + 60_000).toISOString();
      await authentication.createBrowserSession({
        appId: APP,
        userId,
        sessionHash: hashAuthToken(token),
        csrfHash: hashAuthToken(csrf),
        idleExpiresAt: expires,
        absoluteExpiresAt: expires,
        reauthenticatedAt: now,
        now,
      });
      let origin = 'http://127.0.0.1';
      const server = createServer((req, res) => {
        const url = new URL(req.url!, origin);
        void handleBrowserOnboardingRoutes(
          req,
          res,
          {
            createOnboardingVerificationService: () => verification,
          } as ControlRouteContext,
          url.pathname,
          { authentication: { mode: 'local', canonicalOrigin: origin } },
        ).catch(() => {
          res.statusCode = 500;
          res.end();
        });
      });
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Missing browser API address');
        origin = `http://127.0.0.1:${address.port}`;
        const headers = {
          cookie: `gantry_session=${token}`,
          origin,
          'x-csrf-token': csrf,
          'idempotency-key': 'browser-challenge',
          'content-type': 'application/json',
        };
        const request = {
          method: 'POST',
          headers,
          body: JSON.stringify({
            expectedVersion: setup.version,
            reissue: false,
          }),
        };
        const created = await fetch(
          `${origin}/ui/api/onboarding/challenge`,
          request,
        );
        expect(created.status).toBe(200);
        expect(created.headers.get('cache-control')).toBe('no-store');
        const first: { challenge: string; verificationId: string } =
          await created.json();
        expect(first.challenge).toMatch(/^GANTRY-[A-F0-9]{32}$/);
        const replayed = await fetch(
          `${origin}/ui/api/onboarding/challenge`,
          request,
        );
        expect(replayed.status).toBe(409);
        const replay: unknown = await replayed.json();
        expect(replay).toMatchObject({
          error: {
            code: 'CHALLENGE_ALREADY_ISSUED',
            details: { verificationId: first.verificationId },
          },
        });
        expect(JSON.stringify(replay)).not.toContain(first.challenge);
        const before = await query(
          'SELECT * FROM onboarding_verifications WHERE id = $1',
          [first.verificationId],
        );
        const observed = await fetch(
          `${origin}/ui/api/onboarding/verification`,
          { headers: { cookie: `gantry_session=${token}` } },
        );
        expect(observed.status).toBe(200);
        const state: unknown = await observed.json();
        expect(state).toEqual({
          id: first.verificationId,
          status: 'pending',
          projectionStatus: 'pending',
          expiresAt: expect.any(String),
        });
        const after = await query(
          'SELECT * FROM onboarding_verifications WHERE id = $1',
          [first.verificationId],
        );
        expect(after.rows).toEqual(before.rows);
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        });
      }
    });

    it('rejects a host failure notice as an employee verification reply', async () => {
      const issued = await challenge();
      const received = await inbound({
        id: 'failed-input',
        content: issued.challenge,
      });
      const runId = await runForMessage(received.id);
      await outbound({
        id: 'failure-notice',
        content: 'The employee could not reply. Please retry.',
        runId,
        finishRun: false,
      });
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('inbound_received');
      await runtime.ops.completeSessionAgentRun({
        runId,
        status: 'failed',
        errorSummary: 'The model request failed.',
      });
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('inbound_received');
      expect((await setupRepository.getByAppId(APP))?.completedAt).toBeNull();
    });

    it('reports mismatch and expiry without opening the Console', async () => {
      const issued = await challenge();
      await expect(
        verification.project(context('no-reply'), {
          setupId: setup.id,
          expectedVersion: setup.version,
          verificationId: issued.verificationId,
        }),
      ).rejects.toMatchObject({ code: 'CHALLENGE_MISMATCH' });
      await query(
        `UPDATE onboarding_verifications SET created_at = now() - interval '2 minutes', expires_at = now() - interval '1 minute' WHERE id = $1`,
        [issued.verificationId],
      );
      await expect(
        verification.project(context('expired'), {
          setupId: setup.id,
          expectedVersion: setup.version,
          verificationId: issued.verificationId,
        }),
      ).rejects.toMatchObject({ code: 'CHALLENGE_EXPIRED' });
      expect(
        await verification.get({ appId: APP, setupId: setup.id }),
      ).toMatchObject({ status: 'expired', projectionStatus: 'pending' });
      expect((await setupRepository.getByAppId(APP))?.completedAt).toBeNull();
    });

    it('correlates a root Slack message with its canonical reply thread', async () => {
      await query(
        'UPDATE conversation_installs SET thread_id = NULL WHERE id = $1',
        [setup.installationId],
      );
      const rootSession = await getContext(ACCOUNT, '');
      const issued = await challenge();
      const rootId = `${Math.floor(Date.now() / 1000)}.000001`;
      const received = await inbound({
        id: rootId,
        content: issued.challenge,
        thread: '',
        session: rootSession,
      });
      const runId = await runForMessage(received.id, rootSession, {
        thread: '',
      });
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('inbound_received');
      await outbound({
        id: 'root-reply',
        content: 'Ready to help.',
        runId,
        thread: rootId,
      });
      expect(
        await verification.get({ appId: APP, setupId: setup.id }),
      ).toMatchObject({
        status: 'satisfied',
        inboundMessageId: received.id,
        runId,
        threadId: `thread:${ACCOUNT}:${CHAT_JID}:${rootId}`,
      });
    });

    it('preserves a satisfied challenge while projection retries', async () => {
      const issued = await challenge();
      await validReply(issued.challenge, 'projection-retry');
      const runtimeHome = path.join(runtime.artifactRoot, 'runtime-home');
      fs.writeFileSync(runtimeHome, 'a file cannot hold runtime settings');
      const applyRuntime = async () => {
        const revisions = runtime.repositories.settingsRevisions;
        const revision = await revisions.getLatestSettingsRevision(APP);
        if (!revision) throw new Error('Missing saved revision');
        await applySettingsRevisionWithMcpFenceRecovery({
          runtimeHome,
          appId: APP,
          ops: runtime.ops,
          repositories: runtime.repositories,
          revision,
          revisionMirror: {
            settingsRevisions: revisions,
            pool: runtime.service.pool,
            createdBy: 'verification-test',
          },
        });
      };
      const failedProjection = vi.fn(applyRuntime);
      verification = service(failedProjection);
      await expect(
        verification.project(context('project-first'), {
          setupId: setup.id,
          expectedVersion: setup.version,
          verificationId: issued.verificationId,
        }),
      ).rejects.toMatchObject({ code: 'RUNTIME_PROJECTION_FAILED' });
      expect(failedProjection).toHaveBeenCalledTimes(1);
      await expect(
        failedProjection.mock.results[0]!.value,
      ).rejects.toMatchObject({
        code: expect.stringMatching(/^(ENOTDIR|EEXIST)$/),
      });

      const afterFailure = await query(
        `SELECT status, projection_status FROM onboarding_verifications WHERE id = $1`,
        [issued.verificationId],
      );
      expect(afterFailure.rows[0]).toEqual({
        status: 'satisfied',
        projection_status: 'failed',
      });

      fs.rmSync(runtimeHome);
      fs.mkdirSync(runtimeHome);
      const retryProjection = vi.fn(applyRuntime);
      verification = service(retryProjection);
      expect(
        (
          await verification.get({
            appId: APP,
            setupId: setup.id,
            verificationId: issued.verificationId,
          })
        )?.status,
      ).toBe('satisfied');
      const retry = await verification.create(context('retry-reissue'), {
        setupId: setup.id,
        expectedVersion: setup.version,
        reissue: true,
      });
      expect(retry).toMatchObject({ code: 'CHALLENGE_ALREADY_ISSUED' });
      expect(retry.verificationId).toBe(issued.verificationId);
      expect(
        (
          await query(
            `SELECT status, projection_status FROM onboarding_verifications WHERE id = $1`,
            [issued.verificationId],
          )
        ).rows[0],
      ).toEqual({ status: 'satisfied', projection_status: 'failed' });

      await verification.project(context('project-first'), {
        setupId: setup.id,
        expectedVersion: setup.version,
        verificationId: issued.verificationId,
      });
      expect(retryProjection).toHaveBeenCalledTimes(1);
      expect(
        (
          await query(
            'SELECT id, status FROM conversation_installs WHERE id = $1',
            [setup.installationId],
          )
        ).rows,
      ).toEqual([{ id: setup.installationId, status: 'active' }]);
      expect(await setupRepository.getByAppId(APP)).toMatchObject({
        agentId: setup.agentId,
        installationId: setup.installationId,
        providerAccountId: setup.providerAccountId,
        version: setup.version,
      });
      await verification.project(context('completed-retry'), {
        setupId: setup.id,
        expectedVersion: setup.version,
        verificationId: issued.verificationId,
      });
      expect(retryProjection).toHaveBeenCalledTimes(1);
      expect(
        fs.readFileSync(path.join(runtimeHome, 'settings.yaml'), 'utf8'),
      ).toContain(EXTERNAL_CONVERSATION);
      expect(
        (await setupRepository.getByAppId(APP))?.completedAt,
      ).not.toBeNull();
      expect(
        (
          await query(
            `SELECT status, projection_status FROM onboarding_verifications WHERE id = $1`,
            [issued.verificationId],
          )
        ).rows[0],
      ).toEqual({ status: 'completed', projection_status: 'applied' });
    });

    it('a reissued challenge invalidates the lost one without recreating setup', async () => {
      const lost = await challenge('lost-challenge');
      const replacement = await verification.create(context('replacement'), {
        setupId: setup.id,
        expectedVersion: setup.version,
        reissue: true,
      });
      expect(replacement.challenge).toMatch(/^GANTRY-[A-F0-9]{32}$/);
      expect(replacement.verificationId).not.toBe(lost.verificationId);
      const rows = await query(
        `SELECT id, status FROM onboarding_verifications WHERE setup_id = $1 ORDER BY created_at, id`,
        [setup.id],
      );
      expect(rows.rows).toEqual([
        { id: lost.verificationId, status: 'invalidated' },
        { id: replacement.verificationId, status: 'pending' },
      ]);
      await validReply(lost.challenge, 'lost-code-reply');
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('pending');
      expect(await setupRepository.getByAppId(APP)).toMatchObject({
        id: setup.id,
        agentId: setup.agentId,
        installationId: setup.installationId,
        providerAccountId: setup.providerAccountId,
        version: setup.version,
      });
      expect(
        (
          await query(
            `SELECT count(*)::integer AS count FROM onboarding_setups`,
          )
        ).rows[0].count,
      ).toBe(1);
    });

    it('a verification from an older setup version cannot complete', async () => {
      const issued = await challenge();
      await validReply(issued.challenge, 'stale-version');
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('satisfied');

      const next = await setupRepository.updateChoices({
        appId: APP,
        setupId: setup.id,
        expectedVersion: setup.version,
        choices: {
          ...setup,
          modelChoiceFingerprint: 'new-model-choice',
        },
        now: new Date().toISOString(),
      });
      if (!next) throw new Error('Could not advance setup version');
      const applyRuntime = vi.fn(async () => {});
      verification = service(applyRuntime);
      await expect(
        verification.project(context('stale-project'), {
          setupId: setup.id,
          expectedVersion: setup.version,
          verificationId: issued.verificationId,
        }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(applyRuntime).not.toHaveBeenCalled();
      expect(next.completedAt).toBeNull();
      expect(
        (
          await query(
            `SELECT status FROM onboarding_verifications WHERE id = $1`,
            [issued.verificationId],
          )
        ).rows[0].status,
      ).toBe('invalidated');
    });

    it('a repeated creation request cannot replace the active challenge', async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, index) =>
          verification.create(context(`parallel-${index}`), {
            setupId: setup.id,
            expectedVersion: setup.version,
            reissue: false,
          }),
        ),
      );
      const created = results.filter((result) => result.challenge);
      expect(created).toHaveLength(1);
      expect(
        results.filter((result) => result.code === 'CHALLENGE_ALREADY_ISSUED'),
      ).toHaveLength(4);
      expect(new Set(results.map((result) => result.verificationId)).size).toBe(
        1,
      );
      const key = `parallel-${results.indexOf(created[0]!)}`;
      const replay = await verification.create(context(key), {
        setupId: setup.id,
        expectedVersion: setup.version,
        reissue: false,
      });
      expect(replay).toMatchObject({
        verificationId: created[0]!.verificationId,
        code: 'CHALLENGE_ALREADY_ISSUED',
      });
      expect(replay.challenge).toBeUndefined();
      await expect(
        verification.create(context(key), {
          setupId: setup.id,
          expectedVersion: setup.version,
          reissue: true,
        }),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      const receipts = await query(
        'SELECT result_json FROM onboarding_operations WHERE setup_id = $1',
        [setup.id],
      );
      expect(JSON.stringify(receipts.rows)).not.toContain(
        created[0]!.challenge!,
      );
      const hashes = await query(
        'SELECT challenge_hash FROM onboarding_verifications WHERE setup_id = $1',
        [setup.id],
      );
      expect(hashes.rows[0].challenge_hash).toBe(
        createHash('sha256').update(created[0]!.challenge!).digest('hex'),
      );
      const rows = await query(
        `SELECT status FROM onboarding_verifications WHERE setup_id = $1`,
        [setup.id],
      );
      expect(rows.rows).toEqual([{ status: 'pending' }]);
    });
  },
);
