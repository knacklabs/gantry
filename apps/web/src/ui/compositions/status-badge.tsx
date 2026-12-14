import { Badge, type BadgeVariant } from '../primitives/badge';

const toneByStatus: Record<string, BadgeVariant> = {
  active: 'success',
  accepted: 'success',
  blocked: 'danger',
  completed: 'success',
  deployed: 'success',
  draft: 'neutral',
  enabled: 'success',
  fail: 'danger',
  pass: 'success',
  warn: 'attention',
  failed: 'danger',
  failing: 'danger',
  healthy: 'success',
  offline: 'danger',
  offboarded: 'danger',
  passing: 'success',
  paused: 'attention',
  pending: 'attention',
  quiet: 'neutral',
  not_invited: 'neutral',
  ready: 'success',
  running: 'success',
  queued: 'neutral',
  warning: 'attention',
  waiting: 'attention',
  attention: 'attention',
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <Badge
      className={
        ['pass', 'fail', 'warn'].includes(status) ? 'text-text' : undefined
      }
      variant={toneByStatus[status] ?? 'neutral'}
    >
      {formatStatus(status)}
    </Badge>
  );
}

function formatStatus(status: string) {
  return status
    .replaceAll('_', ' ')
    .replace(/^./, (character) => character.toUpperCase());
}
