import { AppWindow } from 'lucide-react';

import { chatAppLogoById } from '../../assets/providers';

/** A chat app's logo beside its name; apps with no logo get a window icon. */
export function ProviderMark({
  providerId,
  label,
}: {
  providerId: string;
  label: string;
}) {
  const logo = chatAppLogoById[providerId];
  return (
    <span className="flex min-h-9 items-center gap-2">
      {logo ? (
        <img
          src={logo}
          alt=""
          width={16}
          height={16}
          className="size-4 shrink-0"
        />
      ) : (
        <AppWindow
          className="size-4 shrink-0 text-text-secondary"
          aria-hidden="true"
        />
      )}
      <span className="whitespace-nowrap">{label}</span>
    </span>
  );
}
