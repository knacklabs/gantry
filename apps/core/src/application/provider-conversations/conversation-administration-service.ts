import type { AppId } from '../../domain/app/app.js';
import type { AgentId } from '../../domain/agent/agent.js';
import type { PrincipalRef } from '../../domain/identity/principal-ref.js';
import type {
  ProviderAccount,
  ProviderAccountId,
  ProviderId,
} from '../../domain/provider/provider.js';
import type {
  Conversation,
  ConversationId,
} from '../../domain/conversation/conversation.js';
import { canonicalConversationThreadId } from '../../domain/conversation/conversation.js';
import type {
  ProviderAccountRepository,
  ConversationRepository,
} from '../../domain/ports/repositories.js';
import { ApplicationError } from '../common/application-error.js';
import type { PersonIdentityService } from '../identity/person-identity-service.js';
import { identityResolvedEvent } from '../identity/identity-runtime-events.js';

export interface ConversationMembershipValidationInput {
  providerId: ProviderId;
  providerAccount: ProviderAccount;
  conversation: Conversation;
  userIds: string[];
}

export interface ConversationMembershipValidationResult {
  validUserIds: string[];
  invalidUserIds: string[];
  reason?: string;
}

export interface ConversationMemberPageInput extends ConversationMembershipValidationInput {
  cursor?: string;
  limit: number;
}

export interface ConversationMemberPage {
  members: string[];
  nextCursor: string | null;
}

export interface ConversationPerson {
  externalUserId: string;
  displayName: string;
  handle?: string;
  avatarUrl?: string;
}

export interface MemberDescription {
  people: ConversationPerson[];
  namesStatus: 'shown' | 'needs_permission' | 'unavailable';
}

export interface ConversationMembershipValidator {
  describeMembers?(input: {
    providerAccount: ProviderAccount;
    externalUserIds: string[];
    refresh?: boolean;
  }): Promise<MemberDescription | null>;
  resolveDirectConversationCounterpart?(
    input: ConversationMembershipValidationInput,
  ): Promise<string | null>;
  validateControlApprovers(
    input: ConversationMembershipValidationInput,
  ): Promise<ConversationMembershipValidationResult>;
  listConversationMemberIds?(
    input: ConversationMemberPageInput,
  ): Promise<ConversationMemberPage | null>;
}

export interface ConversationAdminSummary {
  controlAllowlist: { userIds: string[] };
}

/**
 * The chat-app user ids that may answer this conversation's approval
 * requests: every participant of a one-to-one chat, otherwise the people
 * chosen as approvers.
 */
export async function listControlApproverUserIds(
  conversations: Pick<
    ConversationRepository,
    'listParticipantExternalUserIds' | 'listConversationApprovers'
  >,
  conversation: Conversation,
): Promise<string[]> {
  if (conversation.kind === 'direct') {
    return conversations.listParticipantExternalUserIds(conversation.id);
  }
  const approvers = await conversations.listConversationApprovers(
    conversation.id,
  );
  return approvers.map((approver) => approver.externalUserId);
}

export class ConversationAdministrationService {
  constructor(
    private readonly repositories: {
      providerAccounts: ProviderAccountRepository;
      conversations: ConversationRepository;
    },
    private readonly membershipValidator?: ConversationMembershipValidator,
    private readonly resolveIdentity?: PersonIdentityService['resolve'],
  ) {}

  async getAdminSummary(input: {
    appId: AppId;
    conversationId: ConversationId;
  }): Promise<ConversationAdminSummary> {
    const { conversation } = await this.requireConversation(input);
    const approvers =
      await this.repositories.conversations.listConversationApprovers(
        conversation.id,
      );
    return {
      controlAllowlist: {
        userIds: approvers.map((approver) => approver.externalUserId),
      },
    };
  }

