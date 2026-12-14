// forge-ui-ignore all-caps: the approved design uses uppercase DM Mono table headings.
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type ColumnDef,
  type SortingState,
  useReactTable,
} from '@tanstack/react-table';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';

import { Button } from '../primitives/button';

type DataTableProps<TData> = {
  columns: ColumnDef<TData>[];
  data: TData[];
  emptyMessage: string;
  page: number;
  pageSize?: number;
  pageCount?: number;
  total?: number;
  isBusy?: boolean;
  scrollClassName?: string;
  sort?: string;
  descending?: boolean;
  onPageChange: (page: number) => void;
  onSortChange: (column: string, descending: boolean) => void;
  onRowClick?: (row: TData) => void;
};

export function DataTable<TData>({
  columns,
  data,
  emptyMessage,
  page,
  pageSize = 6,
  pageCount: serverPageCount,
  total,
  isBusy = false,
  scrollClassName,
  sort,
  descending = false,
  onPageChange,
  onSortChange,
  onRowClick,
}: DataTableProps<TData>) {
  const sorting: SortingState = sort ? [{ id: sort, desc: descending }] : [];
  const pageCount =
    serverPageCount ?? Math.max(1, Math.ceil(data.length / pageSize));
  const pageIndex = Math.min(Math.max(0, page - 1), pageCount - 1);
  const table = useReactTable({
    columns,
    data,
    // The route owns pagination. Resetting it internally can loop on a sort change.
    autoResetPageIndex: false,
    // The URL always names a sort column, so toggle between the two directions.
    enableSortingRemoval: false,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    onSortingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sorting) : updater;
      if (next[0]) onSortChange(next[0].id, next[0].desc);
    },
    state: {
      pagination: { pageIndex, pageSize },
      sorting,
    },
  });

  const visiblePage = pageIndex + 1;

  return (
    <div className="min-w-0">
      <div
        aria-busy={isBusy || undefined}
        className={`overflow-auto ${scrollClassName ?? ''}`}
      >
        <table className="w-full min-w-[680px] border-collapse text-left text-[length:var(--table-font-size)]">
          <thead className="sticky top-0 z-10">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr
                className="border-b border-border bg-surface-muted"
                key={headerGroup.id}
              >
                {headerGroup.headers.map((header) => (
                  <th
                    className="h-[var(--table-header-height)] px-[var(--table-cell-padding-inline)] font-mono text-micro font-normal tracking-[0.07em] text-text-secondary uppercase"
                    key={header.id}
                    scope="col"
                    aria-sort={
                      header.column.getIsSorted() === 'asc'
                        ? 'ascending'
                        : header.column.getIsSorted() === 'desc'
                          ? 'descending'
                          : undefined
                    }
                  >
                    {header.isPlaceholder ? null : header.column.getCanSort() ? (
                      <button
                        className="inline-flex min-h-8 items-center gap-1.5 rounded px-1 tracking-[inherit] uppercase hover:text-text active:translate-y-px"
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                      >
                        {flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )}
                        <SortIcon direction={header.column.getIsSorted()} />
                      </button>
                    ) : (
                      flexRender(
                        header.column.columnDef.header,
                        header.getContext(),
                      )
                    )}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.length ? (
              table.getRowModel().rows.map((row) => (
                <tr
                  className={`border-b border-border last:border-0 hover:bg-surface-muted ${onRowClick ? 'cursor-pointer' : ''}`}
                  key={row.id}
                  onClick={(event) => {
                    if (
                      (event.target as HTMLElement).closest(
                        'a,button,input,select,textarea,[role="checkbox"]',
                      )
                    )
                      return;
                    onRowClick?.(row.original);
                  }}
                >
                  {row.getVisibleCells().map((cell) => (
                    <td
                      className="h-[var(--table-row-height)] px-[var(--table-cell-padding-inline)] py-[var(--table-cell-padding-block)] align-middle text-text-secondary"
                      key={cell.id}
                    >
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext(),
                      )}
                    </td>
                  ))}
                </tr>
              ))
            ) : (
              <tr>
                <td
                  className="h-28 px-[var(--table-cell-padding-inline)] text-center text-text-secondary"
                  colSpan={columns.length}
                >
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="flex min-h-[var(--table-pager-height)] items-center justify-between border-t border-border px-[var(--table-cell-padding-inline)] text-[length:var(--table-meta-font-size)] text-text-secondary">
        <span>
          Page {visiblePage} of {pageCount} · {total ?? data.length} records
        </span>
        <div className="flex gap-1">
          <Button
            size="icon"
            variant="outline"
            aria-label="Previous page"
            className="size-[var(--table-control-size)]"
            disabled={visiblePage <= 1}
            title="Previous page"
            onClick={() => onPageChange(visiblePage - 1)}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </Button>
          <Button
            size="icon"
            variant="outline"
            aria-label="Next page"
            className="size-[var(--table-control-size)]"
            disabled={visiblePage >= pageCount}
            title="Next page"
            onClick={() => onPageChange(visiblePage + 1)}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function SortIcon({ direction }: { direction: false | 'asc' | 'desc' }) {
  if (direction === 'asc') return <ArrowUp size={14} aria-hidden="true" />;
  if (direction === 'desc') return <ArrowDown size={14} aria-hidden="true" />;
  return (
    <ArrowUpDown className="text-text-muted" size={14} aria-hidden="true" />
  );
}
