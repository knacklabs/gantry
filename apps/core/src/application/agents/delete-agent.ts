import type { AgentId } from '../../domain/agent/agent.js';
import type { PrincipalRef } from '../../domain/identity/principal-ref.js';

export type AgentDeletionKind = 'conversations' | 'memory';

export interface DeleteAgentInput {
  appId: string;
  agentId: AgentId;
  folder: string;
  defaultAgentId: AgentId;
  keep: AgentDeletionKind[];
  expectedSettingsRevision: number;
  settingsDocument: Record<string, unknown>;
  minReaderVersion: number;
  createdBy: string;
  actor: PrincipalRef;
  now: string;
  /** Exact names traced before deletion with the shared ownership rule. */
  browserProfiles: string[];
  /** Current settings, before removing the employee's account entries. */
  providerAccounts: Record<
    string,
    {
      agentId: string;
      runtimeSecretRefs: Record<string, string>;
    }
  >;
}

export interface DeleteAgentResult {
  id: string;
  name: string;
  counts: Record<string, number>;
  archiveId: string | null;
  settingsRevision: number;
  providerAccountIds: string[];
  fileRefs: string[];
  skillIds: string[];
  browserProfiles: string[];
  attachmentRefs: Array<{ storageRef: string; workspaceFolder: string }>;
}

export class AgentDeletionRefused extends Error {
  constructor(
    public readonly reason:
      | 'not_found'
      | 'default'
      | 'working'
      | 'conversation_owner'
      | 'settings_changed',
    message: string,
  ) {
    super(message);
    this.name = 'AgentDeletionRefused';
  }
}

/** The storage owner commits the deletion and settings revision together. */
export async function deleteAgent(
  input: DeleteAgentInput & {
    repository: { delete(input: DeleteAgentInput): Promise<DeleteAgentResult> };
  },
): Promise<DeleteAgentResult> {
  return input.repository.delete(input);
}