  async replaceControlAllowlist(input: {
    appId: AppId;
    conversationId: ConversationId;
    userIds: string[];
    updatedAt: string;
  }): Promise<{ userIds: string[] }> {
    const userIds = normalizeUserIds(input.userIds);
    const validation = await this.validateControlAllowlist(input);
    if (validation.invalidUserIds.length > 0) {
      throw new ApplicationError(
        'INVALID_CONTROL_ALLOWLIST',
        [
          'Control approvers must be members of the conversation.',
          `Invalid: ${validation.invalidUserIds.join(', ')}`,
          validation.reason,
        ]
          .filter(Boolean)
          .join(' '),
      );
    }
    const { conversation, providerAccount } =
      await this.requireConversation(input);
    if (this.resolveIdentity) {
      for (const externalUserId of userIds) {
        const known =
          await this.repositories.conversations.resolveConversationApproverPrincipal(
            {
              appId: input.appId,
              conversationId: conversation.id,
              externalUserId,
            },
          );
        if (known) continue;
        const identity = await this.resolveIdentity(
          {
            appId: input.appId,
            provider: String(providerAccount.providerId),
            providerAccountId: providerAccount.id,
            externalUserId,
            evidenceType: 'provider_user',
            createIfMissing: true,
          },
          (resolved) =>
            identityResolvedEvent({
              appId: input.appId,
              source: 'control_api',
              provider: String(providerAccount.providerId),
              providerAccountId: providerAccount.id,
              evidenceType: 'provider_user',
              status: resolved.status,
              personId: resolved.personId,
              verificationStatus: resolved.verificationStatus,
              memoryHydrationEligible: resolved.memoryHydrationEligible,
              conversationJid: conversation.id,
            }),
        );
        if (!identity.personId || identity.isServicePerson) {
          throw new ApplicationError(
            'INVALID_CONTROL_ALLOWLIST',
            'The verified conversation member could not be recognized as an active person.',
          );
        }
      }
    }
    const rows =
      await this.repositories.conversations.replaceConversationApprovers({
        appId: input.appId,
        conversationId: conversation.id,
        externalUserIds: userIds,
        updatedAt: input.updatedAt,
      });
    return { userIds: rows.map((row) => row.externalUserId) };
  }

  async validateControlAllowlist(input: {
    appId: AppId;
    conversationId: ConversationId;
    userIds: string[];
  }): Promise<ConversationMembershipValidationResult> {
    const { conversation, providerAccount } =
      await this.requireConversation(input);
    const userIds = normalizeUserIds(input.userIds);
    const invalidShape = userIds.filter((id) => !isValidExternalUserId(id));
    if (invalidShape.length > 0) {
      throw new ApplicationError(
        'INVALID_REQUEST',
        `Invalid control approver user ids: ${invalidShape.join(', ')}`,
      );
    }
    if (!userIds.length) {
      return { validUserIds: [], invalidUserIds: [] };
    }
    return this.validateMembership({
      providerId: providerAccount.providerId,
      providerAccount,
      conversation,
      userIds,
    });
  }

  async listConversationMemberIds(
    input: {
      appId: AppId;
      conversationId: ConversationId;
      cursor?: string;
      limit: number;
    },
    selection?: {
      conversation: Conversation;
      providerAccount: ProviderAccount;
    },
  ): Promise<ConversationMemberPage> {
    if (
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 1000
    ) {
      throw new ApplicationError(
        'INVALID_REQUEST',
        'Member page limit must be between 1 and 1000.',
      );
    }
    const { conversation, providerAccount } =
      selection ?? (await this.requireConversation(input));
    if (
      conversation.appId !== input.appId ||
      providerAccount.appId !== input.appId ||
      conversation.providerAccountId !== providerAccount.id ||
      conversation.id !== input.conversationId
    )
      throw new ApplicationError(
        'INVALID_REQUEST',
        'Choose a conversation in the connected workspace.',
      );
    if (!this.membershipValidator?.listConversationMemberIds) {
      throw new ApplicationError(
        'NOT_IMPLEMENTED',
        'Conversation member lists are not available for this provider.',
      );
    }
    let page: ConversationMemberPage | null;
    try {
      page = await this.membershipValidator.listConversationMemberIds({
        providerId: providerAccount.providerId,
        providerAccount,
        conversation,
        userIds: [],
        cursor: input.cursor,
        limit: input.limit,
      });
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw new ApplicationError(
        'UNAVAILABLE',
        'Conversation members could not be loaded. Verify the account and retry.',
      );
    }
    if (page === null) {
      throw new ApplicationError(
        'NOT_IMPLEMENTED',
        'Conversation member lists are not available for this provider.',
      );
    }
    return page;
  }

