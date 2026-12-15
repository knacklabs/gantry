import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  agentSessionsPostgres as sessions,
  browserProfilesPostgres as profiles,
  canonicalJobsPostgres as jobsTable,
  conversationInstallsPostgres as installs,
  conversationsPostgres as conversations,
  messagesPostgres as messages,
  providerAccountsPostgres as providerAccounts,
} from './schema/index.js';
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
  const db = storage.service.db;
  const history = await db
    .select({
      id: conversations.id,
      externalRefJson: conversations.externalRefJson,
      providerId: providerAccounts.providerId,
      providerAccountId: conversations.providerAccountId,
    })
    .from(conversations)
    .innerJoin(
      providerAccounts,
      eq(providerAccounts.id, conversations.providerAccountId),
    )
    .where(
      and(
        eq(conversations.appId, input.appId),
        or(
          inArray(
            conversations.id,
            db
              .select({ id: installs.conversationId })
              .from(installs)
              .where(
                and(
                  eq(installs.appId, input.appId),
                  eq(installs.agentId, input.agentId),
                ),
              ),
          ),
          inArray(
            conversations.id,
            db
              .select({ id: sessions.conversationId })
              .from(sessions)
              .where(
                and(
                  eq(sessions.appId, input.appId),
                  eq(sessions.agentId, input.agentId),
                ),
              ),
          ),
          inArray(
            conversations.id,
            db
              .select({ id: jobsTable.conversationId })
              .from(jobsTable)
              .where(
                and(
                  eq(jobsTable.appId, input.appId),
                  eq(jobsTable.agentId, input.agentId),
                ),
              ),
          ),
          inArray(
            conversations.id,
            db
              .select({ id: messages.conversationId })
              .from(messages)
              .innerJoin(
                providerAccounts,
                eq(providerAccounts.id, messages.providerAccountId),
              )
              .where(
                and(
                  eq(messages.appId, input.appId),
                  eq(providerAccounts.agentId, input.agentId),
                ),
              ),
          ),
        ),
      ),
    );
  const jids = new Set<string>();
  for (const conversation of history) {
    const ref = conversation.externalRefJson
      ? (JSON.parse(String(conversation.externalRefJson)) as {
          value?: string;
        })
      : undefined;
    const prefix = `conversation:${String(conversation.providerAccountId)}:`;
    const id = String(conversation.id);
    jids.add(
      id.startsWith(prefix)
        ? id.slice(prefix.length)
        : input.jidForProviderExternalId(
            String(conversation.providerId),
            ref?.value ?? id,
          ),
    );
  }
  const routes = await db
    .select({ id: installs.id })
    .from(installs)
    .where(
      and(eq(installs.appId, input.appId), eq(installs.agentId, input.agentId)),
    );
  for (const route of routes) {
    const id = String(route.id);
    if (id.startsWith('conversation-route:'))
      jids.add(
        parseAgentThreadQueueKey(id.slice('conversation-route:'.length))
          .chatJid,
      );
  }
  const jobs = await db
    .select({
      jid: sql<
        string | null
      >`${jobsTable.targetJson} #>> '{executionContext,conversationJid}'`,
    })
    .from(jobsTable)
    .where(
      and(
        eq(jobsTable.appId, input.appId),
        eq(jobsTable.agentId, input.agentId),
      ),
    );
  for (const job of jobs) {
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
  const stored = await db
    .select({
      profileName: profiles.profileName,
      agentFolder: profiles.agentFolder,
    })
    .from(profiles)
    .where(or(eq(profiles.appId, input.appId), isNull(profiles.appId)));
  const candidates = [
    ...historyNames.map((name) => ({ name, owner: null })),
    ...stored.map((row) => ({
      name: row.profileName,
      owner: row.agentFolder,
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
