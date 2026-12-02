import type { OnboardingRouteInput } from './browser-onboarding.js';
import { sendError } from '../http.js';

export async function handleOnboardingVerificationRoute(
  input: OnboardingRouteInput,
): Promise<void> {
  sendError(
    input.res,
    501,
    'NOT_IMPLEMENTED',
    'This onboarding step is not available yet.',
  );
}