  async describeMembers(input: {
    providerAccount: ProviderAccount;
    externalUserIds: string[];
    refresh?: boolean;
  }): Promise<MemberDescription> {
    return (
      (await this.membershipValidator?.describeMembers?.(input)) ?? {
        people: input.externalUserIds.map((externalUserId) => ({
          externalUserId,
          displayName: externalUserId,
        })),
        namesStatus: 'unavailable',
      }
    );
  }

  async listConversationMembers(
    input: {
      appId: AppId;
      conversationId: ConversationId;
      cursor?: string;
      limit: number;
      refresh?: boolean;
    },
    selection?: {
      conversation: Conversation;
      providerAccount: ProviderAccount;
    },
  ) {
    const selected = selection ?? (await this.requireConversation(input));
    const page = await this.listConversationMemberIds(input, selected);
    const { people, namesStatus } = await this.describeMembers({
      providerAccount: selected.providerAccount,
      externalUserIds: page.members,
      refresh: input.refresh,
    });
    return { members: people, namesStatus, nextCursor: page.nextCursor };
  }

  async describeApprovers(input: {
    appId: AppId;
    conversationId: ConversationId;
    refresh?: boolean;
  }) {
    const { conversation, providerAccount } =
      await this.requireConversation(input);
    const saved =
      await this.repositories.conversations.listConversationApprovers(
        conversation.id,
      );
    const { people, namesStatus } = await this.describeMembers({
      providerAccount,
      externalUserIds: saved.map((approver) => approver.externalUserId),
      refresh: input.refresh,
    });
    return { approvers: people, namesStatus };
  }

  async isControlApproverAllowed(input: {
    appId: AppId;
    providerId: ProviderId;
    providerAccountId: ProviderAccountId;
    agentId: AgentId;
    conversationJid: string;
    threadId?: string;
    userId: string;
  }): Promise<boolean> {
    const userId = input.userId.trim();
    if (!userId) return false;
    const conversation = await this.findConversationForJid(input);
    if (!conversation) return false;
    if (conversation.providerAccountId !== input.providerAccountId)
      return false;
    const threadId = canonicalConversationThreadId({
      conversation,
      threadId: input.threadId,
    });
    const install =
      await this.repositories.providerAccounts.getConversationInstall({
        appId: input.appId,
        agentId: input.agentId,
        conversationId: conversation.id,
        ...(threadId ? { threadId } : {}),
      });
    if (!install || install.status !== 'active') return false;
    const approverUserIds = await listControlApproverUserIds(
      this.repositories.conversations,
      conversation,
    );
    if (!approverUserIds.includes(userId)) {
      return false;
    }
    const providerAccount =
      await this.repositories.providerAccounts.getProviderAccount(
        conversation.providerAccountId,
      );
    if (!providerAccount) return false;
    const validation = await this.validateMembership({
      providerId: providerAccount.providerId,
      providerAccount,
      conversation,
      userIds: [userId],
    });
    return validation.validUserIds.includes(userId);
  }

  async resolveControlApproverPrincipal(input: {
    appId: AppId;
    providerId: ProviderId;
    providerAccountId: ProviderAccountId;
    agentId: AgentId;
    conversationJid: string;
    threadId?: string;
    userId: string;
  }): Promise<PrincipalRef | null> {
    if (!(await this.isControlApproverAllowed(input))) return null;
    const conversation = await this.findConversationForJid(input);
    if (!conversation) return null;
    const identity =
      await this.repositories.conversations.resolveConversationApproverPrincipal(
        {
          appId: input.appId,
          conversationId: conversation.id,
          externalUserId: input.userId.trim(),
        },
      );
    if (!identity) return null;
    return {
      kind: 'human',
      personId: identity.personId,
      ...(identity.aliasId ? { aliasId: identity.aliasId } : {}),
    };
  }

