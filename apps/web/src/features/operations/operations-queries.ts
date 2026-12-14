import { queryOptions } from '@tanstack/react-query';

import { browserCsrfHeader, browserFetch } from '../../lib/auth/browser-auth';
import { conversations, diagnostics } from './operations-preview';

export const operationsQueryKeys = {
  all: ['operations'] as const,
  providers: () => [...operationsQueryKeys.all, 'providers'] as const,
  mcpServers: () => [...operationsQueryKeys.all, 'mcp-servers'] as const,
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

export const conversationPreviewQuery = queryOptions({
  queryKey: operationsQueryKeys.conversations(),
  queryFn: () => conversations,
  initialData: conversations,
});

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

export const diagnosticPreviewQuery = queryOptions({
  queryKey: operationsQueryKeys.diagnostics(),
  queryFn: () => diagnostics,
  initialData: diagnostics,
});
