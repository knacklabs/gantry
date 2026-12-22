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
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import type { ReactNode } from 'react';

import { Empty, EmptyDescription } from '../primitives/empty';
import { PageState } from './page-state';
import { TableFrame } from './table-frame';
import { TablePager } from './table-pager';
import { useTablePage } from './use-table-page';

type DataTableProps<TData> = {
  columns: ColumnDef<TData>[];
  data: TData[];
  label: string;
  emptyMessage: ReactNode;
  loadingLabel?: string;
  isBusy?: boolean;
  filters?: readonly string[];
  sort?: string;
  descending?: boolean;
  onSortChange: (column: string, descending: boolean) => void;
  onRowClick?: (row: TData) => void;
} & (
  | { page: number; onPageChange: (page: number) => void }
  // Without a page control the table shows every row and no pager.
  | { page?: never; onPageChange?: never }
);

export function DataTable<TData>({
  columns,
  data,
  emptyMessage,
  page,
  label,
  loadingLabel,
  isBusy = false,
  filters,
  sort,
  descending = false,
  onPageChange,
  onSortChange,
  onRowClick,
}: DataTableProps<TData>) {
  const sorting: SortingState = sort ? [{ id: sort, desc: descending }] : [];
  const control =
    page === undefined || !onPageChange ? undefined : { page, onPageChange };
  const { total, ...paging } = useTablePage(data.length, control);
  const pageIndex = paging.page - 1;
  const table = useReactTable({
    columns,
    data,
    // The route owns pagination. Resetting it internally can loop on a sort change.
    autoResetPageIndex: false,
    // The URL always names a sort column, so toggle between the two directions.
    enableSortingRemoval: false,
    getCoreRowModel: getCoreRowModel(),
    ...(control && { getPaginationRowModel: getPaginationRowModel() }),
    getSortedRowModel: getSortedRowModel(),
    onSortingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sorting) : updater;
      if (next[0]) onSortChange(next[0].id, next[0].desc);
    },
    state: {
      pagination: { pageIndex, pageSize: paging.pageSize },
      sorting,
    },
  });

  return (
    <TableFrame
      label={label}
      page={paging.page}
      scrollResetKey={JSON.stringify([
        paging.pageSize,
        sort,
        descending,
        filters,
      ])}
      busy={isBusy && !loadingLabel}
      pager={
        control && (
          <TablePager
            label={label}
            {...paging}
            {...(loadingLabel ? { hasNext: false, disabled: true } : { total })}
          />
        )
      }
    >
      {loadingLabel ? (
        <PageState kind="loading" title={loadingLabel} />
      ) : data.length === 0 ? (
        typeof emptyMessage === 'string' ? (
          <Empty>
            <EmptyDescription>{emptyMessage}</EmptyDescription>
          </Empty>
        ) : (
          emptyMessage
        )
      ) : (
        <table className="w-full min-w-[680px] border-collapse text-left text-[length:var(--table-font-size)]">
          <thead>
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
            {table.getRowModel().rows.map((row) => (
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
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </TableFrame>
  );
}

function SortIcon({ direction }: { direction: false | 'asc' | 'desc' }) {
  if (direction === 'asc') return <ArrowUp size={14} aria-hidden="true" />;
  if (direction === 'desc') return <ArrowDown size={14} aria-hidden="true" />;
  return (
    <ArrowUpDown className="text-text-muted" size={14} aria-hidden="true" />
  );
}
