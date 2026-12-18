import { Search } from 'lucide-react';
import type { ComponentProps } from 'react';

import { Field, FieldLabel } from '../primitives/field';
import { Input } from '../primitives/input';

type SearchFieldProps = Omit<
  ComponentProps<typeof Input>,
  'onChange' | 'type'
> & {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
};

export function SearchField({
  id,
  label,
  onChange,
  ...props
}: SearchFieldProps) {
  return (
    <Field>
      <FieldLabel className="sr-only" htmlFor={id}>
        {label}
      </FieldLabel>
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-[11px] top-[12px] size-[14px] text-[var(--text-secondary)]"
        />
        {/* forge-ui-ignore spacing-scale: Keep the assignment icon inset at 32px with the 14px root size. */}
        <Input
          {...props}
          id={id}
          type="search"
          className="h-[38px] border-[var(--border-strong)] bg-[var(--surface-muted)] pl-[32px] text-[var(--text)] md:text-[13px] [&::-webkit-search-cancel-button]:hidden"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onChange('');
            }
          }}
        />
      </div>
    </Field>
  );
}
