import { queryOptions } from '@tanstack/react-query';

import { browserCsrfHeader, browserFetch } from '../../lib/auth/browser-auth';
import type { NamesStatus, Person } from '../../ui/compositions/person-label';

export const channelAccountQueryKeys = {
  all: ['channel-accounts'] as const,
};

export type ChannelProvider = {
  id: string;
  displayName: string;
  capabilities: string[];
  credentialKeys: string[];
  status: 'available' | 'setup_only' | 'unavailable';
};

export type ChannelAccount = {
  id: string;
  agentId: string;
  providerId: string;
  label: string;
  status: 'active' | 'disabled';
  credentialKeys: string[];
  createdAt: string;
  updatedAt: string;
};

export type ConversationSummary = {
  id: string;
  providerAccountId: string;
  kind: string;
  title: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
};

/** A listed conversation with its chat app, workspace and AI employees. */
export type ChannelConversation = ConversationSummary & {
  chatApp: { id: string; label: string } | null;
  workspace: string | null;
  employees: { id: string; name: string }[];
};

export function channelProvidersQuery() {
  return queryOptions({
    queryKey: [...channelAccountQueryKeys.all, 'providers'] as const,
    queryFn: async (): Promise<{ providers: ChannelProvider[] }> => {
      const response = await browserFetch('/ui/api/channel-providers', {
        credentials: 'same-origin',
      });
      if (!response.ok)
        throw new Error('Channel providers could not be loaded.');
      return response.json() as Promise<{ providers: ChannelProvider[] }>;
    },
  });
}

export function channelAccountsQuery() {
  return queryOptions({
    queryKey: [...channelAccountQueryKeys.all, 'list'] as const,
    queryFn: async (): Promise<{ accounts: ChannelAccount[] }> => {
      const response = await browserFetch('/ui/api/channel-accounts', {
        credentials: 'same-origin',
      });
      if (!response.ok)
        throw new Error('Channel accounts could not be loaded.');
      return response.json() as Promise<{ accounts: ChannelAccount[] }>;
    },
  });
}

export function channelConversationsQuery() {
  return queryOptions({
    queryKey: [...channelAccountQueryKeys.all, 'conversations'] as const,
    queryFn: async (): Promise<{ conversations: ChannelConversation[] }> => {
      const response = await browserFetch('/ui/api/conversations', {
        credentials: 'same-origin',
      });
      if (!response.ok) throw new Error('Conversations could not be loaded.');
      return response.json() as Promise<{
        conversations: ChannelConversation[];
      }>;
    },
  });
}

export function agentConversationInstallsQuery(agentId: string) {
  return queryOptions({
    queryKey: [...channelAccountQueryKeys.all, 'installs', agentId] as const,
    enabled: Boolean(agentId),
    queryFn: async (): Promise<{
      installs: Array<{
        id: string;
        providerAccountId: string;
        conversationId: string;
        threadId: string | null;
        displayName: string;
        status: string;
        memoryScope: string;
        createdAt: string;
        updatedAt: string;
      }>;
    }> => {
      const response = await browserFetch(
        `/ui/api/agents/${encodeURIComponent(agentId)}/conversation-installs`,
        { credentials: 'same-origin' },
      );
      if (!response.ok)
        throw new Error('Conversation installs could not be loaded.');
      return response.json() as Promise<{
        installs: Array<{
          id: string;
          providerAccountId: string;
          conversationId: string;
          threadId: string | null;
          displayName: string;
          status: string;
          memoryScope: string;
          createdAt: string;
          updatedAt: string;
        }>;
      }>;
    },
  });
}

export type SlackPermissionGroup = {
  title: string;
  description: string;
  scopes: string[];
};

export function slackAppManifestQuery(agentId: string) {
  return queryOptions({
    queryKey: [
      ...channelAccountQueryKeys.all,
      'slack-app-manifest',
      agentId,
    ] as const,
    enabled: Boolean(agentId),
    queryFn: async (): Promise<{
      createUrl: string;
      permissionGroups: SlackPermissionGroup[];
    }> => {
      const response = await browserFetch(
        `/ui/api/agents/${encodeURIComponent(agentId)}/channel-app-manifests/slack`,
        { credentials: 'same-origin' },
      );
      if (!response.ok)
        throw new Error(
          'Gantry could not prepare the Slack app link. Try again.',
        );
      return response.json() as Promise<{
        createUrl: string;
        permissionGroups: SlackPermissionGroup[];
      }>;
    },
  });
}

export async function loadConversationApprovers(
  conversationId: string,
  refresh = false,
): Promise<{ approvers: Person[]; namesStatus: NamesStatus }> {
  const response = await browserFetch(
    `/ui/api/conversations/${encodeURIComponent(conversationId)}/approvers${refresh ? '?refresh=1' : ''}`,
    { credentials: 'same-origin' },
  );
  if (!response.ok)
    throw new Error('Conversation approvers could not be loaded.');
  return response.json();
}

