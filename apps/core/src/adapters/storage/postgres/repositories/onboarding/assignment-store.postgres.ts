import { and, eq } from 'drizzle-orm';

import { ApplicationError } from '../../../../../application/common/application-error.js';
import { PersonIdentityService } from '../../../../../application/identity/person-identity-service.js';
import type { OnboardingAssignmentStore } from '../../../../../application/onboarding/assignment-service.js';
import { invalidateOnboardingChoices } from '../../../../../application/onboarding/invalidation.js';
import { replayOnboardingOperation } from '../../../../../application/onboarding/operations.js';
import {
  ConversationAdministrationService,
  type ConversationMembershipValidator,
} from '../../../../../application/provider-conversations/conversation-administration-service.js';
import {
  ConversationInstallControlService,
  type ProviderConversationDiscoveryPort,
} from '../../../../../application/provider-conversations/provider-conversation-control-use-cases.js';
import type { AppId } from '../../../../../domain/app/app.js';
import type { AgentId } from '../../../../../domain/agent/agent.js';
import type { ConversationId } from '../../../../../domain/conversation/conversation.js';
import type { OnboardingAssignmentSettingsEditor } from '../../../../../domain/onboarding/ports.js';
import type { Conversation } from '../../../../../domain/conversation/conversation.js';
import type { OnboardingOperationResult } from '../../../../../domain/onboarding/types.js';
import type {
  ConversationInstall,
  ProviderAccountId,
} from '../../../../../domain/provider/provider.js';
import { nowIso } from '../../../../../shared/time/datetime.js';
import { onboardingSetupsPostgres } from '../../schema/onboarding.js';
import type { CanonicalDb } from '../canonical-graph-repository.postgres.js';
import { PostgresAgentRepository } from '../agent-repository.postgres.js';
import {
  PostgresConversationRepository,
  PostgresProviderAccountRepository,
} from '../domain-repositories.postgres.js';
import { PostgresPersonIdentityRepository } from '../person-identity-repository.postgres.js';
import { PostgresSettingsRevisionRepository } from '../settings-revision-repository.postgres.js';
import { PostgresOnboardingOperationRepository } from './operation-repository.postgres.js';
import { PostgresOnboardingSetupRepository } from './setup-repository.postgres.js';

export class PostgresOnboardingAssignmentStore implements OnboardingAssignmentStore {
  constructor(
    private readonly db: CanonicalDb,
    private readonly membership: ConversationMembershipValidator,
    private readonly editSettings: OnboardingAssignmentSettingsEditor,
    private readonly discovery: Pick<
      ProviderConversationDiscoveryPort,
      'checkMembership'
    >,
  ) {}

