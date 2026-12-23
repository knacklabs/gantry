import { queryOptions } from '@tanstack/react-query';

import { browserCsrfHeader, browserFetch } from '../../lib/auth/browser-auth';
import type { WorkStep } from '../../ui/compositions/work-steps';
import type { ChannelConversation } from '../channel-accounts/channel-account-queries';

export const operationsQueryKeys = {
  all: ['operations'] as const,
  providers: () => [...operationsQueryKeys.all, 'providers'] as const,
  mcpServers: () => [...operationsQueryKeys.all, 'mcp-servers'] as const,
  mcpServerTools: (serverId: string) =>
    [...operationsQueryKeys.mcpServers(), serverId, 'tools'] as const,
  skills: () => [...operationsQueryKeys.all, 'skills'] as const,
  skillFiles: (skillId: string) =>
    [...operationsQueryKeys.skills(), skillId, 'files'] as const,
  skillFile: (skillId: string, path: string) =>
    [...operationsQueryKeys.skillFiles(skillId), path] as const,
  conversations: () => [...operationsQueryKeys.all, 'conversations'] as const,
  questions: () => [...operationsQueryKeys.all, 'questions'] as const,
  diagnostics: () => [...operationsQueryKeys.all, 'diagnostics'] as const,
};

export type ModelProvider = {
  providerId: string;
  label: string;
  configured: boolean;
  health: 'ready' | 'missing' | 'disabled';
  authMode: string | null;
  configuredFields: string[];
  required: boolean;
  requiredBy: string[];
  supportedWorkloads: string[];
  updatedAt: string | null;
  credentialModes: Array<{
    id: string;
    label: string;
    helpText: string;
    fields: Array<{
      name: string;
      label: string;
      secret: boolean;
      required: boolean;
      multiline?: boolean;
    }>;
  }>;
};

export type PendingQuestion = {
  id: string;
  requestId: string;
  sourceAgentFolder: string;
  createdAt: string;
  questions: Array<{
    question: string;
    multiSelect: boolean;
    options: Array<{ label: string; description: string }>;
    selected: number[];
    answer?: string | string[];
  }>;
};

export type PendingQuestions = {
  role: 'administrator' | 'viewer';
  questions: PendingQuestion[];
};

export type AnswerQuestionInput = {
  requestId: string;
  sourceAgentFolder: string;
  selections: Array<{ questionIndex: number; optionIndexes: number[] }>;
};

export const modelProviderQuery = queryOptions({
  queryKey: operationsQueryKeys.providers(),
  queryFn: async (): Promise<ModelProvider[]> => {
    const response = await browserFetch('/ui/api/model-providers', {
      credentials: 'same-origin',
    });
    if (!response.ok) throw new Error('Model providers could not be loaded.');
    return ((await response.json()) as { providers: ModelProvider[] })
      .providers;
  },
});

export type McpServer = {
  id: string;
  name: string;
  displayName?: string;
  description?: string;
  status: 'active' | 'disabled';
  createdSource: 'admin' | 'agent_request';
  riskClass: 'low' | 'medium' | 'high';
  transport: 'http' | 'sse' | 'stdio_template';
  endpoint?: string;
  endpointHasParameters?: boolean;
  templateId?: string;
  args?: string[];
  allowedToolPatterns: string[];
  credentialRefs: Array<{
    name: string;
    target: 'env' | 'header';
    key: string;
  }>;
  networkHosts: string[];
  sandboxProfileId?: string;
  createdAt: string;
  updatedAt: string;
  bindings: Array<{
    agentId: string;
    name: string;
    binding: {
      status: string;
      required: boolean;
      allowedToolPatterns: string[];
    };
  }>;
};

export type McpInventory = {
  role: 'viewer' | 'administrator';
  servers: McpServer[];
  agents: Array<{ id: string; name: string }>;
};

export const mcpServerQuery = queryOptions({
  queryKey: operationsQueryKeys.mcpServers(),
  queryFn: async ({ signal }): Promise<McpInventory> => {
    const response = await browserFetch('/ui/api/mcp-servers', {
      credentials: 'same-origin',
      signal,
    });
    if (!response.ok) throw new Error('MCP servers could not be loaded.');
    return (await response.json()) as McpInventory;
  },
});

export type McpToolDiscovery = {
  status: 'listed' | 'needs_login' | 'local_process' | 'unreachable';
  tools: Array<{ name: string; description?: string }>;
  truncated: boolean;
};

export function mcpServerToolsQuery(serverId: string) {
  return queryOptions({
    queryKey: operationsQueryKeys.mcpServerTools(serverId),
    staleTime: 0,
    queryFn: async ({ signal }): Promise<McpToolDiscovery> => {
      const response = await browserFetch(
        `/ui/api/mcp-servers/${encodeURIComponent(serverId)}/tools`,
        { credentials: 'same-origin', signal },
      );
      if (!response.ok)
        throw new Error(
          await errorMessage(response, 'The tool list could not be loaded.'),
        );
      return (await response.json()) as McpToolDiscovery;
    },
  });
}

export type McpCredentialRef = {
  name: string;
  target: 'env' | 'header';
  key: string;
};

export type McpToolPreviewInput = {
  transport: 'http' | 'sse';
  url: string;
  credentialRefs: McpCredentialRef[];
};

