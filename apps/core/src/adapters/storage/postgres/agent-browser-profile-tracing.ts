import { sql } from 'drizzle-orm';
import type { StorageRuntime } from './factory.js';
import type { AppId } from '../../../domain/app/app.js';
import type { AgentId } from '../../../domain/agent/agent.js';
import { resolveConversationBrowserProfile } from '../../../shared/browser-profile-scope.js';
import { parseAgentThreadQueueKey } from '../../../shared/thread-queue-key.js';
/** Trace before deleting accounts, installs and sessions that carry ownership. */
export async function traceBrowserProfiles(input: {
  appId: AppId;
  storage: StorageRuntime;
  matches: (profile: {
    profileName: string;
    recordedAgentFolder?: string | null;
    agentFolder: string;
    currentAgentFolders: string[];
    historyProfileNames: string[];
  }) => boolean;
  localProfiles: Array<{ name: string; owner?: string }>;
  jidForProviderExternalId: (provider: string, externalId: string) => string;
  agentId: AgentId;
  folder: string;
  accountIds: string[];
  currentAgentFolders: string[];
}): Promise<string[]> {
  const storage = input.storage;
  const accounts =
    await storage.repositories.providerAccounts.listProviderAccounts(
      input.appId,
    );
  const accountIds = new Set([
    ...input.accountIds,
    ...accounts
      .filter((account) => account.agentId === input.agentId)
      .map((account) => account.id),
  ]);
  const history = await storage.service.db.execute(sql`
    SELECT c.id, c.external_ref_json, p.provider_id, c.provider_account_id
    FROM conversations c JOIN provider_accounts p ON p.id = c.provider_account_id
    WHERE c.app_id = ${input.appId} AND (
      c.id IN (SELECT conversation_id FROM conversation_installs WHERE app_id = ${input.appId} AND agent_id = ${input.agentId})
      OR c.id IN (SELECT conversation_id FROM agent_sessions WHERE app_id = ${input.appId} AND agent_id = ${input.agentId})
      OR c.id IN (SELECT conversation_id FROM jobs WHERE app_id = ${input.appId} AND agent_id = ${input.agentId})
      OR c.id IN (SELECT m.conversation_id FROM messages m JOIN provider_accounts a ON a.id = m.provider_account_id WHERE m.app_id = ${input.appId} AND a.agent_id = ${input.agentId})
    )
  `);
  const jids = new Set<string>();
  for (const conversation of history.rows) {
    const ref = conversation.external_ref_json
      ? (JSON.parse(String(conversation.external_ref_json)) as {
          value?: string;
        })
      : undefined;
    const prefix = `conversation:${String(conversation.provider_account_id)}:`;
    const id = String(conversation.id);
    jids.add(
      id.startsWith(prefix)
        ? id.slice(prefix.length)
        : input.jidForProviderExternalId(
            String(conversation.provider_id),
            ref?.value ?? id,
          ),
    );
  }
  const routes = await storage.service.db.execute(sql`
    SELECT id FROM conversation_installs WHERE app_id = ${input.appId} AND agent_id = ${input.agentId}
  `);
  for (const route of routes.rows) {
    const id = String(route.id);
    if (id.startsWith('conversation-route:'))
      jids.add(
        parseAgentThreadQueueKey(id.slice('conversation-route:'.length))
          .chatJid,
      );
  }
  const jobs = await storage.service.db.execute(sql`
    SELECT target_json #>> '{executionContext,conversationJid}' AS jid
    FROM jobs WHERE app_id = ${input.appId} AND agent_id = ${input.agentId}
  `);
  for (const job of jobs.rows) {
    if (typeof job.jid === 'string' && job.jid) jids.add(job.jid);
  }
  const historyNames = [...jids].flatMap((conversationId) =>
    [...accountIds, null].map((providerAccountId) =>
      resolveConversationBrowserProfile({
        agentId: input.folder,
        workspaceKey: input.folder,
        conversationId,
        providerAccountId,
      }),
    ),
  );
  const stored = await storage.service.db.execute(sql`
    SELECT profile_name, agent_folder FROM browser_profiles WHERE app_id = ${input.appId} OR app_id IS NULL
  `);
  const candidates = [
    ...historyNames.map((name) => ({ name, owner: null })),
    ...stored.rows.map((row) => ({
      name: String(row.profile_name),
      owner: row.agent_folder as string | null,
    })),
    ...input.localProfiles,
  ];
  return [
    ...new Set([
      ...candidates
        .filter((profile) =>
          input.matches({
            profileName: profile.name,
            recordedAgentFolder: profile.owner,
            agentFolder: input.folder,
            currentAgentFolders: input.currentAgentFolders,
            historyProfileNames: historyNames,
          }),
        )
        .map((profile) => profile.name),
    ]),
  ];
}
