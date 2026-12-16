import { useState } from 'react';
import { tablePageSizes } from './table-pager';

type PageControl = { page: number; onPageChange: (page: number) => void };

export function useTablePage(total: number, control?: PageControl) {
  const [localPage, setLocalPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(tablePageSizes[0]);
  const onPageChange = control?.onPageChange ?? setLocalPage;
  const page = Math.min(
    control?.page ?? localPage,
    Math.max(1, Math.ceil(total / pageSize)),
  );
  function onPageSizeChange(size: number) {
    setPageSize(size);
    onPageChange(1);
  }
  return { total, page, pageSize, onPageChange, onPageSizeChange };
}
