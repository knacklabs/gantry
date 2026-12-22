import { queryOptions } from '@tanstack/react-query';

import { browserFetch } from '../../lib/auth/browser-auth';
import { messagesBySession, sessions } from './chat-preview';
import type { memoryKinds } from './chat-search';

export const chatQueryKeys = {
  all: ['chat'] as const,
  sessions: () => [...chatQueryKeys.all, 'sessions'] as const,
  messages: (sessionId: string) =>
    [...chatQueryKeys.all, 'messages', sessionId] as const,
  memories: () => [...chatQueryKeys.all, 'memories'] as const,
};

export const sessionPreviewQuery = queryOptions({
  queryKey: chatQueryKeys.sessions(),
  queryFn: () => sessions,
  initialData: sessions,
});

export function messagePreviewQuery(sessionId: string) {
  const messages = messagesBySession[sessionId] ?? [];
  return queryOptions({
    queryKey: chatQueryKeys.messages(sessionId),
    queryFn: () => messages,
    initialData: messages,
  });
}

type SharedMemory = {
  agentName: string;
  value: string;
  kind: (typeof memoryKinds)[number];
  confidence: number;
};

export type MemoriesResponse = {
  enabled: boolean;
  memories: SharedMemory[];
};

export const memoriesQuery = queryOptions({
  queryKey: chatQueryKeys.memories(),
  queryFn: async ({ signal }): Promise<MemoriesResponse | null> => {
    const response = await browserFetch('/ui/api/memories', { signal });
    if (response.status === 403) return null;
    if (!response.ok) throw new Error('Could not load shared memories.');
    return response.json();
  },
});
