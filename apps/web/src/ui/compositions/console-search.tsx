import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '../primitives/button';
import { Input } from '../primitives/input';
import { ConsoleSearchSlot } from './page-header';
import { topBarSearchIconClass, topBarSearchInputClass } from './search-field';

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
      className={topBarSearchInputClass}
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
            className="absolute inset-y-0 left-0 my-auto h-(--top-bar-control) w-9 text-text-secondary max-md:size-[44px]"
          >
            <Search aria-hidden="true" />
          </Button>
          {field}
        </form>
      ) : (
        <div className="relative">
          <Search aria-hidden="true" className={topBarSearchIconClass} />
          {field}
        </div>
      )}
    </ConsoleSearchSlot>
  );
}