  async save(input: Parameters<OnboardingAssignmentStore['save']>[0]) {
    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ id: onboardingSetupsPostgres.id })
        .from(onboardingSetupsPostgres)
        .where(
          and(
            eq(onboardingSetupsPostgres.id, input.setupId),
            eq(onboardingSetupsPostgres.appId, input.appId),
          ),
        )
        .for('update');
      if (!locked)
        throw new ApplicationError(
          'NOT_FOUND',
          'Employee setup not found. Resume setup and retry.',
        );
      const setups = new PostgresOnboardingSetupRepository(tx);
      const operations = new PostgresOnboardingOperationRepository(tx);
      const operation = await operations.get(input);
      if (operation)
        return replayOnboardingOperation(operation, input.requestHash);
      const setup = (await setups.getByAppId(input.appId))!;
      if (
        setup.version !== input.expectedVersion ||
        !setup.providerAccountId ||
        !setup.workspaceChoiceFingerprint
      ) {
        throw new ApplicationError(
          'CONFLICT',
          'Setup changed. Resume the saved workspace and retry.',
        );
      }
      const appId = input.appId as AppId;
      const agentId = setup.agentId as AgentId;
      const accounts = new PostgresProviderAccountRepository(tx);
      const conversations = new PostgresConversationRepository(tx);
      let conversation = input.conversationId
        ? await conversations.getConversation(
            input.conversationId as ConversationId,
          )
        : null;
      const account = await accounts.getProviderAccount(
        setup.providerAccountId as ProviderAccountId,
      );
      if (
        !account ||
        account.appId !== appId ||
        account.agentId !== agentId ||
        account.status !== 'active'
      ) {
        throw new ApplicationError(
          'INVALID_REQUEST',
          'Choose an active conversation in the connected workspace.',
        );
      }
      if (input.conversationId && !conversation)
        throw new ApplicationError(
          'INVALID_REQUEST',
          'Choose a conversation in the connected workspace.',
        );
      if (
        conversation &&
        (conversation.appId !== appId ||
          conversation.providerAccountId !== account.id ||
          (input.externalConversationId &&
            conversation.externalRef?.value !== input.externalConversationId))
      )
        throw new ApplicationError(
          'INVALID_REQUEST',
          'Choose a conversation in the connected workspace.',
        );
      const externalId =
        input.externalConversationId ?? conversation?.externalRef?.value;
      if (!externalId)
        throw new ApplicationError(
          'UNAVAILABLE',
          'Conversation membership could not be checked. Retry setup.',
        );
      const selected = await this.discovery.checkMembership({
        providerAccount: account,
        conversationId: externalId,
      });
      if (!selected.joined || (selected.status && selected.status !== 'active'))
        throw new ApplicationError(
          'INVALID_REQUEST',
          'Join this public channel, or invite the bot to a private channel, then retry.',
        );
      const canonical = await conversations.getConversationByExternalRef({
        appId,
        providerId: account.providerId,
        providerAccountId: account.id,
        externalConversationId: selected.externalId,
        includeInactive: true,
      });
      const materializedAt = nowIso();
      conversation = {
        id:
          canonical?.id ??
          (`conversation:${account.id}:${selected.externalId}` as ConversationId),
        appId,
        providerAccountId: account.id,
        externalRef: selected.externalRef ?? {
          kind: 'conversation',
          value: selected.externalId,
        },
        kind: selected.kind,
        title: selected.title,
        status: 'active',
        createdAt: canonical?.createdAt ?? materializedAt,
        updatedAt: materializedAt,
      };
      await conversations.saveConversation(conversation);
      const conversationId = conversation.id;
      const revisions = new PostgresSettingsRevisionRepository(tx);
      const latest = await revisions.getLatestSettingsRevision(appId);
      if (!latest)
        throw new ApplicationError(
          'CONFLICT',
          'Saved settings are unavailable. Resume setup and retry.',
        );
      let approver = input.approverUserId;
      if (conversation.kind === 'direct') {
        try {
          approver =
            (await this.membership.resolveDirectConversationCounterpart?.({
              providerId: account.providerId,
              providerAccount: account,
              conversation,
              userIds: [],
            })) ?? undefined;
        } catch {
          throw new ApplicationError(
            'UNAVAILABLE',
            'The direct message member could not be checked. Verify provider access and retry.',
          );
        }
      }
      if (!approver)
        throw new ApplicationError(
          'INVALID_REQUEST',
          'Choose a verified conversation member as approver.',
        );
      const now = nowIso();
      const identity = new PersonIdentityService(
        new PostgresPersonIdentityRepository(tx),
      );
      const administration = new ConversationAdministrationService(
        { providerAccounts: accounts, conversations },
        this.membership,
        identity.resolve.bind(identity),
      );
      await administration.replaceControlAllowlist({
        appId,
        conversationId,
        userIds: [approver],
        updatedAt: now,
      });
      const principal =
        await conversations.resolveConversationApproverPrincipal({
          appId,
          conversationId,
          externalUserId: approver,
        });
      if (!principal)
        throw new ApplicationError(
          'INVALID_REQUEST',
          'The approver could not be recognized. Verify the member and retry.',
        );
      const allow = input.replyUserIds.length
        ? [...new Set([...input.replyUserIds, approver])].sort()
        : ('*' as const);
      const ownId =
        `onboarding-install:${setup.id}:${conversation.id}` as ConversationInstall['id'];
      const existing = await accounts.getConversationInstall({
        appId,
        agentId,
        conversationId,
        exactThreadId: true,
      });
      const owned = !existing || existing.id === ownId;
      if (existing && !owned && existing.status !== 'active') {
        throw new ApplicationError(
          'CONFLICT',
          'This conversation installation is disabled. Choose an active conversation.',
        );
      }
      const controls = new ConversationInstallControlService({
        agents: new PostgresAgentRepository(tx),
        providerAccounts: accounts,
        conversations,
        ids: { generate: () => ownId },
        clock: { now: () => now },
      });
      let previousInstallation: ConversationInstall | undefined;
      let previousConversation: Conversation | undefined;
      if (
        setup.conversationId !== conversationId &&
        setup.installationCreatedByOnboarding &&
        setup.installationId &&
        setup.conversationId
      ) {
        const previous = (
          await accounts.listConversationInstalls(appId, agentId)
        ).find((install) => install.id === setup.installationId);
        if (
          previous &&
          previous.conversationId === setup.conversationId &&
          !previous.threadId
        ) {
          await controls.disable({
            appId,
            agentId,
            conversationId: previous.conversationId,
          });
          previousInstallation = previous;
          previousConversation =
            (await conversations.getConversation(previous.conversationId)) ??
            undefined;
        }
      }
      const install =
        existing?.status === 'active'
          ? existing
          : await controls.enable({
              appId,
              agentId,
              conversationId,
              patch: {
                providerAccountId: account.id,
                memoryScope: 'conversation',
              },
            });
      const document = this.editSettings({
        setupId: setup.id,
        document: latest.settingsDocument,
        conversation,
        installation: install,
        installationCreatedByOnboarding: owned,
        previousInstallation,
        previousConversation,
        approverUserId: approver,
        replyUserIds: allow,
        now,
      });
      if (!document)
        throw new ApplicationError(
          'CONFLICT',
          'Saved settings changed. Resume setup and retry.',
        );
      let saved = setup;
      const choices = invalidateOnboardingChoices(setup, {
        kind: 'assignment',
        approverUserId: approver,
        replyUserIds: allow === '*' ? [] : allow,
        conversationId,
        installationId: install.id,
        installationCreatedByOnboarding: owned,
        approverPersonId: principal.personId,
      });
      if (choices) {
        const updated = await setups.updateChoices({
          ...input,
          choices,
          now,
        });
        if (!updated)
          throw new ApplicationError(
            'CONFLICT',
            'Setup changed. Reload and retry.',
          );
        saved = updated;
        const revision = await revisions.appendSettingsRevisionWithExecutor(
          tx,
          {
            appId,
            settingsDocument: document,
            minReaderVersion: latest.minReaderVersion,
            createdBy: input.actorId,
            expectedRevision: latest.revision,
            now,
            note: 'Assign the first employee and its reply list',
          },
        );
        if (revision.status !== 'appended')
          throw new ApplicationError(
            'CONFLICT',
            'Settings changed. Reload and retry.',
          );
      }
      const result: OnboardingOperationResult = {
        setupId: setup.id,
        setupVersion: saved.version,
        agentId,
        providerAccountId: account.id,
        conversationId,
        installationId: install.id,
      };
      const receipt = await operations.record({
        ...input,
        resultJson: result,
        createdAt: now,
      });
      if (receipt.outcome === 'conflict')
        throw new ApplicationError(
          'IDEMPOTENCY_CONFLICT',
          'This request key was already used. Start a new request.',
        );
      return receipt.operation.resultJson;
    });
  }
}
