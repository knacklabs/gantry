import { createHash } from 'node:crypto';
import { afterEach, beforeEach, vi } from 'vitest';

import { createRepositoryRuntimeSecretProvider } from '@core/adapters/credentials/repository-runtime-secret-provider.js';
import { RuntimeSecretConversationDiscovery } from '@core/channels/control-provider-catalog.js';
import { RuntimeSecretConversationMembershipValidator } from '@core/channels/conversation-membership-validation.js';
import { PostgresOnboardingAssignmentStore } from '@core/adapters/storage/postgres/repositories/onboarding/assignment-store.postgres.js';
import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { PostgresOnboardingSetupStore } from '@core/adapters/storage/postgres/repositories/onboarding/setup-store.postgres.js';
import { PostgresOnboardingWorkspaceStore } from '@core/adapters/storage/postgres/repositories/onboarding/workspace-store.postgres.js';
import { OnboardingWorkspaceService } from '@core/application/onboarding/workspace-service.js';
import { editOnboardingWorkspaceSettings } from '@core/config/settings/onboarding-workspace-settings.js';
import { PostgresOnboardingVerificationStore } from '@core/adapters/storage/postgres/repositories/onboarding/verification-store.postgres.js';
import { PostgresSettingsRevisionRepository } from '@core/adapters/storage/postgres/repositories/settings-revision-repository.postgres.js';
import { OnboardingAssignmentService } from '@core/application/onboarding/assignment-service.js';
import { OnboardingSetupService } from '@core/application/onboarding/setup-service.js';
import { OnboardingVerificationService } from '@core/application/onboarding/verification-service.js';
import { editOnboardingAssignmentSettings } from '@core/config/settings/onboarding-assignment-settings.js';
import { allowsOnboardingVerificationReply } from '@core/config/settings/onboarding-verification-policy.js';
import { parseRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { CURRENT_SETTINGS_READER_VERSION } from '@core/config/settings/settings-import-service.js';
import {
  settingsFromRevisionDocument,
  settingsToRevisionDocument,
} from '@core/config/settings/settings-revision-document.js';
import type { OnboardingSetup } from '@core/domain/onboarding/types.js';
import type { Conversation } from '@core/domain/conversation/conversation.js';
import {
  createPostgresIntegrationRuntime,
  type PostgresIntegrationRuntime,
} from './postgres-integration-runtime.js';

export const APP = 'default' as never;
export const ACCOUNT = 'verification-slack';
export const EXTERNAL_CONVERSATION = 'CVERIFY123';
export const CHAT_JID = `sl:${EXTERNAL_CONVERSATION}`;
export const VERIFY_THREAD = 'onboarding-verification';
export const REPLY_USER = 'UREPLIER';
export const APPROVER_USER = 'UAPPROVER';

export function onboardingVerificationFixture() {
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
    setupRepository = new PostgresOnboardingSetupRepository(runtime.service.db);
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
    const assignmentProvider = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) => {
        const endpoint = new URL(String(url));
        if (endpoint.origin !== 'https://slack.com')
          throw new Error('Unexpected provider host');
        if (endpoint.pathname === '/api/conversations.info')
          return Response.json({
            ok: true,
            channel: {
              id: EXTERNAL_CONVERSATION,
              is_channel: true,
              is_member: true,
            },
          });
        if (endpoint.pathname === '/api/conversations.members')
          return Response.json({
            ok: true,
            members: [APPROVER_USER, REPLY_USER],
            response_metadata: { next_cursor: '' },
          });
        throw new Error('Unexpected provider call');
      });
    const secrets = createRepositoryRuntimeSecretProvider({
      appId: APP,
      repository: runtime.repositories.capabilitySecrets,
    });
    try {
      // Step 3: the channel is joined through workspace search before assignment.
      await new OnboardingWorkspaceService(
        new PostgresOnboardingWorkspaceStore(
          runtime.service.db,
          (appId, repository) =>
            new RuntimeSecretConversationDiscovery(
              createRepositoryRuntimeSecretProvider({ appId, repository }),
            ),
          async () => {
            throw new Error('Workspace identity is not used here');
          },
          editOnboardingWorkspaceSettings,
          'slack' as never,
        ),
      ).join(context('workspace-join'), {
        setupId: setup.id,
        expectedVersion: setup.version,
        providerAccountId: ACCOUNT,
        externalConversationId: EXTERNAL_CONVERSATION,
        confirmOnly: true,
      } as never);
      setup = (await setupRepository.getByAppId(APP))!;
      await new OnboardingAssignmentService(
        new PostgresOnboardingAssignmentStore(
          runtime.service.db,
          new RuntimeSecretConversationMembershipValidator(secrets),
          editOnboardingAssignmentSettings,
          new RuntimeSecretConversationDiscovery(secrets),
        ),
      ).save(context('assignment'), {
        setupId: setup.id,
        expectedVersion: setup.version,
        channels: [
          {
            externalConversationId: EXTERNAL_CONVERSATION,
            approverUserId: APPROVER_USER,
            replyUserIds: [REPLY_USER],
          },
        ],
      });
    } finally {
      assignmentProvider.mockRestore();
    }
    setup = (await setupRepository.getByAppId(APP))!;
    // Assignment creates the conversation row, as it does in production.
    conversation = (await runtime.repositories.conversations.getConversation(
      setup.conversationId as never,
    ))!;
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
    input: { account?: string; thread?: string; commandId?: string } = {},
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
      consumedBy: `turn:${runId}${input.commandId ? `/command:${input.commandId}` : ''}`,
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
    deliveredAt?: string | null;
    deliveryStatus?: 'pending' | 'sent' | 'failed';
    account?: string;
    thread?: string;
    finishRun?: boolean;
    hostNotice?: boolean;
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
      ...(input.hostNotice ? { hostNotice: true } : {}),
      delivery_status: input.deliveryStatus ?? 'sent',
      delivered_at:
        input.deliveredAt === null
          ? undefined
          : (input.deliveredAt ?? input.timestamp ?? new Date().toISOString()),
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

  return {
    query,
    context,
    service,
    getContext,
    challenge,
    inbound,
    runForMessage,
    outbound,
    validReply,
    get runtime() {
      return runtime;
    },
    get verification() {
      return verification;
    },
    get setupRepository() {
      return setupRepository;
    },
    get setup() {
      return setup;
    },
    get primarySession() {
      return primarySession;
    },
    get conversation() {
      return conversation;
    },
  };
}
