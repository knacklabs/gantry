import { useId } from 'react';

import { Field, FieldLabel } from '../primitives/field';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../primitives/select';

export type SelectOption<T extends string> = {
  label: string;
  value: T;
};

export function SelectField<T extends string>({
  disabled = false,
  invalid = false,
  label,
  onValueChange,
  options,
  placeholder,
  value,
  size = 'default',
}: {
  disabled?: boolean;
  invalid?: boolean;
  label: string;
  onValueChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  placeholder?: string;
  value: T;
  // Compact fits a page-header toolbar: the label becomes the accessible name only.
  size?: 'default' | 'compact';
}) {
  const compact = size === 'compact';
  const id = useId();
  return (
    <Field
      className={compact ? 'w-44 shrink-0' : undefined}
      data-disabled={disabled || undefined}
      data-invalid={invalid || undefined}
    >
      <FieldLabel className={compact ? 'sr-only' : undefined} htmlFor={id}>
        {label}
      </FieldLabel>
      <Select
        disabled={disabled}
        onValueChange={(next) => onValueChange(next as T)}
        value={value}
      >
        <SelectTrigger
          aria-invalid={invalid || undefined}
          className="w-full"
          id={id}
        >
          <SelectValue placeholder={placeholder ?? label} />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}
