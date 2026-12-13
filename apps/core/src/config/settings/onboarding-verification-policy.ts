import type { AgentId } from '../../domain/agent/agent.js';
import { folderForAgentId } from '../../domain/agent/agent-folder-id.js';
import { settingsFromRevisionDocument } from './settings-revision-document.js';

export function allowsOnboardingVerificationReply(input: {
  document: Record<string, unknown>;
  providerAccountId: string;
  externalConversationId: string;
  agentId: string;
  senderUserId: string;
}): boolean {
  const settings = settingsFromRevisionDocument(input.document);
  const folder = folderForAgentId(input.agentId as AgentId);
  return Object.values(settings.conversations).some(
    (conversation) =>
      conversation.providerAccount === input.providerAccountId &&
      conversation.externalId === input.externalConversationId &&
      Object.values(conversation.installedAgents).some(
        (install) =>
          install.agentId === folder &&
          install.status === 'active' &&
          install.providerAccountId === input.providerAccountId,
      ) &&
      (conversation.senderPolicy.allow === '*' ||
        conversation.senderPolicy.allow.includes(input.senderUserId)),
  );
}
