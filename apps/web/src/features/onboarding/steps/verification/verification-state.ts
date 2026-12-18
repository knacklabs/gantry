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

export function verificationState(
  check: OnboardingStatusResponse['verification'] | undefined,
  complete: boolean,
  hasMessage: boolean,
  failedAction: 'create' | 'project' | null,
) {
  if (complete) return { label: 'Ready', checked: true };
  switch (check?.status) {
    case 'satisfied':
      if (check.projectionStatus === 'failed' || failedAction === 'project')
        return { label: 'The verification run failed', retry: 'project' };
      return { label: 'Message received', checked: true };
    case 'completed':
    case 'inbound_received':
      return { label: 'Message received', checked: true };
    case 'expired':
      return { label: 'This challenge expired', retry: 'create' };
    default:
      if (failedAction === 'create' || !hasMessage)
        return {
          label: 'Preparing your Slack message…',
          preparing: true,
          retry: failedAction === 'create' ? 'create' : undefined,
        };
      if (check?.status === 'invalidated')
        return {
          label: 'A newer challenge replaced this one',
          retry: 'create',
        };
      return { label: 'Waiting for your Slack message' };
  }
}
