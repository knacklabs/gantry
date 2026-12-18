import { useTablePage } from './use-table-page';

export function useLocalTablePage<T>(
  label: string,
  records: readonly T[] | undefined,
) {
  const paging = useTablePage(records?.length ?? 0);
  const { page, pageSize, total, ...actions } = paging;
  const start = (page - 1) * pageSize;
  return {
    rows: records?.slice(start, start + pageSize),
    frame: { label, page, scrollResetKey: String(pageSize) },
    pager: {
      label,
      page,
      pageSize,
      ...actions,
      ...(records ? { total } : { disabled: true, hasNext: false as const }),
    },
  };
}
