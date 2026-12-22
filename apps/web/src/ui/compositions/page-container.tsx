import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils';

export function PageContainer({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      {...props}
      data-slot="page-container"
      className={cn('grid w-full min-w-0 grid-cols-1 gap-6', className)}
    />
  );
}
