import {
  slackCreateManifestUrl,
  slackManifestPermissionGroups,
} from '../../../channels/control-provider-catalog.js';
import { PostgresPersonIdentityRepository } from '../../../adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { PostgresOnboardingSetupRepository } from '../../../adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { PostgresOnboardingVerificationRepository } from '../../../adapters/storage/postgres/repositories/onboarding/verification-repository.postgres.js';
import { ApplicationError } from '../../../application/common/application-error.js';
import { resolveOnboardingModelChoice } from '../../../application/onboarding/model-choice.js';
import type {
  AgentId,
  AgentConfigVersionId,
} from '../../../domain/agent/agent.js';
import type { AppId } from '../../../domain/app/app.js';
import type { ProviderAccountId } from '../../../domain/provider/provider.js';
import type { ConversationId } from '../../../domain/conversation/conversation.js';
import { isAgentHarness } from '../../../shared/agent-engine.js';
import { resolveModelSelectionForWorkload } from '../../../shared/model-catalog.js';
import { stableSha256Json } from '../../../shared/stable-hash.js';
import { sendJson } from '../http.js';
import type { OnboardingRouteInput } from './browser-onboarding.js';
import {
  ONBOARDING_CHANNEL_PROVIDER,
  type OnboardingStatusResponse,
} from './browser-onboarding-contract.js';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export async function handleOnboardingStatusRoute(
  input: OnboardingRouteInput,
): Promise<void> {
  const storage = getRuntimeStorage();
  const appId = input.session.appId as AppId;
  const setup = await new PostgresOnboardingSetupRepository(
    storage.service.db,
  ).getByAppId(appId);
  const result: OnboardingStatusResponse = {
    setup: null,
    agent: null,
    workspace: null,
    slackCreateManifestUrl: null,
    slackPermissionGroups: slackManifestPermissionGroups(),
    conversation: null,
    conversations: [],
    verification: null,
    step: 'identity',
  };
  if (!setup) {
    sendJson(input.res, 200, result);
    return;
  }
  if (setup.appId !== appId)
    throw new ApplicationError('NOT_FOUND', 'Setup not found.');
  result.setup = {
    id: setup.id,
    version: setup.version,
    agentId: setup.agentId,
    providerAccountId: setup.providerAccountId,
    conversationId: setup.conversationId,
    approverPersonId: setup.approverPersonId,
    completedAt: setup.completedAt,
  };
  const agent = await storage.repositories.agents.getAgent(
    setup.agentId as AgentId,
  );
  if (!agent || agent.appId !== appId || agent.status !== 'active')
    throw new ApplicationError('CONFLICT', 'Employee setup needs recovery.');
  const config = agent.currentConfigVersionId
    ? await storage.repositories.agentConfigs.getConfigVersion(
        agent.currentConfigVersionId as AgentConfigVersionId,
      )
    : null;
  if (!config || config.appId !== appId || config.agentId !== agent.id)
    throw new ApplicationError(
      'CONFLICT',
      'Employee configuration needs recovery.',
    );
  const revision =
    await storage.repositories.settingsRevisions.getLatestSettingsRevision(
      appId,
    );
  const desiredAgent = object(
    object(revision?.settingsDocument.agents)[
      String(agent.id).replace(/^agent:/, '')
    ],
  );
  const harness = desiredAgent.agent_harness;
  if (!isAgentHarness(harness))
    throw new ApplicationError('CONFLICT', 'Employee harness needs recovery.');
  const modelAlias = config.modelAliasSnapshot;
  if (!modelAlias)
    throw new ApplicationError('CONFLICT', 'Employee model needs recovery.');
  const model = resolveModelSelectionForWorkload(modelAlias, 'chat');
  if (!model.ok)
    throw new ApplicationError('CONFLICT', 'Employee model needs recovery.');
  const credential =
    await storage.repositories.modelCredentials.getModelCredential({
      appId,
      providerId: model.entry.modelRoute.id,
    });
  result.agent = {
    id: agent.id,
    name: agent.name,
    jobTitle: config.roleSnapshot?.displayName ?? '',
    rolePrompt: config.roleSnapshot?.prompt ?? '',
    modelAlias,
    agentHarness: harness,
    providerId: model.entry.modelRoute.id,
    authMode: credential?.authMode ?? null,
  };
  result.slackCreateManifestUrl = slackCreateManifestUrl(agent.name);
  result.step = 'model';
  let validModel = false;
  if (
    credential?.status === 'active' &&
    setup.modelValidationFingerprint &&
    setup.modelValidationVersion !== null
  ) {
    try {
      const choice = resolveOnboardingModelChoice({
        providerId: model.entry.modelRoute.id,
        authMode: credential.authMode,
        modelAlias,
        agentHarness: harness,
      });
      validModel =
        setup.modelChoiceFingerprint === choice.fingerprint &&
        setup.modelValidationFingerprint ===
          stableSha256Json({
            choice: choice.fingerprint,
            credential: credential.fingerprint,
          });
    } catch {
      validModel = false;
    }
  }
  if (validModel) result.step = 'workspace';
  const account = setup.providerAccountId
    ? await storage.repositories.providerAccounts.getProviderAccount(
        setup.providerAccountId as ProviderAccountId,
      )
    : null;
  const validWorkspace =
    account?.appId === appId &&
    account.agentId === agent.id &&
    account.providerId === ONBOARDING_CHANNEL_PROVIDER &&
    account.status === 'active' &&
    setup.workspaceChoiceFingerprint !== null &&
    setup.workspaceVersion !== null;
  if (account?.appId === appId && account.agentId === agent.id)
    result.workspace = { id: account.id, label: account.label };
  if (validModel && validWorkspace) result.step = 'assignment';
  const conversation = setup.conversationId
    ? await storage.repositories.conversations.getConversation(
        setup.conversationId as ConversationId,
      )
    : null;
  const install =
    setup.conversationId && setup.installationId
      ? await storage.repositories.providerAccounts.getConversationInstall({
          appId,
          agentId: agent.id,
          conversationId: setup.conversationId as ConversationId,
        })
      : null;
  const approver = setup.approverPersonId
    ? await new PostgresPersonIdentityRepository(storage.service.db).getPerson(
        appId,
        setup.approverPersonId,
      )
    : null;
  const approvers =
    conversation?.appId === appId && approver
      ? await storage.repositories.conversations.listConversationApprovers(
          conversation.id,
        )
      : [];
  const validAssignment =
    (conversation?.kind === 'direct' ||
      conversation?.kind === 'group' ||
      conversation?.kind === 'channel') &&
    conversation.appId === appId &&
    conversation.providerAccountId === account?.id &&
    conversation.status === 'active' &&
    install?.id === setup.installationId &&
    install?.appId === appId &&
    install?.agentId === agent.id &&
    install?.conversationId === conversation.id &&
    install?.status === 'active' &&
    install?.providerAccountId === account?.id &&
    approver?.appId === appId &&
    approver.status === 'active' &&
    approvers.some(
      (binding) =>
        binding.appId === appId && binding.personId === setup.approverPersonId,
    ) &&
    setup.assignmentChoiceFingerprint !== null &&
    setup.assignmentVersion !== null;
  if (account?.appId === appId && account.agentId === agent.id) {
    const configured = Object.values(
      object(revision?.settingsDocument.conversations),
    ).map(object);
    const installs =
      await storage.repositories.providerAccounts.listConversationInstalls(
        appId,
        agent.id,
      );
    const ids = new Set(
      installs
        .filter(
          (entry) =>
            entry.id.startsWith(`onboarding-install:${setup.id}:`) &&
            entry.status === 'active' &&
            !entry.threadId &&
            entry.providerAccountId === account.id,
        )
        .map((entry) => entry.conversationId),
    );
    if (conversation) ids.add(conversation.id);
    for (const id of ids) {
      const first = id === setup.conversationId;
      const item = first
        ? conversation
        : await storage.repositories.conversations.getConversation(id);
      if (
        item?.appId !== appId ||
        item.providerAccountId !== account.id ||
        (item.kind !== 'direct' &&
          item.kind !== 'group' &&
          item.kind !== 'channel')
      )
        continue;
      const binding = first
        ? approvers.find((entry) => entry.personId === setup.approverPersonId)
        : (
            await storage.repositories.conversations.listConversationApprovers(
              id,
            )
          )[0];
      const settings = configured.find(
        (entry) =>
          entry.provider_account === account.id &&
          entry.external_id === item.externalRef?.value,
      );
      const allow = object(settings?.sender_policy).allow;
      const row = {
        id: item.id,
        title: item.title ?? '',
        externalConversationId: item.externalRef?.value ?? '',
        kind: item.kind,
        approverExternalUserId: binding?.externalUserId ?? null,
        replyAllowedExternalUserIds: Array.isArray(allow)
          ? allow.filter((id): id is string => typeof id === 'string')
          : [],
      };
      if (first) result.conversation = row;
      else result.conversations.push(row);
    }
    result.conversations.sort((a, b) => a.title.localeCompare(b.title));
    if (result.conversation) result.conversations.unshift(result.conversation);
  }
  if (validModel && validWorkspace && validAssignment)
    result.step = 'verification';
  const verification = await new PostgresOnboardingVerificationRepository(
    storage.service.db,
  ).latest({ appId, setupId: setup.id });
  const currentVerification =
    verification?.setupId === setup.id &&
    verification?.setupVersion === setup.version &&
    verification.agentId === agent.id &&
    verification.providerAccountId === account?.id &&
    verification.conversationId === conversation?.id;
  if (verification && currentVerification)
    result.verification = {
      id: verification.id,
      status: verification.status,
      projectionStatus: verification.projectionStatus,
      expiresAt: verification.expiresAt,
    };
  if (
    result.step === 'verification' &&
    setup.completedAt &&
    currentVerification &&
    verification?.status === 'completed' &&
    verification.projectionStatus === 'applied'
  )
    result.step = 'complete';
  sendJson(input.res, 200, result);
}
