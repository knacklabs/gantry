import { Link, type LinkProps } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';

import { buttonVariants } from '../primitives/button';

/** The one way a detail page links back to its list: an outline button named after the list. */
export function BackLink({
  children,
  ...link
}: LinkProps & { children: ReactNode }) {
  return (
    <Link
      {...link}
      className={buttonVariants({
        size: 'sm',
        variant: 'outline',
        className: 'w-fit',
      })}
    >
      <ArrowLeft size={13} aria-hidden="true" /> {children}
    </Link>
  );
}
