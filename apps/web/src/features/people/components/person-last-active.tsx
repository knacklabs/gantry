import { formatLastActive } from '../people-format';

/** When the person last wrote, with the date under it, or "Not yet". */
export function PersonLastActive({ value }: { value: string | null }) {
  const lastActive = formatLastActive(value);
  if (!lastActive) return <span className="text-text-secondary">Not yet</span>;
  return (
    <span className="grid text-xs whitespace-nowrap">
      <span className="text-text">{lastActive.relative}</span>
      <span className="text-text-secondary">{lastActive.date}</span>
    </span>
  );
}
