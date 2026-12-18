import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useReducer } from 'react';

import { rootRoute } from '../../../app/root-route';
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '../../../ui/primitives/alert';
import { Button, buttonVariants } from '../../../ui/primitives/button';
import { onboardingApi } from '../api';

const STATUS_REFRESH_INTERVAL_MS = 30_000;
const CONTROL_CLASS =
  'min-h-11 transition-none active:not-aria-[haspopup]:translate-y-0';

function isDismissed(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === 'dismissed';
  } catch {
    return false;
  }
}

function dismiss(key: string): void {
  try {
    window.localStorage.setItem(key, 'dismissed');
  } catch {
    // An unavailable preference store leaves the reminder visible.
  }
}

export function ConsoleOnboardingReminder() {
  const { session } = rootRoute.useRouteContext();
  const administrator = session?.principal.role === 'administrator';
  const [, refreshDismissal] = useReducer(
    (revision: number) => revision + 1,
    0,
  );
  const status = useQuery({
    queryKey: ['onboarding', 'status'],
    queryFn: ({ signal }) => onboardingApi.status({ signal }),
    enabled: administrator,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: STATUS_REFRESH_INTERVAL_MS,
    retry: false,
  });

  if (!administrator) return null;
  // Browser authentication serves the default app; localStorage is origin-scoped.
  const key = `gantry.ui.onboarding-reminder.v1:default:${status.data?.setup?.id ?? 'unstarted'}`;
  if (
    !status.isError &&
    !status.isPending &&
    (status.data.step === 'complete' || isDismissed(key))
  )
    return null;

  return (
    <Alert
      role="region"
      aria-label="Finish employee setup"
      className="mb-5 border-border bg-surface p-4 text-text"
    >
      <AlertTitle>
        <h2 className="m-0 text-base font-semibold">Finish employee setup</h2>
      </AlertTitle>
      <AlertDescription className="text-text-secondary">
        {status.isError ? (
          <p role="alert">
            Setup status could not load. Retry to check your saved progress.
          </p>
        ) : status.isPending ? (
          <p role="status">Checking employee setup…</p>
        ) : (
          <p>
            Your AI employee setup is not finished. Pick up where you left off.
          </p>
        )}
      </AlertDescription>
      {status.isError ? (
        <div className="mt-3">
          <Button
            variant="outline"
            className={CONTROL_CLASS}
            disabled={status.isFetching}
            onClick={() => void status.refetch()}
          >
            {status.isFetching ? 'Retrying…' : 'Retry'}
          </Button>
        </div>
      ) : status.isPending ? null : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Link
            to="/onboarding"
            className={buttonVariants({ className: CONTROL_CLASS })}
          >
            Resume setup
          </Link>
          <Button
            variant="outline"
            className={CONTROL_CLASS}
            aria-label="Dismiss setup reminder"
            onClick={() => {
              dismiss(key);
              refreshDismissal();
            }}
          >
            Dismiss
          </Button>
        </div>
      )}
    </Alert>
  );
}
