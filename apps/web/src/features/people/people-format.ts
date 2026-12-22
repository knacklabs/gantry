import type { PersonWork } from './people-queries';

export const listFormat = new Intl.ListFormat('en', {
  style: 'long',
  type: 'conjunction',
});

const relativeFormat = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const dateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['second', 60],
  ['minute', 60],
  ['hour', 24],
  ['day', 7],
  ['week', 4.35],
  ['month', 12],
  ['year', Number.POSITIVE_INFINITY],
];

/**
 * "12 minutes ago" or "Yesterday", with the local date ("22 Dec 2026"), for
 * when a person last wrote. Returns null when they have not written yet.
 */
export function formatLastActive(
  value: string | null,
  now = Date.now(),
): { relative: string; date: string } | null {
  const at = new Date(value ?? Number.NaN);
  if (Number.isNaN(at.valueOf())) return null;
  let amount = Math.max(0, now - at.valueOf()) / 1000;
  let unit: Intl.RelativeTimeFormatUnit = 'second';
  for (const [name, size] of units) {
    unit = name;
    if (Math.round(amount) < size) break;
    amount /= size;
  }
  const relative = relativeFormat.format(-Math.round(amount), unit);
  return {
    relative: relative.charAt(0).toUpperCase() + relative.slice(1),
    date: dateFormat.format(at),
  };
}

/** One channel is one chat app, workspace and channel or group name. */
export function channelKey(
  work: Pick<PersonWork, 'providerLabel' | 'workspaceName' | 'channelName'>,
) {
  return JSON.stringify([
    work.providerLabel,
    work.workspaceName,
    work.channelName,
  ]);
}

/** The sorted names of the AI employees a person approves for. */
export function approverEmployeeNames(work: PersonWork[]) {
  return [
    ...new Set(
      work
        .filter((item) => item.role === 'approver')
        .map((item) => item.agentName),
    ),
  ].sort((left, right) => left.localeCompare(right));
}
