import { randomBytes, randomUUID } from 'node:crypto';
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm';

import { ApplicationError } from '../../../../../application/common/application-error.js';
import { replayOnboardingOperation } from '../../../../../application/onboarding/operations.js';
import type {
  OnboardingVerificationStore,
  VerificationFailure,
} from '../../../../../application/onboarding/verification-service.js';
import type {
  OnboardingSetup,
  OnboardingVerification,
} from '../../../../../domain/onboarding/types.js';
import type { AppId } from '../../../../../domain/app/app.js';
import { sha256Hex } from '../../../../../shared/stable-hash.js';
import { nowIso } from '../../../../../shared/time/datetime.js';
import {
  onboardingSetupsPostgres as setups,
  onboardingVerificationsPostgres as verifications,
} from '../../schema/onboarding.js';
import {
  messagesPostgres as messages,
  messagePartsPostgres as parts,
} from '../../schema/messages.js';
import { agentRunsPostgres as runs } from '../../schema/runs.js';
import {
  conversationThreadsPostgres as threads,
  conversationsPostgres as conversations,
} from '../../schema/conversations.js';
import {
  conversationInstallsPostgres as installs,
  providerAccountsPostgres as accounts,
} from '../../schema/providers.js';
import { liveAdmissionWorkItemsPostgres as inputs } from '../../schema/live-turns.js';
import type {
  CanonicalDb,
  CanonicalExecutor,
} from '../canonical-graph-repository.postgres.js';
import { PostgresSettingsRevisionRepository } from '../settings-revision-repository.postgres.js';
import { PostgresOnboardingOperationRepository } from './operation-repository.postgres.js';
import { PostgresOnboardingSetupRepository } from './setup-repository.postgres.js';
import { PostgresOnboardingVerificationRepository } from './verification-repository.postgres.js';

const CHALLENGE_LIFETIME_MS = 15 * 60 * 1000;
type ReplyPolicy = (input: {
  document: Record<string, unknown>;
  providerAccountId: string;
  externalConversationId: string;
  agentId: string;
  senderUserId: string;
}) => boolean;

export class PostgresOnboardingVerificationStore implements OnboardingVerificationStore {
  constructor(
    private readonly db: CanonicalDb,
    private readonly allowsReply: ReplyPolicy,
    private readonly providerId: string,
  ) {}

