import type { OnboardingStatusResponse } from '../../api';

// Only the status endpoint establishes completion for the current setup version.
export function canOpenConsole(status: OnboardingStatusResponse): boolean {
  return (
    status.step === 'complete' &&
    !!status.setup?.completedAt &&
    status.verification?.status === 'completed' &&
    status.verification.projectionStatus === 'applied'
  );
}
