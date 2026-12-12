import { z } from 'zod';

export const identitySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Enter an employee name.')
    .max(100, 'Use 100 characters or fewer.'),
  jobTitle: z
    .string()
    .trim()
    .min(1, 'Enter a job title.')
    .max(100, 'Use 100 characters or fewer.'),
});
export type EmployeeIdentity = z.infer<typeof identitySchema>;
const draftKey = 'gantry.onboarding.identity.v1';

export function readIdentityDraft(): EmployeeIdentity | null {
  try {
    const result = identitySchema.safeParse(
      JSON.parse(sessionStorage.getItem(draftKey) ?? 'null'),
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function saveIdentityDraft(identity: EmployeeIdentity | null) {
  try {
    if (identity) sessionStorage.setItem(draftKey, JSON.stringify(identity));
    else sessionStorage.removeItem(draftKey);
  } catch {
    // Storage may be disabled; the in-memory form still works.
  }
}
