import { z } from 'zod';

import { tablePageSizes } from '../../../ui/compositions/table-pager';

export const auditPageSizeSchema = z.coerce
  .number()
  .refine((value) => tablePageSizes.some((size) => size === value))
  .optional()
  .catch(undefined);

// Each supported size divides the API's fixed block, so one read covers a page.
const blockSize = 50;

export function auditPagination(
  page: number,
  pageSize: number = tablePageSizes[0],
) {
  const start = (page - 1) * pageSize;
  return {
    page,
    pageSize,
    block: Math.floor(start / blockSize) + 1,
    offset: start % blockSize,
  };
}
