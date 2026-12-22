import { Search } from 'lucide-react';
import type { ComponentProps } from 'react';

import { Field, FieldLabel } from '../primitives/field';
import { Input } from '../primitives/input';

// The top bar search box matches the theme and full-screen buttons: 30px on
// desktop and 44px on phones, with the icon centred in that height.
export const topBarSearchInputClass =
  'h-(--top-bar-control) rounded-md border-border-strong bg-surface-muted pl-9 text-text max-md:h-[44px] max-md:pl-14 md:text-ui [&::-webkit-search-cancel-button]:hidden';
export const topBarSearchIconClass =
  'pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-text-secondary max-md:left-[15px]';

const searchSizes = {
  default: {
    // forge-ui-ignore spacing-scale: Keep the assignment icon inset at 32px with the 14px root size.
    icon: 'pointer-events-none absolute left-[11px] top-[12px] size-[14px] text-[var(--text-secondary)]',
    input:
      'h-[38px] border-[var(--border-strong)] bg-[var(--surface-muted)] pl-[32px] text-[var(--text)] md:text-[13px] [&::-webkit-search-cancel-button]:hidden',
  },
  'top-bar': { icon: topBarSearchIconClass, input: topBarSearchInputClass },
};

type SearchFieldProps = Omit<
  ComponentProps<typeof Input>,
  'onChange' | 'type' | 'size'
> & {
  id: string;
  label: string;
  value: string;
  size?: keyof typeof searchSizes;
  onChange: (value: string) => void;
};

export function SearchField({
  id,
  label,
  size = 'default',
  onChange,
  ...props
}: SearchFieldProps) {
  const classes = searchSizes[size];
  return (
    <Field>
      <FieldLabel className="sr-only" htmlFor={id}>
        {label}
      </FieldLabel>
      <div className="relative">
        <Search aria-hidden="true" className={classes.icon} />
        <Input
          {...props}
          id={id}
          type="search"
          className={classes.input}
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
