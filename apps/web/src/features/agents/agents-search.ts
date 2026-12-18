import { z } from 'zod';
import { auditPageSizeSchema } from '../runtime/components/audit-pagination';

import { tablePageSizes } from '../../ui/compositions/table-pager';

export const agentListSearchSchema = z.object({
  tab: z.enum(['agents', 'roles']).catch('agents'),
  kind: z.enum(['all', 'employees', 'people']).catch('all'),
  q: z.string().catch(''),
  status: z.enum(['all', 'active', 'disabled']).catch('all'),
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce
    .number()
    .int()
    .refine((value) => tablePageSizes.some((size) => size === value))
    .catch(tablePageSizes[0]),
  role: z.string().catch('all'),
  sort: z.enum(['name', 'status', 'updatedAt']).catch('name'),
  desc: z.coerce.boolean().catch(false),
});

const agentDetailTabSchema = z.enum([
  'overview',
  'conversations',
  'jobs',
  'access',
  'audit',
  'approvals',
  'usage',
  'settings',
]);

export type AgentDetailTab = z.infer<typeof agentDetailTabSchema>;

export const agentDetailSearchSchema = z.object({
  pageSize: auditPageSizeSchema,
  tab: agentDetailTabSchema.catch('overview'),
  auditPage: z.coerce
    .number()
    .int()
    .min(1)
    .max(42_949_673)
    .optional()
    .catch(undefined),
});
