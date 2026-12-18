import { useEffect, useRef } from 'react';
import { type ErrorComponentProps, useRouter } from '@tanstack/react-router';

import { Button } from '../ui/primitives/button';

export function ErrorRecovery({ reset }: { reset: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <section
      aria-labelledby="error-recovery-title"
      className="grid min-h-dvh place-items-center bg-background px-6 py-12 text-foreground"
    >
      <div className="w-full max-w-md">
        <h1
          ref={heading}
          id="error-recovery-title"
          tabIndex={-1}
          className="text-2xl font-semibold tracking-tight outline-none"
        >
          Something went wrong
        </h1>
        <p className="mt-3 text-base leading-relaxed text-muted-foreground">
          Gantry could not display this page. Retry, or reload the page if the
          problem continues.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Button className="min-h-11 px-4 transition-none" onClick={reset}>
            Retry
          </Button>
          <Button
            className="min-h-11 px-4 transition-none"
            variant="outline"
            onClick={() => window.location.reload()}
          >
            Reload
          </Button>
        </div>
      </div>
    </section>
  );
}

export function RouteErrorRecovery({ reset }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <ErrorRecovery
      reset={() => {
        // Loader errors have no boundary reset; invalidate retries those too.
        void router.invalidate();
        reset?.();
      }}
    />
  );
}
