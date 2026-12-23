import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';

import { cn } from '@/lib/utils';
import { Toaster } from '../primitives/toast';

const icon = 'size-4';

export function NotificationHost({
  onboarding,
  theme,
}: {
  onboarding: boolean;
  theme: 'light' | 'dark';
}) {
  return (
    <Toaster
      // An open modal dialog sets pointer-events: none on the page. Toasts stay clickable above it.
      className={cn(
        'pointer-events-auto',
        onboarding && 'onboarding-notifications',
      )}
      theme={theme}
      position="bottom-right"
      closeButton
      icons={{
        success: <CircleCheck aria-hidden="true" className={icon} />,
        error: <CircleAlert aria-hidden="true" className={icon} />,
        info: <Info aria-hidden="true" className={icon} />,
        warning: <TriangleAlert aria-hidden="true" className={icon} />,
      }}
      toastOptions={{
        style: {
          background: 'var(--surface)',
          color: 'var(--text)',
          borderColor: 'var(--border-strong)',
        },
        classNames: {
          description: 'text-text-secondary!',
          closeButton:
            'border-border-strong! bg-surface! text-text-secondary! hover:bg-surface-strong!',
          success: '[&_[data-icon]]:text-status-success',
          error: '[&_[data-icon]]:text-danger',
          info: '[&_[data-icon]]:text-text-secondary',
          warning: '[&_[data-icon]]:text-status-attention',
        },
      }}
    />
  );
}
