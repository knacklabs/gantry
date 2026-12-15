import { queryOptions } from '@tanstack/react-query';
import { browserCsrfHeader, browserFetch } from '../../lib/auth/browser-auth';
import type { EmployeeDataKind } from '../agents/agents-queries';

type Archive = {
  id: string;
  name: string;
  deletedAt: string;
  kindsKept: EmployeeDataKind[];
};
export type Summary = Archive & {
  counts: { conversations: number; messages: number; memory: number };
};
export type Details = Archive & {
  conversations: {
    conversationId: string;
    label: string | null;
    messageCount: number;
  }[];
  memory: { id: string; kind: string; key: string; value: string }[];
};
type Message = {
  id: string;
  senderDisplayName: string | null;
  direction: string;
  sentAt: string;
  text: string;
  attachments: { name: string | null; type: string | null }[];
};

const root = '/ui/api/archives';
const path = (id: string) => root + '/' + encodeURIComponent(id);

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const response = await browserFetch(url, init).catch(() => {
    throw new Error(
      'Could not reach Gantry. Check your connection and try again.',
    );
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(
      body?.error?.message ?? 'Could not access archived data. Try again.',
    );
  }
  return response.json();
}

export const archivesQuery = queryOptions({
  queryKey: ['archives'],
  queryFn: async ({ signal }) =>
    (await request<{ archives: Summary[] }>(root, { signal })).archives,
  staleTime: 0,
});

export const detailQuery = (id: string) =>
  queryOptions({
    queryKey: ['archives', id],
    queryFn: async ({ signal }) =>
      (await request<{ archive: Details }>(path(id), { signal })).archive,
    gcTime: 0,
  });

export const conversationQuery = (id: string, conversation: string) =>
  queryOptions({
    queryKey: ['archives', id, conversation],
    queryFn: async ({ signal }) =>
      (
        await request<{ messages: Message[] }>(
          path(id) + '/conversations/' + encodeURIComponent(conversation),
          { signal },
        )
      ).messages,
    gcTime: 0,
  });

export function deleteArchive(
  id: string,
  kind: EmployeeDataKind | 'everything',
) {
  return request<{ cleanupFailed: string[] }>(
    path(id) + (kind === 'everything' ? '' : '/kinds/' + kind),
    {
      method: 'DELETE',
      headers: browserCsrfHeader(),
    },
  );
}
