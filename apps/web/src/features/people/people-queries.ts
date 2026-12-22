import { queryOptions } from '@tanstack/react-query';

import { browserFetch } from '../../lib/auth/browser-auth';

export type PersonRole = 'approver' | 'member';

/** One AI employee in one conversation the person writes in or approves in. */
export type PersonWork = {
  agentId: string;
  agentName: string;
  provider: string;
  providerLabel: string;
  workspaceName: string;
  channelName: string | null;
  channelKind: string;
  role: PersonRole;
  lastActiveAt: string | null;
};

export type BrowserPersonDirectoryItem = {
  id: string;
  kind: 'human' | 'service';
  displayName: string;
  status: 'active' | 'disabled' | 'archived';
  role: PersonRole;
  lastActiveAt: string | null;
  work: PersonWork[];
  aliases: Array<{
    id: string;
    provider: string;
    providerLabel: string;
    displayName: string | null;
    verificationStatus: 'verified' | 'unverified' | 'retired';
  }>;
  aliasCounts: Partial<Record<'verified' | 'unverified' | 'retired', number>>;
  updatedAt: string;
};

type DirectoryPage = {
  people: BrowserPersonDirectoryItem[];
  nextCursor: string | null;
};

async function fetchDirectoryPage(cursor: string | null, signal: AbortSignal) {
  const path = cursor
    ? `/ui/api/people?${new URLSearchParams({ cursor })}`
    : '/ui/api/people';
  const response = await browserFetch(path, { signal });
  if (!response.ok) throw new Error('People could not be loaded.');
  return response.json() as Promise<DirectoryPage>;
}

export const peopleDirectoryQuery = queryOptions({
  queryKey: ['people', 'browser-list'] as const,
  queryFn: async ({ signal }) => {
    const people = new Map<string, BrowserPersonDirectoryItem>();
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    for (;;) {
      let page: DirectoryPage;
      try {
        page = await fetchDirectoryPage(cursor, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (!cursor) throw error;
        return { people: [...people.values()], complete: false };
      }
      for (const person of page.people) people.set(person.id, person);
      cursor = page.nextCursor;
      if (!cursor) return { people: [...people.values()], complete: true };
      if (seenCursors.has(cursor)) {
        return { people: [...people.values()], complete: false };
      }
      seenCursors.add(cursor);
    }
  },
});
