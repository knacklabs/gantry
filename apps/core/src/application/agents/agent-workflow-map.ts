import type { Agent } from '../../domain/agent/agent.js';
import type { AppId } from '../../domain/app/app.js';
import type {
  AgentConfigRepository,
  ProviderAccountRepository,
  ConversationRepository,
} from '../../domain/ports/repositories.js';
import type { RuntimeJobRepository } from '../../domain/repositories/ops-repo.js';
import { listModelCatalogEntries } from '../../shared/model-catalog.js';
import type { PersonIdentityRepository } from '../identity/person-identity-service.js';
import type { AgentCapabilityAdministrationService } from './agent-capability-administration-service.js';

export type WorkflowRelationship =
  | {
      id: string;
      kind: 'conversation';
      title: string;
      providerLabel: string;
      status: string;
    }
  | {
      id: string;
      kind: 'job';
      name: string;
      schedule: string;
      status: string;
      nextRun: string | null;
    }
  | {
      id: string;
      kind: 'model';
      alias: string;
      displayName: string;
      provider: string;
    }
  | {
      id: string;
      kind: 'skill' | 'mcp_server';
      name: string;
      sourceStatus: string;
    }
  | {
      id: string;
      kind: 'approver';
      displayName: string;
      conversationId: string;
      conversation: string;
    };

export async function buildAgentWorkflowMap(
  storage: {
    repositories: {
      agentConfigs: AgentConfigRepository;
      providerAccounts: ProviderAccountRepository;
      conversations: ConversationRepository;
    };
    ops: RuntimeJobRepository;
  },
  appId: AppId,
  agent: Agent,
  capabilities: AgentCapabilityAdministrationService,
  people: Pick<PersonIdentityRepository, 'getPerson'>,
): Promise<{ relationships: WorkflowRelationship[] }> {
  const [config, installs, conversations, accounts, jobs, sources] =
    await Promise.all([
      agent.currentConfigVersionId
        ? storage.repositories.agentConfigs.getConfigVersion(
            agent.currentConfigVersionId,
          )
        : null,
      storage.repositories.providerAccounts.listConversationInstalls(
        appId,
        agent.id,
      ),
      storage.repositories.conversations.listConversations({ appId }),
      storage.repositories.providerAccounts.listProviderAccounts(appId),
      storage.ops.listJobs({ appId, agentId: agent.id }),
      capabilities.getSources({ appId, agentId: agent.id }),
    ]);
  const conversationById = new Map(
    conversations.map((conversation) => [conversation.id, conversation]),
  );
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const conversationIds = installs.map((install) => install.conversationId);
  // Storage keeps an empty external user id to record a cleared approver list.
  const approvers = (
    conversationIds.length
      ? await storage.repositories.conversations.listConversationApproversForConversations(
          conversationIds,
        )
      : []
  ).filter((approver) => approver.externalUserId !== '');
  const personIds = [
    ...new Set(
      approvers.flatMap((approver) =>
        approver.personId ? [approver.personId] : [],
      ),
    ),
  ];
  const resolvedPeople = await Promise.all(
    personIds.map((id) => people.getPerson(appId, id)),
  );
  const personById = new Map(
    resolvedPeople.flatMap((person) =>
      person ? [[person.personId, person] as const] : [],
    ),
  );
  const configuredAlias = config?.modelAliasSnapshot ?? null;
  const model = configuredAlias
    ? listModelCatalogEntries().find(
        (entry) => entry.recommendedAlias === configuredAlias,
      )
    : undefined;

  const relationships: WorkflowRelationship[] = [
    ...installs.map((install) => {
      const conversation = conversationById.get(install.conversationId);
      const account = accountById.get(install.providerAccountId);
      return {
        id: String(install.id),
        kind: 'conversation' as const,
        title: conversation?.title ?? install.displayName,
        providerLabel: account
          ? `${account.label} · ${String(account.providerId)}`
          : 'Channel account unavailable',
        status: install.status,
      };
    }),
    ...jobs.map((job) => ({
      id: job.id,
      kind: 'job' as const,
      name: job.name,
      schedule: `${job.schedule_type} · ${job.schedule_value}`,
      status: job.status,
      nextRun:
        job.next_run === null ? null : new Date(job.next_run).toISOString(),
    })),
    ...(configuredAlias
      ? [
          {
            id: `model:${configuredAlias}`,
            kind: 'model' as const,
            alias: configuredAlias,
            displayName: model?.displayName ?? configuredAlias,
            provider: model?.modelRoute.label ?? 'Configured model',
          },
        ]
      : []),
    ...sources.sources.skills.map((skill) => ({
      id: String(skill.id),
      kind: 'skill' as const,
      name: skill.name ?? String(skill.id),
      sourceStatus: skill.status ?? 'installed',
    })),
    ...sources.sources.mcpServers.map((server) => ({
      id: String(server.id),
      kind: 'mcp_server' as const,
      name: server.name ?? String(server.id),
      sourceStatus: server.status ?? 'disabled',
    })),
    ...approvers.map((approver) => {
      const person = approver.personId
        ? personById.get(approver.personId)
        : undefined;
      const alias = approver.aliasId
        ? person?.aliases?.find(
            (candidate) => candidate.id === approver.aliasId,
          )
        : undefined;
      return {
        id: String(approver.id),
        kind: 'approver' as const,
        displayName:
          person?.displayName ?? alias?.displayName ?? approver.externalUserId,
        conversationId: approver.conversationId,
        conversation:
          conversationById.get(approver.conversationId)?.title ??
          String(approver.conversationId),
      };
    }),
  ];

  const order: Record<WorkflowRelationship['kind'], number> = {
    conversation: 0,
    job: 1,
    model: 2,
    skill: 3,
    mcp_server: 4,
    approver: 5,
  };
  relationships.sort(
    (left, right) =>
      order[left.kind] - order[right.kind] ||
      relationshipLabel(left).localeCompare(relationshipLabel(right)) ||
      left.id.localeCompare(right.id),
  );
  return { relationships };
}

function relationshipLabel(relationship: WorkflowRelationship): string {
  if (relationship.kind === 'conversation') return relationship.title;
  if (relationship.kind === 'job') return relationship.name;
  if (relationship.kind === 'model') return relationship.displayName;
  if (relationship.kind === 'approver') return relationship.displayName;
  return relationship.name;
}
