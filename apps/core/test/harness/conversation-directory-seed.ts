import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';

import type { PeopleRolesFixture } from './people-roles-seed.js';
import type { PostgresIntegrationRuntime } from './postgres-integration-runtime.js';

export type ConversationDirectoryFixture = {
  supportEscalations: { id: string; title: string };
  directChat: { id: string };
  dealRoom: { id: string; title: string };
  lenaOps: { id: string; title: string };
  oldImports: { id: string; title: string };
};

/**
 * Adds the Conversations list cases to the People roles seed: a deal room
 * where one employee works through a route row, one install is disabled and
 * an offboarded employee still has an active install; a Telegram chat whose
 * account label only repeats the chat app and that has no employee; and a
 * chat whose account is gone.
 */
export async function seedConversationDirectory(
  runtime: PostgresIntegrationRuntime,
  roles: PeopleRolesFixture,
  options: { appId?: string; now?: string } = {},
): Promise<ConversationDirectoryFixture> {
  const appId = (options.appId ?? 'default') as AppId;
  const now = options.now ?? new Date().toISOString();
  const [donna, harvey] = roles.employees;
  const slackAccountId = 'channel-providerAccount:people-roles:slack';
  const telegramAccountId = 'channel-providerAccount:directory:telegram';
  await runtime.repositories.providerAccounts.saveProviderAccount({
    id: telegramAccountId as never,
    appId,
    agentId: donna!.id as AgentId,
    providerId: 'telegram' as never,
    label: 'telegram',
    status: 'active',
    config: {},
    runtimeSecretRefs: {},
    createdAt: now,
    updatedAt: now,
  });

  // The People roles seed removes its deleted employee's row. An offboarded
  // employee that keeps an active install needs a row of its own.
  const offboardedId = 'agent:directory-offboarded' as AgentId;
  await runtime.repositories.agents.saveAgent({
    id: offboardedId,
    appId,
    name: roles.deletedEmployee.name,
    status: 'offboarded',
    createdAt: now,
    updatedAt: now,
  } as never);

  const conversations = [
    [
      'conversation:directory:deal-room',
      slackAccountId,
      'channel',
      'deal-room',
    ],
    ['conversation:directory:lena-ops', telegramAccountId, 'group', 'Lena Ops'],
    [
      'conversation:directory:old-imports',
      'channel-providerAccount:directory:removed',
      'channel',
      'old-imports',
    ],
  ] as const;
  for (const [id, providerAccountId, kind, title] of conversations)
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

  const dealRoomId = conversations[0][0];
  const installs: Array<[string, string, 'active' | 'disabled']> = [
    // A route row, made by the CLI or the runtime, counts.
    [`conversation-route:${dealRoomId}`, harvey!.id, 'active'],
    ['install:directory:deal-room:donna', donna!.id, 'disabled'],
    ['install:directory:deal-room:leaver', offboardedId, 'active'],
  ];
  for (const [id, agentId, status] of installs)
    await runtime.repositories.providerAccounts.saveConversationInstall({
      id: id as never,
      appId,
      agentId: agentId as AgentId,
      providerAccountId: slackAccountId as never,
      conversationId: dealRoomId as never,
      displayName: 'Installed chat title',
      status,
      senderPolicy: 'provider_native',
      controlPolicy: 'conversation_approvers',
      memoryScope: 'conversation',
      memorySubject: {
        kind: 'conversation',
        appId,
        conversationId: dealRoomId,
      },
      permissionPolicyIds: [],
      createdAt: now,
      updatedAt: now,
    } as never);

  return {
    supportEscalations: {
      id: 'conversation:people-roles:channel',
      title: roles.channelName,
    },
    directChat: { id: 'conversation:people-roles:direct' },
    dealRoom: { id: dealRoomId, title: 'deal-room' },
    lenaOps: { id: conversations[1][0], title: 'Lena Ops' },
    oldImports: { id: conversations[2][0], title: 'old-imports' },
  };
}
