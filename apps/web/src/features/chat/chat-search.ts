import { z } from 'zod';

export const chatListSearchSchema = z.object({
  q: z.string().catch(''),
  status: z.enum(['all', 'active', 'waiting', 'completed']).catch('all'),
  agent: z
    .enum(['all', 'Support triage', 'Research assistant', 'Operations analyst'])
    .catch('all'),
});

export const chatDetailSearchSchema = z.object({
  inspector: z.enum(['thread', 'timeline', 'files']).catch('thread'),
});

export const memoryKinds = [
  'preference',
  'decision',
  'fact',
  'correction',
  'constraint',
  'reference',
] as const;

export const memorySearchSchema = z.object({
  kind: z.enum(['all', ...memoryKinds]).catch('all'),
});
