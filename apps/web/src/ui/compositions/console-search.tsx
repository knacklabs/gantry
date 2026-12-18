import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '../primitives/button';
import { Input } from '../primitives/input';
import { ConsoleSearchSlot } from './page-header';

export function useSearchDraft(query: string) {
  const [value, onChange] = useState(query);
  useEffect(() => onChange(query), [query]);
  return { value, onChange };
}

export function ConsoleSearch({
  id,
  label,
  placeholder,
  value,
  onChange,
  onSubmit,
}: {
  id: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
}) {
  const field = (
    <Input
      id={id}
      aria-label={label}
      name="q"
      className="h-[38px] rounded-md border-border-strong bg-surface-muted pl-9 text-text max-md:h-[44px] max-md:pl-14 md:text-ui"
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );

  return (
    <ConsoleSearchSlot>
      {onSubmit ? (
        <form
          className="relative"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(value);
          }}
        >
          <Button
            type="submit"
            variant="ghost"
            size="icon"
            aria-label="Search"
            className="absolute inset-y-0 left-0 my-auto size-9 text-text-secondary max-md:size-[44px]"
          >
            <Search aria-hidden="true" />
          </Button>
          {field}
        </form>
      ) : (
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 max-md:left-4 -translate-y-1/2 text-text-secondary"
          />
          {field}
        </div>
      )}
    </ConsoleSearchSlot>
  );
}
