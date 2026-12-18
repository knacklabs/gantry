import * as React from 'react';
import { cn } from '@/lib/utils';

import { Button } from '@/ui/primitives/button';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MoreHorizontalIcon,
} from 'lucide-react';

function Pagination({ className, ...props }: React.ComponentProps<'nav'>) {
  return (
    <nav
      role="navigation"
      aria-label="pagination"
      data-slot="pagination"
      className={cn('mx-auto flex w-full justify-center', className)}
      {...props}
    />
  );
}

function PaginationContent({
  className,
  ...props
}: React.ComponentProps<'ul'>) {
  return (
    <ul
      data-slot="pagination-content"
      className={cn('flex items-center gap-0.5', className)}
      {...props}
    />
  );
}

function PaginationItem({ ...props }: React.ComponentProps<'li'>) {
  return <li data-slot="pagination-item" {...props} />;
}

type PaginationLinkProps = {
  isActive?: boolean;
} & React.ComponentProps<typeof Button>;

function PaginationLink({ isActive, ...props }: PaginationLinkProps) {
  return (
    <Button
      type="button"
      size="icon"
      variant={isActive ? 'outline' : 'ghost'}
      aria-current={isActive ? 'page' : undefined}
      data-slot="pagination-link"
      {...props}
    />
  );
}

function PaginationPrevious(props: PaginationLinkProps) {
  return (
    <PaginationLink aria-label="Previous page" {...props}>
      <ChevronLeftIcon aria-hidden="true" />
    </PaginationLink>
  );
}

function PaginationNext(props: PaginationLinkProps) {
  return (
    <PaginationLink aria-label="Next page" {...props}>
      <ChevronRightIcon aria-hidden="true" />
    </PaginationLink>
  );
}

function PaginationEllipsis({
  className,
  ...props
}: React.ComponentProps<'span'>) {
  return (
    <span
      aria-hidden
      data-slot="pagination-ellipsis"
      className={cn(
        "flex size-8 items-center justify-center [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <MoreHorizontalIcon />
      <span className="sr-only">More pages</span>
    </span>
  );
}

export {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
};