/** Lists a server's tools before it is connected. Nothing is stored. */
export function mcpToolPreviewQuery(input: McpToolPreviewInput) {
  return queryOptions({
    // The address can hold private parameters, so the result is never kept.
    queryKey: [...operationsQueryKeys.all, 'mcp-tool-preview', input] as const,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }): Promise<McpToolDiscovery> => {
      const response = await browserFetch(
        '/ui/api/mcp-servers/discover-tools',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
            ...browserCsrfHeader(),
          },
          body: JSON.stringify({
            transport: input.transport,
            config: { transport: input.transport, url: input.url },
            credentialRefs: input.credentialRefs,
          }),
          signal,
        },
      );
      if (!response.ok)
        throw new Error(
          await errorMessage(
            response,
            "Gantry could not list this server's tools. Try again.",
          ),
        );
      return (await response.json()) as McpToolDiscovery;
    },
  });
}

export async function saveMcpServerAllowedTools(
  serverId: string,
  allowedToolPatterns: string[],
): Promise<void> {
  const response = await browserFetch(
    `/ui/api/mcp-servers/${encodeURIComponent(serverId)}/allowed-tools`,
    {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...browserCsrfHeader() },
      body: JSON.stringify({ allowedToolPatterns }),
    },
  );
  if (!response.ok)
    throw new Error(
      await errorMessage(
        response,
        'The allowed tools could not be saved. Try again.',
      ),
    );
}

async function errorMessage(response: Response, fallback: string) {
  const data = (await response.json().catch(() => null)) as {
    message?: string;
    error?: { message?: string };
  } | null;
  return data?.message ?? data?.error?.message ?? fallback;
}

export const conversationsQuery = queryOptions({
  queryKey: operationsQueryKeys.conversations(),
  staleTime: 0,
  // New chats show up while the page is open, so nobody has to reload.
  refetchInterval: 15_000,
  refetchOnWindowFocus: true,
  queryFn: async ({ signal }): Promise<ChannelConversation[]> => {
    const response = await browserFetch(
      '/ui/api/conversations?includeInactive=true',
      { signal },
    );
    if (!response.ok) throw new Error('Conversations could not be loaded.');
    const { conversations } = (await response.json()) as {
      conversations: ChannelConversation[];
    };
    return conversations.sort(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
  },
});

export type ConversationMessage = {
  id: string;
  sender: string;
  senderKind: 'agent' | 'person';
  isApprover: boolean;
  agentName: string | null;
  createdAt: string;
  workingNotes: string | null;
  workingSteps: WorkStep[];
  text: string;
};

export type ConversationMessagesPage = {
  messages: ConversationMessage[];
  hasMore: boolean;
};

export type ConversationMessageRange = { from?: string; to?: string };

export function conversationMessagesQuery(
  conversationId: string,
  range: ConversationMessageRange = {},
) {
  return queryOptions({
    queryKey: [
      ...operationsQueryKeys.conversations(),
      conversationId,
      'messages',
      range,
    ],
    staleTime: 0,
    // A new range keeps this conversation's old messages on screen until its
    // own arrive; another conversation's messages are never shown.
    placeholderData: (
      previous: ConversationMessagesPage | undefined,
      previousQuery,
    ) =>
      previousQuery?.queryKey.includes(conversationId) ? previous : undefined,
    queryFn: async ({ signal }): Promise<ConversationMessagesPage> => {
      const params = new URLSearchParams();
      if (range.from) params.set('from', range.from);
      if (range.to) params.set('to', range.to);
      const query = params.size ? `?${params}` : '';
      const response = await browserFetch(
        `/ui/api/conversations/${encodeURIComponent(conversationId)}/messages${query}`,
        { signal },
      );
      if (!response.ok) throw new Error('Messages could not be loaded.');
      return (await response.json()) as ConversationMessagesPage;
    },
  });
}

export function questionCountLabel(count: number): string {
  return count === 1
    ? '1 question needs an answer'
    : `${count} questions need an answer`;
}

export const questionsQuery = queryOptions({
  queryKey: operationsQueryKeys.questions(),
  staleTime: 0,
  queryFn: async ({ signal }): Promise<PendingQuestions> => {
    const response = await browserFetch('/ui/api/questions', {
      credentials: 'same-origin',
      signal,
    });
    if (!response.ok) throw new Error('Questions could not be loaded.');
    return (await response.json()) as PendingQuestions;
  },
});

export async function answerQuestion(input: AnswerQuestionInput) {
  const response = await browserFetch(
    `/ui/api/questions/${encodeURIComponent(input.requestId)}/answer`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        ...browserCsrfHeader(),
      },
      body: JSON.stringify({
        sourceAgentFolder: input.sourceAgentFolder,
        selections: input.selections,
      }),
    },
  );
  if (!response.ok) throw new Error('The answer could not be saved.');
}

export type Diagnostics = {
  ready: boolean;
  draining: boolean;
  liveCapacity?: 'available' | 'saturated';
  checks: { name: string; status: 'pass' | 'fail' }[];
};

export const diagnosticsQuery = queryOptions({
  queryKey: operationsQueryKeys.diagnostics(),
  staleTime: 0,
  queryFn: async ({ signal }): Promise<Diagnostics | null> => {
    const response = await browserFetch('/ui/api/diagnostics', { signal });
    if (response.status === 403) return null;
    if (!response.ok) throw new Error('Diagnostics could not be loaded.');
    return response.json();
  },
});