  async create(input: Parameters<OnboardingVerificationStore['create']>[0]) {
    return this.db.transaction(async (tx) => {
      const setup = await this.lock(tx, input);
      const operations = new PostgresOnboardingOperationRepository(tx);
      const previous = await operations.get(input);
      if (previous)
        return {
          ...replayOnboardingOperation(previous, input.requestHash),
          code: 'CHALLENGE_ALREADY_ISSUED' as const,
        };
      this.current(setup, input.expectedVersion);
      const repository = new PostgresOnboardingVerificationRepository(tx);
      const latest = await repository.latest(input);
      const now = nowIso();
      if (latest && latest.setupVersion === setup.version) {
        const evidence = await this.correlate(tx, setup, latest, now);
        await this.persist(tx, evidence.verification, now);
        const live = evidence.verification;
        if (
          live.status === 'satisfied' ||
          live.status === 'completed' ||
          (!input.reissue &&
            ['pending', 'inbound_received'].includes(live.status))
        ) {
          const receipt = this.receipt(live);
          await operations.record({
            ...input,
            resultJson: receipt,
            createdAt: now,
          });
          return { ...receipt, code: 'CHALLENGE_ALREADY_ISSUED' as const };
        }
      }
      await repository.invalidateUnsatisfied({ ...input, now });
      const challenge = `GANTRY-${randomBytes(16).toString('hex').toUpperCase()}`;
      const installation = await this.installation(tx, setup);
      const verification: OnboardingVerification = {
        id: randomUUID(),
        setupId: setup.id,
        setupVersion: setup.version,
        challengeHash: sha256Hex(challenge),
        agentId: setup.agentId,
        providerAccountId: setup.providerAccountId!,
        conversationId: setup.conversationId!,
        threadId: installation.threadId,
        inboundMessageId: null,
        outboundMessageId: null,
        runId: null,
        status: 'pending',
        projectionStatus: 'pending',
        expiresAt: new Date(
          Date.parse(now) + CHALLENGE_LIFETIME_MS,
        ).toISOString(),
        satisfiedAt: null,
        projectedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      if (!(await repository.create({ ...input, verification })))
        throw new ApplicationError(
          'CONFLICT',
          'Setup changed. Reload and retry.',
        );
      const receipt = this.receipt(verification);
      await operations.record({
        ...input,
        resultJson: receipt,
        createdAt: now,
      });
      return { ...receipt, challenge };
    });
  }

  async get(input: Parameters<OnboardingVerificationStore['get']>[0]) {
    const setup = await new PostgresOnboardingSetupRepository(
      this.db,
    ).getByAppId(input.appId);
    if (!setup || setup.id !== input.setupId) return null;
    const repository = new PostgresOnboardingVerificationRepository(this.db);
    const verification = input.verificationId
      ? await repository.get({ ...input, verificationId: input.verificationId })
      : await repository.latest(input);
    if (!verification) return null;
    if (verification.setupVersion !== setup.version)
      return { ...verification, status: 'invalidated' as const };
    return (await this.correlate(this.db, setup, verification, nowIso()))
      .verification;
  }

  async project(
    input: Parameters<OnboardingVerificationStore['project']>[0],
    applyRuntime: (appId: string) => Promise<void>,
  ) {
    const prepared = await this.db.transaction(async (tx) => {
      const setup = await this.lock(tx, input);
      const operations = new PostgresOnboardingOperationRepository(tx);
      const previous = await operations.get(input);
      if (previous) replayOnboardingOperation(previous, input.requestHash);
      this.current(setup, input.expectedVersion);
      const repository = new PostgresOnboardingVerificationRepository(tx);
      const verification = await repository.get(input);
      if (
        !verification ||
        verification.setupVersion !== setup.version ||
        verification.status === 'invalidated'
      )
        throw new ApplicationError(
          'CONFLICT',
          'Setup changed. Resume verification.',
        );
      if (verification.status === 'completed') {
        const receipt = this.receipt(verification);
        if (!previous)
          await operations.record({
            ...input,
            resultJson: receipt,
            createdAt: nowIso(),
          });
        return { receipt, ready: false as const };
      }
      const now = nowIso();
      const evidence = await this.correlate(tx, setup, verification, now);
      await this.persist(tx, evidence.verification, now);
      const receipt = this.receipt(evidence.verification);
      if (!previous)
        await operations.record({
          ...input,
          resultJson: receipt,
          createdAt: now,
        });
      if (evidence.verification.status !== 'satisfied')
        return {
          receipt,
          ready: false as const,
          failure:
            evidence.failure ?? ('CHALLENGE_MISMATCH' as VerificationFailure),
        };
      return { receipt, ready: true as const };
    });
    if (!prepared.ready) return prepared;

    // Satisfaction is durable before projection needs another pooled connection.
    let projectionFailed = false;
    try {
      await applyRuntime(input.appId);
    } catch {
      projectionFailed = true;
    }
    return this.db.transaction(async (tx) => {
      const setup = await this.lock(tx, input);
      this.current(setup, input.expectedVersion);
      const verification = await new PostgresOnboardingVerificationRepository(
        tx,
      ).get(input);
      if (
        !verification ||
        verification.setupVersion !== setup.version ||
        !['satisfied', 'completed'].includes(verification.status)
      )
        throw new ApplicationError(
          'CONFLICT',
          'Setup changed. Resume verification.',
        );
      const { receipt } = prepared;
      // A concurrent successful retry must never be downgraded by a failure.
      if (verification.status === 'completed') return { receipt };
      const now = nowIso();
      if (!projectionFailed) {
        try {
          await this.installation(tx, setup);
        } catch {
          projectionFailed = true;
        }
      }
      if (projectionFailed) {
        await tx
          .update(verifications)
          .set({ projectionStatus: 'failed', updatedAt: now })
          .where(eq(verifications.id, verification.id));
        return { receipt, failure: 'RUNTIME_PROJECTION_FAILED' as const };
      }
      await tx
        .update(verifications)
        .set({ projectionStatus: 'applied', projectedAt: now, updatedAt: now })
        .where(eq(verifications.id, verification.id));
      if (
        !(await new PostgresOnboardingSetupRepository(tx).complete({
          ...input,
          now,
        }))
      )
        throw new ApplicationError(
          'CONFLICT',
          'Setup changed. Resume verification.',
        );
      return { receipt };
    });
  }

  private async lock(
    db: CanonicalExecutor,
    input: { appId: string; setupId: string },
  ) {
    await db.execute(sql`SET LOCAL lock_timeout = '5s'`);
    const [setup] = await db
      .select()
      .from(setups)
      .where(and(eq(setups.id, input.setupId), eq(setups.appId, input.appId)))
      .for('update');
    if (!setup)
      throw new ApplicationError('NOT_FOUND', 'Resume employee setup.');
    return setup;
  }

  private current(setup: OnboardingSetup, version: number) {
    if (
      setup.version !== version ||
      !setup.modelValidationFingerprint ||
      setup.modelValidationVersion === null ||
      !setup.workspaceChoiceFingerprint ||
      setup.workspaceVersion === null ||
      !setup.assignmentChoiceFingerprint ||
      setup.assignmentVersion === null ||
      !setup.providerAccountId ||
      !setup.conversationId ||
      !setup.installationId ||
      !setup.approverPersonId
    )
      throw new ApplicationError(
        'CONFLICT',
        'Resume the saved choices before verification.',
      );
  }

  private async installation(db: CanonicalExecutor, setup: OnboardingSetup) {
    const [row] = await db
      .select({ installation: installs })
      .from(installs)
      .innerJoin(accounts, eq(accounts.id, installs.providerAccountId))
      .innerJoin(conversations, eq(conversations.id, installs.conversationId))
      .where(
        and(
          eq(installs.id, setup.installationId!),
          eq(installs.appId, setup.appId),
          eq(installs.agentId, setup.agentId),
          eq(installs.providerAccountId, setup.providerAccountId!),
          eq(installs.conversationId, setup.conversationId!),
          eq(installs.status, 'active'),
          eq(accounts.appId, setup.appId),
          eq(accounts.agentId, setup.agentId),
          eq(accounts.providerId, this.providerId),
          eq(accounts.status, 'active'),
          eq(conversations.appId, setup.appId),
          eq(conversations.providerAccountId, setup.providerAccountId!),
          eq(conversations.status, 'active'),
        ),
      );
    if (!row)
      throw new ApplicationError(
        'CONFLICT',
        'Resume the installed conversation.',
      );
    return row.installation;
  }

  private async correlate(
    db: CanonicalExecutor,
    setup: OnboardingSetup,
    verification: OnboardingVerification,
    now: string,
  ): Promise<{
    verification: OnboardingVerification;
    failure?: VerificationFailure;
  }> {
    if (
      ['satisfied', 'completed', 'invalidated', 'expired'].includes(
        verification.status,
      )
    )
      return {
        verification,
        ...(verification.status === 'expired'
          ? { failure: 'CHALLENGE_EXPIRED' as const }
          : {}),
      };
    await this.installation(db, setup);
    const revision = await new PostgresSettingsRevisionRepository(
      db,
    ).getLatestSettingsRevision(setup.appId as AppId);
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, verification.conversationId));
    const ref = conversation?.externalRefJson
      ? (JSON.parse(conversation.externalRefJson) as { value?: string })
      : null;
    const candidates = await db
      .select({ message: messages, payload: parts.payloadJson })
      .from(messages)
      .innerJoin(parts, eq(parts.messageId, messages.id))
      .where(
        and(
          eq(messages.appId, setup.appId),
          eq(messages.providerId, this.providerId),
          eq(messages.providerAccountId, verification.providerAccountId),
          eq(messages.conversationId, verification.conversationId),
          eq(messages.direction, 'inbound'),
          eq(parts.kind, 'text'),
          gte(messages.createdAt, verification.createdAt),
        ),
      )
      .orderBy(asc(messages.createdAt), asc(messages.id));
    let result = verification;
    for (const { message, payload } of candidates) {
      const text = (payload as { text?: unknown }).text;
      if (
        typeof text !== 'string' ||
        !text
          .match(/\bGANTRY-[A-F0-9]{32}\b/g)
          ?.some((code) => sha256Hex(code) === verification.challengeHash)
      )
        continue;
      if (
        Date.parse(message.createdAt) >= Date.parse(verification.expiresAt) ||
        Date.parse(message.receivedAt ?? message.createdAt) >=
          Date.parse(verification.expiresAt)
      )
        continue;
      let replyThreadId = message.threadId;
      if (
        !replyThreadId &&
        conversation.kind !== 'direct' &&
        message.externalMessageId
      ) {
        const [rootThread] = await db
          .select({ id: threads.id })
          .from(threads)
          .where(
            and(
              eq(threads.appId, setup.appId),
              eq(threads.conversationId, verification.conversationId),
              sql`${threads.externalRefJson}::jsonb ->> 'value' = ${message.externalMessageId}`,
            ),
          );
        replyThreadId = rootThread?.id ?? null;
      }
      if (verification.threadId && verification.threadId !== replyThreadId)
        continue;
      if (
        verification.inboundMessageId &&
        verification.inboundMessageId !== message.id
      )
        continue;
      if (
        !message.senderUserId ||
        !revision ||
        !ref?.value ||
        !this.allowsReply({
          document: revision.settingsDocument,
          providerAccountId: verification.providerAccountId,
          externalConversationId: ref.value,
          agentId: setup.agentId,
          senderUserId: message.senderUserId,
        })
      )
        continue;
      if (message.threadId) {
        const [thread] = await db
          .select()
          .from(threads)
          .where(
            and(
              eq(threads.id, message.threadId),
              eq(threads.appId, setup.appId),
              eq(threads.conversationId, verification.conversationId),
            ),
          );
        if (!thread) continue;
      }
      result = {
        ...verification,
        status: 'inbound_received',
        inboundMessageId: message.id,
        threadId: message.threadId,
      };
      const outbound = await db
        .select({ message: messages, run: runs, consumedAt: inputs.consumedAt })
        .from(messages)
        .innerJoin(runs, eq(runs.id, messages.runId))
        .innerJoin(
          inputs,
          and(
            eq(inputs.messageId, message.id),
            eq(inputs.appId, setup.appId),
            eq(inputs.agentId, setup.agentId),
            eq(inputs.providerAccountId, verification.providerAccountId),
            or(
              eq(inputs.consumedBy, sql`'turn:' || ${runs.id}`),
              sql`${inputs.consumedBy} = 'turn:' || ${runs.id} || '/command:' || substring(${inputs.consumedBy} from '/command:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$')`,
            ),
            isNotNull(inputs.consumedAt),
          ),
        )
        .where(
          and(
            eq(messages.appId, setup.appId),
            eq(messages.providerId, this.providerId),
            eq(messages.providerAccountId, verification.providerAccountId),
            eq(messages.conversationId, verification.conversationId),
            replyThreadId
              ? eq(messages.threadId, replyThreadId)
              : isNull(messages.threadId),
            eq(messages.direction, 'outbound'),
            eq(messages.deliveryStatus, 'sent'),
            sql`COALESCE(${messages.externalRefJson}->>'hostNotice', 'false') <> 'true'`,
            eq(runs.appId, setup.appId),
            eq(runs.agentId, setup.agentId),
            eq(runs.status, 'completed'),
            eq(runs.conversationId, verification.conversationId),
            message.threadId
              ? eq(runs.threadId, message.threadId)
              : isNull(runs.threadId),
          ),
        )
        .orderBy(asc(messages.createdAt));
      let outboundBeforeInbound = false;
      for (const reply of outbound) {
        if (
          Date.parse(reply.message.createdAt) < Date.parse(message.createdAt) ||
          Date.parse(reply.message.createdAt) < Date.parse(reply.consumedAt!)
        ) {
          outboundBeforeInbound = true;
          continue;
        }
        if (
          Date.parse(reply.message.createdAt) >=
          Date.parse(verification.expiresAt)
        )
          continue;
        return {
          verification: {
            ...result,
            status: 'satisfied',
            threadId: replyThreadId,
            outboundMessageId: reply.message.id,
            runId: reply.run.id,
            satisfiedAt: new Date(reply.message.createdAt).toISOString(),
          },
        };
      }
      if (
        outboundBeforeInbound &&
        Date.parse(now) < Date.parse(verification.expiresAt)
      )
        return { verification: result, failure: 'OUTBOUND_BEFORE_INBOUND' };
    }
    if (Date.parse(now) >= Date.parse(verification.expiresAt))
      return {
        verification: { ...result, status: 'expired' },
        failure: 'CHALLENGE_EXPIRED',
      };
    return { verification: result, failure: 'CHALLENGE_MISMATCH' };
  }

  private async persist(
    db: CanonicalExecutor,
    verification: OnboardingVerification,
    now: string,
  ) {
    await db
      .update(verifications)
      .set({
        status: verification.status,
        threadId: verification.threadId,
        inboundMessageId: verification.inboundMessageId,
        outboundMessageId: verification.outboundMessageId,
        runId: verification.runId,
        satisfiedAt: verification.satisfiedAt,
        updatedAt: now,
      })
      .where(
        and(
          eq(verifications.id, verification.id),
          inArray(verifications.status, ['pending', 'inbound_received']),
        ),
      );
  }

  private receipt(verification: OnboardingVerification) {
    return {
      setupId: verification.setupId,
      setupVersion: verification.setupVersion,
      verificationId: verification.id,
      expiresAt: verification.expiresAt,
    };
  }
}
