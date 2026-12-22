import { PostgresAgentDeletionRepository } from '@core/adapters/storage/postgres/repositories/agent-deletion-repository.postgres.js';
import { PostgresCanonicalGraphRepository } from '@core/adapters/storage/postgres/repositories/canonical-graph-repository.postgres.js';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import { PostgresSettingsRevisionRepository } from '@core/adapters/storage/postgres/repositories/settings-revision-repository.postgres.js';
import { deleteAgent } from '@core/application/agents/delete-agent.js';
import { removeAgentFromRuntimeSettings } from '@core/config/settings/agent-settings-removal.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
} from '@core/config/settings/runtime-settings.js';
import { settingsToRevisionDocument } from '@core/config/settings/settings-revision-document.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';

import type { PostgresIntegrationRuntime } from './postgres-integration-runtime.js';

export type PeopleRolesFixture = {
  employees: { id: string; name: string }[];
  deletedEmployee: { id: string; name: string };
  workspaceName: string;
  channelName: string;
  channelId: string;
  directId: string;
  approver: { id: string; name: string };
  member: { id: string; name: string };
  hosted: { id: string; name: string };
  servicePersonIds: string[];
  approverChannelAt: string;
  approverDirectAt: string;
  memberChannelAt: string;
};

/**
 * Seeds the People page roles story through the real repositories: two live
 * AI employees and one deleted one, a Slack workspace with a channel and a
 * direct chat, an approver, a channel member and a hosted sign-in person.
 */
