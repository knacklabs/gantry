import type { ConversationMessageRange } from './operations-queries';

export const messageRangeOptions = [
  { label: 'Today', value: 'today' },
  { label: 'Yesterday', value: 'yesterday' },
  { label: 'Last 7 days', value: 'last7' },
  { label: 'Last 30 days', value: 'last30' },
  { label: 'All time', value: 'all' },
] as const;

export type MessageRangeOption = (typeof messageRangeOptions)[number]['value'];

/** The bounds for a range, in the browser's local time, as ISO strings. */
export function messageRange(
  option: MessageRangeOption,
  now: Date,
): ConversationMessageRange {
  const midnight = (daysAgo: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo);
  const before = (days: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() - days);
    return date;
  };
  switch (option) {
    case 'today':
      return { from: midnight(0).toISOString() };
    case 'yesterday':
      return {
        from: midnight(1).toISOString(),
        to: midnight(0).toISOString(),
      };
    case 'last7':
      return { from: before(7).toISOString() };
    case 'last30':
      return { from: before(30).toISOString() };
    case 'all':
      return {};
  }
}
