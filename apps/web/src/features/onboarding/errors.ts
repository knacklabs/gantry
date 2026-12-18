import { useEffect } from 'react';

import { toast } from '../../ui/primitives/toast';
import type { OnboardingStage } from './state';

const INLINE_LIMIT = 140;

// The alert stays in the step even after its notification closes.
export function useOnboardingError(
  step: OnboardingStage | 'status',
  message: string | null,
) {
  useEffect(() => {
    if (!message || message.length <= INLINE_LIMIT) return;
    const id = `onboarding-${step}-error`;
    toast.error(message, { id });
    return () => {
      toast.dismiss(id);
    };
  }, [step, message]);
}