export async function seedPeopleRoles(
  runtime: PostgresIntegrationRuntime,
  options: { appId?: string; now?: string } = {},
): Promise<PeopleRolesFixture> {
  const appId = (options.appId ?? 'default') as AppId;
  const now = options.now ?? new Date().toISOString();
  const db = runtime.service.db;
  const definitions = [
    { folder: 'roles-donna', name: 'Donna Rolecheck' },
    { folder: 'roles-harvey', name: 'Harvey Rolecheck' },
    { folder: 'roles-leaver', name: 'Leaver Rolecheck' },
  ];
  const settings = createDefaultRuntimeSettings();
  for (const { folder, name } of definitions)
    ensureConfiguredAgent(settings, {
      agentId: folder,
      agentFolder: folder,
      agentName: name,
    });
  await new SettingsDesiredStateService({
    ops: runtime.ops,
    repositories: runtime.repositories,
    clock: { now: () => now },
  }).reconcile(settings);
  const [donna, harvey, leaver] = definitions.map(({ folder, name }) => ({
    id: `agent:${folder}`,
    name,
  }));

  const servicePeople = await db.query.usersPostgres.findMany({
    where: (users, { inArray }) =>
      inArray(
        users.agentId,
        [donna, harvey, leaver].map((employee) => employee.id),
      ),
  });
  if (servicePeople.length !== 3)
    throw new Error('Reconcile did not create the service people.');

  const revisions = new PostgresSettingsRevisionRepository(db);
  const appended = await revisions.appendSettingsRevision({
    appId,
    settingsDocument: settingsToRevisionDocument(settings),
    minReaderVersion: 1,
    createdBy: 'owner',
    now,
  });
  if (appended.status !== 'appended')
    throw new Error('The settings revision was not appended.');
  const before = structuredClone(settings);
  removeAgentFromRuntimeSettings(settings, 'roles-leaver');
  await deleteAgent({
    appId,
    agentId: leaver.id as AgentId,
    folder: 'roles-leaver',
    defaultAgentId: 'agent:main_agent' as AgentId,
    keep: [],
    expectedSettingsRevision: appended.revision.revision,
    settingsDocument: settingsToRevisionDocument(settings),
    minReaderVersion: 1,
    createdBy: 'owner',
    actor: { kind: 'system', source: 'console-owner' },
    now,
    browserProfiles: [],
    providerAccounts: before.providerAccounts,
    repository: new PostgresAgentDeletionRepository(db),
  });

  const providerAccountId = 'channel-providerAccount:people-roles:slack';
  const workspaceName = 'KnackLabs Rolecheck';
  await runtime.repositories.providerAccounts.saveProviderAccount({
    id: providerAccountId as never,
    appId,
    agentId: donna.id as AgentId,
    providerId: 'slack' as never,
    label: workspaceName,
    status: 'active',
    config: {},
    runtimeSecretRefs: {},
    createdAt: now,
    updatedAt: now,
  });
  const channelId = 'conversation:people-roles:channel';
  const directId = 'conversation:people-roles:direct';
  const channelName = 'support-escalations';
  for (const [id, kind, title] of [
    [channelId, 'channel', channelName],
    [directId, 'direct', null],
  ] as const)
    await runtime.repositories.conversations.saveConversation({
      id: id as never,
      appId,
      providerAccountId: providerAccountId as never,
      externalRef: { kind: 'conversation', value: id },
      kind,
      title,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    } as never);
  const installs: Array<[string, { id: string }, string]> = [
    ['install:people-roles:channel:donna', donna, channelId],
    ['install:people-roles:channel:harvey', harvey, channelId],
    ['install:people-roles:direct:donna', donna, directId],
    // A second install of the same employee on the same chat lists once.
    ['install:people-roles:direct:donna-again', donna, directId],
  ];
  for (const [id, employee, conversationId] of installs)
    await runtime.repositories.providerAccounts.saveConversationInstall({
      id: id as never,
      appId,
      agentId: employee.id as AgentId,
      providerAccountId: providerAccountId as never,
      conversationId: conversationId as never,
      displayName: 'Installed chat title',
      status: 'active',
      senderPolicy: 'provider_native',
      controlPolicy: 'conversation_approvers',
      memoryScope: 'conversation',
      memorySubject: { kind: 'conversation', appId, conversationId },
      permissionPolicyIds: [],
      createdAt: now,
      updatedAt: now,
    } as never);

  const identities = new PostgresPersonIdentityRepository(db);
  const resolve = async (
    provider: string,
    accountId: string,
    externalUserId: string,
    displayName: string,
  ) => {
    const resolved = await identities.resolveIdentity({
      appId,
      provider,
      providerAccountId: accountId,
      externalUserId,
      displayName,
      evidenceType: provider === 'oidc' ? 'web_user' : 'provider_user',
      createIfMissing: true,
    });
    return { id: resolved.personId!, name: displayName };
  };
  const approver = await resolve(
    'slack',
    providerAccountId,
    'U_ROLES_APPROVER',
    'Avery Approverly',
  );
  const member = await resolve(
    'slack',
    providerAccountId,
    'U_ROLES_MEMBER',
    'Morgan Memberly',
  );
  const hosted = await resolve(
    'oidc',
    'https://issuer.example.test',
    'hosted-subject',
    'Jordan Hostedly',
  );
  await runtime.repositories.conversations.replaceConversationApprovers({
    appId,
    conversationId: channelId as never,
    externalUserIds: ['U_ROLES_APPROVER'],
    updatedAt: now,
  });

  const minutesAgo = (minutes: number) =>
    new Date(Date.parse(now) - minutes * 60_000).toISOString();
  // Whole hours keep the People page's relative times stable during a run.
  const approverChannelAt = minutesAgo(180);
  const approverDirectAt = minutesAgo(120);
  const memberChannelAt = minutesAgo(30);
  const graph = new PostgresCanonicalGraphRepository(db);
  for (const [conversationId, externalUserId, timestamp] of [
    [channelId, 'U_ROLES_APPROVER', approverChannelAt],
    [directId, 'U_ROLES_APPROVER', approverDirectAt],
    [channelId, 'U_ROLES_MEMBER', memberChannelAt],
  ])
    await graph.ensureParticipant({
      conversationId,
      providerId: 'slack',
      providerAccountId,
      externalUserId,
      timestamp,
    });

  return {
    employees: [donna, harvey],
    deletedEmployee: leaver,
    workspaceName,
    channelName,
    channelId,
    directId,
    approver,
    member,
    hosted,
    servicePersonIds: servicePeople.map((person) => person.id),
    approverChannelAt,
    approverDirectAt,
    memberChannelAt,
  };
}
