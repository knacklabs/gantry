import { z } from 'zod';

const page = z.coerce.number().int().min(1).catch(1);
const descending = z.coerce.boolean().catch(false);

export const skillTabs = ['overview', 'files', 'actions', 'agents'] as const;
export type SkillTab = (typeof skillTabs)[number];

export const skillsSearchSchema = z.object({
  skill: z.string().optional().catch(undefined),
  q: z.string().catch(''),
  tab: z.enum(skillTabs).catch('overview'),
});

const mcpTabs = ['overview', 'agents'] as const;
export type McpTab = (typeof mcpTabs)[number];

export const mcpServersSearchSchema = z.object({
  server: z.string().optional().catch(undefined),
  q: z.string().optional().catch(undefined),
  status: z.enum(['all', 'active', 'disabled']).optional().catch(undefined),
  tab: z.enum(mcpTabs).optional().catch(undefined),
});

export const providerSearchSchema = z.object({
  q: z.string().catch(''),
  status: z.enum(['all', 'ready', 'attention', 'disabled']).catch('all'),
  selected: z.string().optional().catch(undefined),
  page,
  sort: z.enum(['name', 'kind', 'status']).catch('name'),
  desc: descending,
});

export const conversationSearchSchema = z.object({
  q: z.string().catch(''),
  status: z.enum(['all', 'active', 'archived', 'disabled']).catch('all'),
  page,
  sort: z.enum(['title', 'status', 'updated']).catch('updated'),
  desc: z.boolean().catch(true),
});

export const interactionSearchSchema = z.object({
  kind: z.enum(['all', 'approval', 'question']).catch('all'),
  selected: z.string().optional().catch(undefined),
});

export const diagnosticSearchSchema = z.object({
  status: z.enum(['all', 'passing', 'warning', 'failing']).catch('all'),
});