  private async requireConversation(input: {
    appId: AppId;
    conversationId: ConversationId;
  }): Promise<{
    conversation: Conversation;
    providerAccount: ProviderAccount;
  }> {
    const conversation = await this.repositories.conversations.getConversation(
      input.conversationId,
    );
    if (!conversation || conversation.appId !== input.appId) {
      throw new ApplicationError('NOT_FOUND', 'Conversation not found');
    }
    const providerAccount =
      await this.repositories.providerAccounts.getProviderAccount(
        conversation.providerAccountId,
      );
    if (!providerAccount || providerAccount.appId !== input.appId) {
      throw new ApplicationError('NOT_FOUND', 'provider account not found');
    }
    return { conversation, providerAccount };
  }

  private async validateMembership(
    input: ConversationMembershipValidationInput,
  ): Promise<ConversationMembershipValidationResult> {
    const providerId = String(input.providerId);
    if (
      providerId === 'app' ||
      providerId === 'web' ||
      providerId === 'local'
    ) {
      return this.validateKnownConversationParticipants(input);
    }
    if (this.membershipValidator) {
      return this.membershipValidator.validateControlApprovers(input);
    }
    return this.validateKnownConversationParticipants(input);
  }

  private async validateKnownConversationParticipants(
    input: ConversationMembershipValidationInput,
  ): Promise<ConversationMembershipValidationResult> {
    const knownMembers = new Set(
      await this.repositories.conversations.listParticipantExternalUserIds(
        input.conversation.id,
      ),
    );
    return {
      validUserIds: input.userIds.filter((id) => knownMembers.has(id)),
      invalidUserIds: input.userIds.filter((id) => !knownMembers.has(id)),
      reason:
        knownMembers.size === 0
          ? 'No conversation participant records are available.'
          : undefined,
    };
  }

  private async findConversationForJid(input: {
    appId: AppId;
    providerId: ProviderId;
    providerAccountId: ProviderAccountId;
    conversationJid: string;
  }): Promise<Conversation | null> {
    const direct = await this.repositories.conversations.getConversation(
      `conversation:${input.conversationJid}` as ConversationId,
    );
    if (
      direct?.appId === input.appId &&
      direct.providerAccountId === input.providerAccountId &&
      direct.status === 'active'
    ) {
      return direct;
    }
    const candidates = conversationExternalRefCandidates({
      providerId: String(input.providerId),
      conversationJid: input.conversationJid,
    });
    for (const candidate of candidates) {
      const conversation =
        await this.repositories.conversations.getConversationByExternalRef({
          appId: input.appId,
          providerId: input.providerId,
          providerAccountId: input.providerAccountId,
          externalConversationId: candidate,
        });
      if (conversation) return conversation;
    }
    return null;
  }
}

function conversationExternalRefCandidates(input: {
  providerId: string;
  conversationJid: string;
}): string[] {
  const candidates = new Set<string>();
  const jid = input.conversationJid.trim();
  if (!jid) return [];
  candidates.add(jid);
  const providerPrefix = `${input.providerId.trim().toLowerCase()}:`;
  if (providerPrefix !== ':' && jid.startsWith(providerPrefix)) {
    candidates.add(jid.slice(providerPrefix.length));
  }
  const separator = jid.indexOf(':');
  if (separator > 0) {
    candidates.add(jid.slice(separator + 1));
  }
  return [...candidates].filter(Boolean);
}

function normalizeUserIds(userIds: string[]): string[] {
  return [
    ...new Set(
      userIds
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b));
}

function isValidExternalUserId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(value);
}
