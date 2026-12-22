import type { AppId } from '@core/domain/app/app.js';
import type {
  ConversationId,
  UserId,
} from '@core/domain/conversation/conversation.js';
import type {
  MessageDirection,
  MessageId,
  WorkingStep,
} from '@core/domain/messages/messages.js';

import type { PeopleRolesFixture } from './people-roles-seed.js';
import type { PostgresIntegrationRuntime } from './postgres-integration-runtime.js';

export type SeededMessage = {
  id: string;
  conversationId: string;
  direction: MessageDirection;
  text: string;
  createdAt: string;
  senderUserId?: string;
  senderDisplayName?: string;
  workingNotes?: string;
  workingSteps?: WorkingStep[];
};

/** Saves messages through the real message repository. */
export async function saveMessages(
  runtime: PostgresIntegrationRuntime,
  messages: SeededMessage[],
  appId = 'default',
): Promise<void> {
  for (const message of messages)
    await runtime.repositories.messages.saveMessage({
      id: message.id as MessageId,
      appId: appId as AppId,
      conversationId: message.conversationId as ConversationId,
      direction: message.direction,
      ...(message.senderUserId
        ? { senderUserId: message.senderUserId as UserId }
        : {}),
      ...(message.senderDisplayName
        ? { senderDisplayName: message.senderDisplayName }
        : {}),
      trust: message.direction === 'inbound' ? 'untrusted' : 'trusted',
      createdAt: message.createdAt,
      parts: [{ kind: 'text', text: message.text }],
      attachments: [],
      ...(message.workingNotes ? { workingNotes: message.workingNotes } : {}),
      ...(message.workingSteps ? { workingSteps: message.workingSteps } : {}),
    });
}

/**
 * The four messages that show who sent what: in the channel an approver, a
 * member and Gantry's reply; in the direct chat Gantry's reply and the
 * approver. Times are a minute apart, oldest first, ending now.
 */
export async function seedSenderMessages(
  runtime: PostgresIntegrationRuntime,
  roles: PeopleRolesFixture,
): Promise<void> {
  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  await saveMessages(runtime, [
    {
      id: 'sender-channel-approver',
      conversationId: roles.channelId,
      direction: 'inbound',
      senderUserId: 'U_ROLES_APPROVER',
      senderDisplayName: roles.approver.name,
      text: 'Please check the refund.',
      createdAt: minutesAgo(8),
    },
    {
      id: 'sender-channel-member',
      conversationId: roles.channelId,
      direction: 'inbound',
      senderUserId: 'U_ROLES_MEMBER',
      senderDisplayName: roles.member.name,
      text: 'I can take the next one.',
      createdAt: minutesAgo(7),
    },
    {
      id: 'sender-channel-agent',
      conversationId: roles.channelId,
      direction: 'outbound',
      senderUserId: 'gantry',
      senderDisplayName: 'Gantry',
      text: 'The refund is ready for approval.',
      createdAt: minutesAgo(6),
    },
    {
      id: 'sender-direct-agent',
      conversationId: roles.directId,
      direction: 'outbound',
      senderUserId: 'gantry',
      senderDisplayName: 'Gantry',
      text: 'Hello from your AI employee.',
      createdAt: minutesAgo(5),
    },
    {
      id: 'sender-direct-approver',
      conversationId: roles.directId,
      direction: 'inbound',
      senderUserId: 'U_ROLES_APPROVER',
      senderDisplayName: roles.approver.name,
      text: 'Thanks, please go ahead.',
      createdAt: minutesAgo(4),
    },
  ]);
}
