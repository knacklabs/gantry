import { ShieldCheck } from 'lucide-react';

import { Badge } from '../../../ui/primitives/badge';
import type { PersonRole } from '../people-queries';

const listFormat = new Intl.ListFormat('en', {
  style: 'long',
  type: 'conjunction',
});

/** "Approver" (with the AI employees it applies to) or "Member". */
export function PersonRoleBadge({
  role,
  employeeNames = [],
}: {
  role: PersonRole;
  employeeNames?: string[];
}) {
  if (role === 'member') return <Badge variant="neutral">Member</Badge>;
  return (
    <span className="grid gap-1">
      <Badge variant="attention">
        <ShieldCheck aria-hidden="true" />
        Approver
      </Badge>
      {employeeNames.length ? (
        <span className="text-xs text-text-secondary">
          for {listFormat.format(employeeNames)}
        </span>
      ) : null}
    </span>
  );
}
