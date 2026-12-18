import type { OnboardingStatusResponse } from './api';

export type OnboardingStage = OnboardingStatusResponse['step'];
export type OnboardingControllerState = {
  status: OnboardingStatusResponse;
  step: OnboardingStage;
};

const onboardingStageOrder: readonly OnboardingStage[] = [
  'identity',
  'model',
  'workspace',
  'assignment',
  'verification',
  'complete',
];

type OnboardingControllerEvent =
  | { type: 'loaded'; status: OnboardingStatusResponse }
  | { type: 'navigate'; step: OnboardingStage };

// Status owns validity and the version fence. Navigation never edits progress
// or infers readiness from references that the server has already invalidated.
export function onboardingControllerReducer(
  state: OnboardingControllerState | null,
  event: OnboardingControllerEvent,
): OnboardingControllerState | null {
  if (event.type === 'loaded') {
    if (
      state?.status.setup &&
      event.status.setup?.id === state.status.setup.id &&
      event.status.setup.version < state.status.setup.version
    )
      return state;
    const saved = onboardingStageOrder.indexOf(event.status.step);
    const followServer =
      !state ||
      state.status.setup?.id !== event.status.setup?.id ||
      saved < onboardingStageOrder.indexOf(state.step) ||
      (saved < onboardingStageOrder.indexOf(state.status.step) &&
        (event.status.setup?.version ?? 0) >
          (state.status.setup?.version ?? 0));
    return {
      status: event.status,
      step: followServer ? event.status.step : state.step,
    };
  }
  if (
    !state ||
    onboardingStageOrder.indexOf(event.step) >
      onboardingStageOrder.indexOf(state.status.step)
  )
    return state;
  return { ...state, step: event.step };
}
