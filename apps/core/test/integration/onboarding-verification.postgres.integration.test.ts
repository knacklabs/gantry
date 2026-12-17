import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withSettingsProjectorLease } from '@core/domain/ports/settings-projector-lease.js';
import { tryAcquireRuntimeAdvisoryLease } from '@core/adapters/storage/postgres/runtime-store.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { handleBrowserOnboardingRoutes } from '@core/control/server/routes/browser-onboarding.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { PostgresOnboardingVerificationStore } from '@core/adapters/storage/postgres/repositories/onboarding/verification-store.postgres.js';
import { createConversationOutboundProjection } from '@core/app/bootstrap/conversation-outbound-projection.js';
import { finalizeGroupAgentUserVisibleOutput } from '@core/runtime/group-output-finalization.js';
import { PostgresStorageService } from '@core/adapters/storage/postgres/storage-service.js';
import { OnboardingVerificationService } from '@core/application/onboarding/verification-service.js';
import { allowsOnboardingVerificationReply } from '@core/config/settings/onboarding-verification-policy.js';
import { applySettingsRevisionWithMcpFenceRecovery } from '@core/config/settings/settings-import-service.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';

import {
  APP,
  ACCOUNT,
  EXTERNAL_CONVERSATION,
  CHAT_JID,
  VERIFY_THREAD,
  onboardingVerificationFixture,
} from '../harness/onboarding-verification.js';

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding verification (Postgres)',
  () => {
    const fixture = onboardingVerificationFixture();
    let runtime: typeof fixture.runtime;
    let verification: typeof fixture.verification;
    let setupRepository: typeof fixture.setupRepository;
    let setup: typeof fixture.setup;
    let primarySession: typeof fixture.primarySession;
    let conversation: typeof fixture.conversation;
    const {
      query,
      context,
      service,
      getContext,
      challenge,
      inbound,
      runForMessage,
      outbound,
      validReply,
    } = fixture;
    beforeEach(() => {
      ({
        runtime,
        verification,
        setupRepository,
        setup,
        primarySession,
        conversation,
      } = fixture);
    });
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
      const consumptionTime = new Date(
        Date.parse(tooEarly.timestamp) + 1_000,
      ).toISOString();
      await query(
        'UPDATE live_admission_work_items SET consumed_at = $1 WHERE message_id = $2',
        [consumptionTime, tooEarly.id],
      );
      await outbound({
        id: 'outbound-before-consumption',
        content: issued.challenge,
        runId,
        timestamp: new Date(Date.parse(tooEarly.timestamp) + 1).toISOString(),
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
        timestamp: new Date(Date.parse(consumptionTime) + 1).toISOString(),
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
        hostNotice: true,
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

    it('requires an employee reply when a completed run sends only a host notice, preserving transcript fallback', async () => {
      const issued = await challenge();
      const received = await inbound({
        id: 'non-displayable-input',
        content: issued.challenge,
      });
      const runId = await runForMessage(received.id);
      let notice: Parameters<typeof runtime.ops.storeMessage>[0] | undefined;
      const sendFallback = async (boundedTranscript: string | null) =>
        finalizeGroupAgentUserVisibleOutput({
          boundedTranscript,
          outputSentToUser: false,
          sawRawOutput: true,
          groupName: 'Verification channel',
          warn: () => {},
          buildMessageOptions: () => ({
            runId,
            threadId: VERIFY_THREAD,
            providerAccountId: ACCOUNT,
          }),
          sendMessageToChannel: async (text, options) => {
            const projection = createConversationOutboundProjection({
              ...options,
              rawText: text,
              channelName: 'slack',
              providerId: 'slack',
              conversationJid: CHAT_JID,
              appId: APP,
              logger: { warn: () => {} },
            });
            if (!projection)
              throw new Error('Fallback message did not project');
            const message = {
              ...projection.baseMessage,
              delivery_status: 'sent' as const,
              delivered_at: new Date().toISOString(),
            };
            notice ??= message;
            await runtime.ops.storeMessage(message);
            return 'sent';
          },
        });
      await sendFallback(null);
      if (!notice) throw new Error('Host notice was not emitted');
      // A later delivery receipt does not erase the notice's durable provenance.
      await runtime.ops.storeMessage({ ...notice, hostNotice: undefined });
      await runtime.ops.completeSessionAgentRun({ runId, status: 'completed' });
      expect(
        (await verification.get({ appId: APP, setupId: setup.id }))?.status,
      ).toBe('inbound_received');
      await expect(
        verification.project(context('host-notice-project'), {
          setupId: setup.id,
          expectedVersion: setup.version,
          verificationId: issued.verificationId,
        }),
      ).rejects.toMatchObject({ code: 'CHALLENGE_MISMATCH' });
      expect((await setupRepository.getByAppId(APP))?.completedAt).toBeNull();
      // A genuine employee transcript delivered by the same fallback path is evidence.
      await sendFallback('Here is the update.');
      expect(
        await verification.get({ appId: APP, setupId: setup.id }),
      ).toMatchObject({
        status: 'satisfied',
        inboundMessageId: received.id,
        runId,
      });
    });

    it('counts the employee reply delivered while its run is still running', async () => {
      const issued = await challenge();
      const received = await inbound({
        id: 'running-run-input',
        content: issued.challenge,
      });
      const runId = await runForMessage(received.id);
      await outbound({
        id: 'running-run-reply',
        content: 'Ready to help.',
        runId,
        finishRun: false,
      });
      expect(
        await verification.get({ appId: APP, setupId: setup.id }),
      ).toMatchObject({
        status: 'satisfied',
        inboundMessageId: received.id,
        outboundMessageId: expect.any(String),
        runId,
      });
    });

    it('correlates command-qualified input consumption with exactly its replying run', async () => {
      const issued = await challenge();
      const received = await inbound({
        id: 'forwarded-input',
        content: issued.challenge,
      });
      const runId = await runForMessage(received.id, primarySession, {
        commandId: 'bc1679af-6133-4a09-9d4d-319bad7a39a1',
      });
      await outbound({
        id: 'forwarded-reply',
        content: 'Ready to help.',
        runId,
      });
      const consumer = `turn:${runId}/command:bc1679af-6133-4a09-9d4d-319bad7a39a1`;
      for (const invalid of [
        `turn:${runId}-other`,
        `turn:${runId}/command:`,
        `${consumer}/extra`,
        `turn:another-run/command:bc1679af-6133-4a09-9d4d-319bad7a39a1`,
      ]) {
        await query(
          'UPDATE live_admission_work_items SET consumed_by = $1 WHERE message_id = $2',
          [invalid, received.id],
        );
        expect(
          (await verification.get({ appId: APP, setupId: setup.id }))?.status,
        ).toBe('inbound_received');
      }
      await query(
        'UPDATE live_admission_work_items SET consumed_by = $1 WHERE message_id = $2',
        [consumer, received.id],
      );
      expect(
        await verification.get({ appId: APP, setupId: setup.id }),
      ).toMatchObject({
        status: 'satisfied',
        inboundMessageId: received.id,
        runId,
      });
    });

    it('expires a challenge when its correlated outbound arrives after expiry', async () => {
      const issued = await challenge();
      const received = await inbound({
        id: 'late-reply-input',
        content: issued.challenge,
      });
      const runId = await runForMessage(received.id);
      const consumed = await query(
        'SELECT consumed_at FROM live_admission_work_items WHERE message_id = $1',
        [received.id],
      );
      const expiresAt = new Date(
        Date.parse(consumed.rows[0].consumed_at) + 1_000,
      ).toISOString();
      await query(
        'UPDATE onboarding_verifications SET expires_at = $1 WHERE id = $2',
        [expiresAt, issued.verificationId],
      );
      await outbound({
        id: 'late-reply',
        content: 'Ready to help.',
        runId,
        timestamp: new Date(Date.parse(expiresAt) + 1_000).toISOString(),
      });
      // Observe after expiry without waiting for the clock or faking persisted evidence.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.parse(expiresAt) + 2_000);
      try {
        await expect(
          verification.project(context('late-project'), {
            setupId: setup.id,
            expectedVersion: setup.version,
            verificationId: issued.verificationId,
          }),
        ).rejects.toMatchObject({ code: 'CHALLENGE_EXPIRED' });
        expect(
          await verification.get({ appId: APP, setupId: setup.id }),
        ).toMatchObject({ status: 'expired', projectionStatus: 'pending' });
        expect((await setupRepository.getByAppId(APP))?.completedAt).toBeNull();
      } finally {
        vi.useRealTimers();
      }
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

    it('keeps a concurrent completed projection monotonic when an older attempt fails', async () => {
      const issued = await challenge();
      await validReply(issued.challenge, 'concurrent-projection');
      vi.stubEnv('GANTRY_POSTGRES_POOL_MAX', '1');
      const single = new PostgresStorageService(
        process.env.GANTRY_TEST_DATABASE_URL!,
        runtime.schemaName,
      );
      single.pool.options.connectionTimeoutMillis = 1_000;
      const singleService = (callback: () => Promise<void>) =>
        new OnboardingVerificationService(
          new PostgresOnboardingVerificationStore(
            single.db,
            allowsOnboardingVerificationReply,
            'slack',
          ),
          callback,
        );
      let enter!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slowService = singleService(async () => {
        enter();
        await released;
        await single.pool.query('SELECT 1 / 0');
      });
      const successfulService = singleService(async () => {
        const saved = await new PostgresOnboardingSetupRepository(
          single.db,
        ).getByAppId(APP);
        expect(saved).toMatchObject({ id: setup.id, completedAt: null });
      });
      const input = {
        setupId: setup.id,
        expectedVersion: setup.version,
        verificationId: issued.verificationId,
      };
      const slow = slowService.project(context('slow-projection'), input);
      try {
        await Promise.race([
          entered,
          slow.then(() => {
            throw new Error(
              'Projection finished before reaching its runtime callback',
            );
          }),
        ]);
        const completed = await successfulService.project(
          context('winning-projection'),
          input,
        );
        expect(completed.verificationId).toBe(issued.verificationId);
        release();
        await expect(slow).resolves.toMatchObject({
          verificationId: issued.verificationId,
        });
        expect(
          (
            await query(
              'SELECT status, projection_status FROM onboarding_verifications WHERE id = $1',
              [issued.verificationId],
            )
          ).rows[0],
        ).toEqual({ status: 'completed', projection_status: 'applied' });
        expect(
          (await setupRepository.getByAppId(APP))?.completedAt,
        ).not.toBeNull();
      } finally {
        release();
        await Promise.allSettled([slow]);
        await single.close();
      }
    });

    it('completes projection with the default settings lease and one pooled connection', async () => {
      const issued = await challenge();
      await validReply(issued.challenge, 'single-pool-completion');
      vi.stubEnv('GANTRY_POSTGRES_POOL_MAX', '1');
      const single = new PostgresStorageService(
        process.env.GANTRY_TEST_DATABASE_URL!,
        runtime.schemaName,
      );
      single.pool.options.connectionTimeoutMillis = 1_000;
      _setRuntimeStorageForTest({ ...runtime.storageRuntime, service: single });
      const singlePoolService = new OnboardingVerificationService(
        new PostgresOnboardingVerificationStore(
          single.db,
          allowsOnboardingVerificationReply,
          'slack',
        ),
        async (appId) =>
          withSettingsProjectorLease(
            { tryAcquire: tryAcquireRuntimeAdvisoryLease },
            appId,
            async () => {
              const saved = await new PostgresOnboardingSetupRepository(
                single.db,
              ).getByAppId(APP);
              expect(saved).toMatchObject({
                id: setup.id,
                version: setup.version,
                completedAt: null,
              });
              const evidence = await single.pool.query(
                'SELECT status FROM onboarding_verifications WHERE id = $1',
                [issued.verificationId],
              );
              expect(evidence.rows[0]).toEqual({ status: 'satisfied' });
            },
          ),
      );
      try {
        await singlePoolService.project(context('single-pool-completion'), {
          setupId: setup.id,
          expectedVersion: setup.version,
          verificationId: issued.verificationId,
        });
        expect(
          (await setupRepository.getByAppId(APP))?.completedAt,
        ).not.toBeNull();
        expect(
          (
            await query(
              'SELECT status, projection_status FROM onboarding_verifications WHERE id = $1',
              [issued.verificationId],
            )
          ).rows[0],
        ).toEqual({ status: 'completed', projection_status: 'applied' });
      } finally {
        _setRuntimeStorageForTest(runtime.storageRuntime);
        await single.close();
      }
    });

    it('projects with one pooled connection and fences completion when choices change during projection', async () => {
      const issued = await challenge();
      await validReply(issued.challenge, 'single-pool');
      vi.stubEnv('GANTRY_POSTGRES_POOL_MAX', '1');
      const single = new PostgresStorageService(
        process.env.GANTRY_TEST_DATABASE_URL!,
        runtime.schemaName,
      );
      // A broken callback fails promptly rather than leaving cleanup waiting on a pool deadlock.
      single.pool.options.connectionTimeoutMillis = 1_000;
      const fencedService = new OnboardingVerificationService(
        new PostgresOnboardingVerificationStore(
          single.db,
          allowsOnboardingVerificationReply,
          'slack',
        ),
        async () => {
          const saved = await new PostgresOnboardingSetupRepository(
            single.db,
          ).getByAppId(APP);
          expect(saved?.id).toBe(setup.id);
          const next = await new PostgresOnboardingSetupRepository(
            single.db,
          ).updateChoices({
            appId: APP,
            setupId: setup.id,
            expectedVersion: setup.version,
            choices: {
              ...setup,
              modelChoiceFingerprint: 'choice-during-projection',
            },
            now: new Date().toISOString(),
          });
          if (!next)
            throw new Error('Setup choice could not change during projection');
        },
      );
      try {
        await expect(
          fencedService.project(context('single-pool-project'), {
            setupId: setup.id,
            expectedVersion: setup.version,
            verificationId: issued.verificationId,
          }),
        ).rejects.toMatchObject({ code: 'CONFLICT' });
        expect(await setupRepository.getByAppId(APP)).toMatchObject({
          version: setup.version + 1,
          completedAt: null,
        });
        expect(
          (
            await query(
              'SELECT status, projection_status FROM onboarding_verifications WHERE id = $1',
              [issued.verificationId],
            )
          ).rows[0],
        ).toEqual({ status: 'invalidated', projection_status: 'pending' });
      } finally {
        await single.close();
      }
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
