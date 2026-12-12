import { ApplicationError } from '../common/application-error.js';
import { stableSha256Json } from '../../shared/stable-hash.js';
import type { OnboardingOperation } from '../../domain/onboarding/types.js';

export function onboardingRequestHash(
  operation: string,
  payload: unknown,
): string {
  return stableSha256Json({ operation, payload });
}

export function replayOnboardingOperation(
  operation: OnboardingOperation,
  requestHash: string,
) {
  if (operation.requestHash !== requestHash) {
    throw new ApplicationError(
      'IDEMPOTENCY_CONFLICT',
      'This request key was already used for different choices. Start a new request.',
    );
  }
  return operation.resultJson;
}
