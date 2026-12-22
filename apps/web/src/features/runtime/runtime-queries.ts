import { queryOptions } from '@tanstack/react-query';

import { browserFetch } from '../../lib/auth/browser-auth';
import type { JobStatus } from './runtime-search';

export const runtimeQueryKeys = {
  all: ['runtime'] as const,
  jobs: () => ['jobs'] as const,
  job: (id: string) => [...runtimeQueryKeys.jobs(), id] as const,
  models: () => [...runtimeQueryKeys.all, 'models'] as const,
  memory: () => [...runtimeQueryKeys.all, 'memory'] as const,
  capacity: () => [...runtimeQueryKeys.all, 'capacity'] as const,
  guardrails: () => [...runtimeQueryKeys.all, 'guardrails'] as const,
  activity: (page: number) =>
    [...runtimeQueryKeys.all, 'activity', page] as const,
};

export type Job = {
  id: string;
  name: string;
  status: JobStatus;
  schedule_type: 'manual' | 'once' | 'cron' | 'interval';
  schedule_value: string;
  next_run: string | null;
};

type JobRun = {
  run_id: string;
  started_at: string;
  ended_at: string | null;
  status: string;
  result_summary: string | null;
  error_summary: string | null;
};

export const jobsQuery = queryOptions({
  queryKey: runtimeQueryKeys.jobs(),
  queryFn: async ({ signal }): Promise<{ jobs: Job[] }> => {
    const response = await browserFetch('/ui/api/jobs', { signal });
    if (!response.ok) throw new Error('Could not load jobs.');
    return response.json();
  },
});

export function jobDetailQuery(jobId: string) {
  return queryOptions({
    queryKey: runtimeQueryKeys.job(jobId),
    queryFn: async ({
      signal,
    }): Promise<{ job: Job; runs: JobRun[] } | null> => {
      const response = await browserFetch(
        `/ui/api/jobs/${encodeURIComponent(jobId)}`,
        { signal },
      );
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('Could not load job history.');
      return response.json();
    },
  });
}

export function jobSchedule(job: Job) {
  const value = job.schedule_value;
  switch (job.schedule_type) {
    case 'manual':
      return 'Manual';
    case 'once':
      return `Once on ${new Date(value).toLocaleString()}`;
    case 'cron':
      return `Cron: ${value}`;
    case 'interval':
      return `Every ${Number(value).toLocaleString()} ms`;
  }
}

export type CatalogModel = {
  id: string;
  displayName: string;
  routeLabel: string;
  available: boolean;
};

export const modelsQuery = queryOptions({
  queryKey: runtimeQueryKeys.models(),
  queryFn: async ({ signal }): Promise<{ models: CatalogModel[] } | null> => {
    const response = await browserFetch('/ui/api/models', { signal });
    if (response.status === 403) return null;
    if (!response.ok) throw new Error('Could not load models.');
    return response.json();
  },
});

type MemoryEngine = {
  enabled: boolean;
  runs: Array<{
    agentName: string;
    startedAt: string;
    completedAt: string | null;
    status: 'running' | 'completed' | 'failed';
  }>;
};

export const memoryEngineQuery = queryOptions({
  queryKey: runtimeQueryKeys.memory(),
  gcTime: 0,
  queryFn: async ({ signal }): Promise<MemoryEngine | null> => {
    const response = await browserFetch('/ui/api/memory-engine', { signal });
    if (response.status === 403) return null;
    if (!response.ok) throw new Error('Could not load memory maintenance.');
    return response.json();
  },
});

type Capacity = {
  liveLimit: number | null;
  jobLimit: number | null;
  liveInUse: number;
  jobsInUse: number;
  waiting: number;
  oldestWaitSeconds: number;
};

export const capacityQuery = queryOptions({
  queryKey: runtimeQueryKeys.capacity(),
  gcTime: 0,
  queryFn: async ({ signal }): Promise<Capacity | null> => {
    const response = await browserFetch('/ui/api/capacity', { signal });
    if (response.status === 403) return null;
    if (!response.ok) throw new Error('Could not load capacity.');
    return response.json();
  },
});

type Guardrails = {
  blockedHostCount: number;
  trustedFolderCount: number;
  autoApprove: boolean;
  blockedPatternCount: number;
  sandboxProvider: 'direct' | 'sandbox_runtime';
  cpuSeconds: number;
  memoryMb: number;
  maxProcesses: number;
};

export const guardrailsQuery = queryOptions({
  queryKey: runtimeQueryKeys.guardrails(),
  gcTime: 0,
  queryFn: async ({ signal }): Promise<Guardrails | null> => {
    const response = await browserFetch('/ui/api/guardrails', { signal });
    if (response.status === 403) return null;
    if (!response.ok) throw new Error('Could not load guardrails.');
    return response.json();
  },
});

export type RuntimeEventPage = {
  page: number;
  pageSize: number;
  hasNext: boolean;
  events: Array<{
    eventId: number;
    eventType: string;
    actor:
      | { kind: 'human'; personId: string; aliasId?: string }
      | { kind: 'service'; personId: string; aliasId?: string }
      | { kind: 'system'; source: string };
    conversationId: string | null;
    createdAt: string;
  }>;
};

export function activityQuery(page: number) {
  return queryOptions({
    queryKey: runtimeQueryKeys.activity(page),
    gcTime: 0,
    queryFn: async ({ signal }): Promise<RuntimeEventPage | null> => {
      const response = await browserFetch(`/ui/api/activity?page=${page}`, {
        signal,
      });
      if (response.status === 403) return null;
      if (!response.ok) throw new Error('Could not load activity.');
      return response.json();
    },
  });
}
