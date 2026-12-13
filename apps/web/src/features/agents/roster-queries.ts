import { queryOptions } from '@tanstack/react-query';

import { browserFetch } from '../../lib/auth/browser-auth';
import {
  agentQueryKeys,
  type AgentDirectoryItem,
  type AgentDirectoryPage,
} from './agents-queries';

const ROSTER_PAGE_SIZE = 100; // Maximum page size accepted by the Control API.

export const rosterQuery = queryOptions({
  queryKey: [...agentQueryKeys.list(), 'roster'] as const,
  queryFn: async ({ signal }): Promise<AgentDirectoryItem[]> => {
    const employees: AgentDirectoryItem[] = [];
    for (let page = 1; ; page += 1) {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(ROSTER_PAGE_SIZE),
      });
      const response = await browserFetch(`/ui/api/agents?${params}`, {
        credentials: 'same-origin',
        signal,
      });
      if (!response.ok) throw new Error('Roster could not be loaded.');
      const result: AgentDirectoryPage = await response.json();
      employees.push(...result.data);
      if (!result.hasNext) return employees;
    }
  },
});
