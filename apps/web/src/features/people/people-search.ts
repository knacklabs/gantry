import { z } from 'zod';

export const peopleSearchSchema = z.object({
  q: z.string().catch(''),
  provider: z.string().min(1).catch('all'),
  role: z.enum(['all', 'approver', 'member']).catch('all'),
  page: z.coerce.number().int().min(1).catch(1),
  sort: z.enum(['displayName', 'role', 'lastActiveAt']).catch('displayName'),
  desc: z.coerce.boolean().catch(false),
});

export const defaultPeopleSearch = peopleSearchSchema.parse({});