export function conversationApproversQuery(conversationId: string) {
  return queryOptions({
    queryKey: [
      ...channelAccountQueryKeys.all,
      'approvers',
      conversationId,
    ] as const,
    enabled: Boolean(conversationId),
    queryFn: () => loadConversationApprovers(conversationId),
  });
}

export async function verifyConversationApprovers(
  conversationId: string,
  userIds: string[],
): Promise<{
  verification: {
    validUserIds: string[];
    invalidUserIds: string[];
    reason?: string;
  };
}> {
  const response = await browserFetch(
    `/ui/api/conversations/${encodeURIComponent(conversationId)}/approvers/verify`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...browserCsrfHeader() },
      body: JSON.stringify({ userIds }),
    },
  );
  if (!response.ok) throw new Error('Gantry could not verify those members.');
  return response.json();
}

/** Carries the HTTP status so a caller can tell an unsupported provider from a failed one. */
export class ConversationMembersError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function loadConversationMembers(
  conversationId: string,
  cursor?: string | null,
  signal?: AbortSignal,
): Promise<{
  members: Person[];
  namesStatus: NamesStatus;
  nextCursor: string | null;
}> {
  const params = new URLSearchParams({ limit: '50' });
  if (cursor) params.set('cursor', cursor);
  let response: Response;
  try {
    response = await browserFetch(
      `/ui/api/conversations/${encodeURIComponent(conversationId)}/members?${params}`,
      { credentials: 'same-origin', signal },
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ConversationMembersError('Members could not be loaded.', 0);
  }
  if (!response.ok)
    throw new ConversationMembersError(
      'Members could not be loaded.',
      response.status,
    );
  return response.json();
}

export async function createChannelAccount(input: {
  agentId: string;
  providerId: string;
  label: string;
  credentials: Record<string, string>;
}): Promise<{ account: ChannelAccount }> {
  const response = await browserFetch('/ui/api/channel-accounts', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...browserCsrfHeader() },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error('Channel account could not be saved.');
  return response.json() as Promise<{ account: ChannelAccount }>;
}

export type ChannelConversationPage = {
  conversations: Array<
    ConversationSummary & { joined: boolean; isPrivate: boolean }
  >;
  nextCursor: string | null;
};

/** The server's own reason for a refused call, or the fallback when it gave none. */
async function serverReason(response: Response, fallback: string) {
  const body: { error?: { message?: unknown } } | null = await response
    .json()
    .catch(() => null);
  const reason = body?.error?.message;
  return typeof reason === 'string' && reason.trim() ? reason : fallback;
}

export async function discoverChannelConversations(
  accountId: string,
  request: { query?: string; cursor?: string; limit: number },
  signal?: AbortSignal,
): Promise<ChannelConversationPage> {
  const response = await browserFetch(
    `/ui/api/channel-accounts/${encodeURIComponent(accountId)}/discover-conversations`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...browserCsrfHeader() },
      body: JSON.stringify(request),
      signal,
    },
  );
  if (!response.ok)
    throw new Error(
      await serverReason(
        response,
        'Gantry could not discover conversations for this account. Retry discovery.',
      ),
    );
  return response.json() as Promise<ChannelConversationPage>;
}

export async function joinChannelConversation(
  accountId: string,
  conversationId: string,
): Promise<{ conversation: ConversationSummary & { joined: true } }> {
  const response = await browserFetch(
    `/ui/api/channel-accounts/${encodeURIComponent(accountId)}/conversations/${encodeURIComponent(conversationId)}/join`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: browserCsrfHeader(),
    },
  );
  const body = await response.json();
  if (!response.ok)
    throw new Error(
      body.error?.message ||
        'The channel could not be joined. Invite the bot, then retry.',
    );
  return body;
}

export async function installAgentConversation(input: {
  agentId: string;
  conversationId: string;
  providerAccountId: string;
  memoryScope: 'conversation' | 'agent' | 'app';
}) {
  const response = await browserFetch(
    `/ui/api/agents/${encodeURIComponent(input.agentId)}/conversation-installs/${encodeURIComponent(input.conversationId)}`,
    {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...browserCsrfHeader() },
      body: JSON.stringify({
        providerAccountId: input.providerAccountId,
        memoryScope: input.memoryScope,
      }),
    },
  );
  if (!response.ok)
    throw new Error(
      await serverReason(
        response,
        'Conversation installation could not be saved.',
      ),
    );
  return response.json();
}

export async function replaceConversationApprovers(
  conversationId: string,
  userIds: string[],
) {
  const response = await browserFetch(
    `/ui/api/conversations/${encodeURIComponent(conversationId)}/approvers`,
    {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...browserCsrfHeader() },
      body: JSON.stringify({ userIds }),
    },
  );
  if (!response.ok)
    throw new Error(
      await serverReason(
        response,
        'Gantry could not verify those conversation members.',
      ),
    );
  return response.json() as Promise<{ approvers: string[] }>;
}
