import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationPrevious,
  PaginationNext,
} from '../primitives/pagination';
import { SelectField } from './select-field';

export const tablePageSizes = [10, 25, 50] as const;

type TablePagerProps = {
  label: string;
  page: number;
  pageSize: number;
  sizes?: readonly number[];
  disabled?: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
} & ({ total: number; hasNext?: never } | { total?: never; hasNext: boolean });

export function TablePager({
  label,
  page,
  pageSize,
  sizes = tablePageSizes,
  total,
  hasNext,
  disabled,
  onPageChange,
  onPageSizeChange,
}: TablePagerProps) {
  const last =
    total === undefined
      ? page + Number(hasNext)
      : Math.max(1, Math.ceil(total / pageSize));
  const start = Math.max(1, Math.min(page - 1, last - 2));
  const pages = Array.from(
    { length: Math.min(last, 3) },
    (_, index) => start + index,
  );
  return (
    <Pagination
      aria-label={label + ' pagination'}
      className="min-h-[var(--table-pager-height)] flex-wrap items-center justify-between gap-2 border-t border-border px-[var(--table-cell-padding-inline)] py-2 text-meta tabular-nums text-text-secondary"
    >
      <div className="[&_[data-slot=field]]:flex-row [&_[data-slot=field]]:items-center [&_[data-slot=field-label]]:whitespace-nowrap [&_[data-slot=select-trigger]]:w-auto max-md:[&_[data-slot=select-trigger]]:min-h-[44px]">
        <SelectField
          label="Rows per page"
          value={String(pageSize)}
          disabled={disabled}
          options={sizes.map((size) => ({
            label: String(size),
            value: String(size),
          }))}
          onValueChange={(value) => onPageSizeChange(Number(value))}
        />
      </div>
      <span aria-live="polite">
        Page {page}
        {total !== undefined && (
          <>
            {' '}
            of {last} · {total} records
          </>
        )}
      </span>
      <PaginationContent className="flex-wrap [&_button]:min-w-8 [&_button]:w-auto [&_button]:px-1 max-md:[&_button]:min-h-[44px] max-md:[&_button]:min-w-[44px] [&_button[aria-current]]:text-text [&_button[aria-current]]:opacity-100">
        <PaginationItem>
          <PaginationPrevious
            disabled={disabled || page <= 1}
            onClick={() => onPageChange(page - 1)}
          />
        </PaginationItem>
        {pages.map((number) => (
          <PaginationItem key={number}>
            <PaginationLink
              aria-label={'Page ' + number}
              isActive={page === number}
              disabled={disabled || last === 1}
              onClick={() => onPageChange(number)}
            >
              {number}
            </PaginationLink>
          </PaginationItem>
        ))}
        <PaginationItem>
          <PaginationNext
            disabled={disabled || page >= last}
            onClick={() => onPageChange(page + 1)}
          />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}
