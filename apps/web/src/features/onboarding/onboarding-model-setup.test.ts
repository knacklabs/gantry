import { describe, expect, it } from 'vitest';

import type { OnboardingStatusResponse } from './api';
import { onboardingControllerReducer } from './state';

// Pure navigation owns this matrix. The screen flows own persistence and reload
// proof in the core browser lane; no transport fake decides these transitions.
function status(
  step: OnboardingStatusResponse['step'],
  version = 1,
): OnboardingStatusResponse {
  return {
    step,
    setup:
      step === 'identity'
        ? null
        : {
            id: 'setup',
            version,
            agentId: 'employee',
            providerAccountId: null,
            conversationId: null,
            approverPersonId: null,
            completedAt: null,
          },
    agent: null,
    workspace: null,
    conversation: null,
    verification: null,
  };
}

describe('onboarding step controller', () => {
  it.each([
    'identity',
    'model',
    'workspace',
    'assignment',
    'verification',
    'complete',
  ] as const)('resumes the server-authorized %s step', (step) => {
    expect(
      onboardingControllerReducer(null, {
        type: 'loaded',
        status: status(step),
      })?.step,
    ).toBe(step);
  });

  it('allows earlier steps without changing saved progress and refuses future steps', () => {
    const saved = status('assignment');
    const loaded = onboardingControllerReducer(null, {
      type: 'loaded',
      status: saved,
    });
    const earlier = onboardingControllerReducer(loaded, {
      type: 'navigate',
      step: 'model',
    });
    expect(earlier).toEqual({ status: saved, step: 'model' });
    expect(
      onboardingControllerReducer(earlier, {
        type: 'navigate',
        step: 'verification',
      }),
    ).toBe(earlier);
    expect(saved.step).toBe('assignment');
  });

  it('keeps an earlier screen on an unchanged refresh and follows upstream invalidation', () => {
    const loaded = onboardingControllerReducer(null, {
      type: 'loaded',
      status: status('verification', 4),
    });
    const editing = onboardingControllerReducer(loaded, {
      type: 'navigate',
      step: 'model',
    });
    expect(
      onboardingControllerReducer(editing, {
        type: 'loaded',
        status: status('verification', 4),
      })?.step,
    ).toBe('model');
    expect(
      onboardingControllerReducer(editing, {
        type: 'loaded',
        status: status('workspace', 5),
      })?.step,
    ).toBe('workspace');
    expect(
      onboardingControllerReducer(loaded, {
        type: 'loaded',
        status: status('model', 4),
      })?.step,
    ).toBe('model');
  });

  it('cannot authorize Console handoff by navigation', () => {
    const loaded = onboardingControllerReducer(null, {
      type: 'loaded',
      status: status('verification'),
    });
    expect(
      onboardingControllerReducer(loaded, {
        type: 'navigate',
        step: 'complete',
      }),
    ).toBe(loaded);
  });

  it('ignores a delayed status response from an older setup version', () => {
    const loaded = onboardingControllerReducer(null, {
      type: 'loaded',
      status: status('model', 5),
    });
    expect(
      onboardingControllerReducer(loaded, {
        type: 'loaded',
        status: status('complete', 4),
      }),
    ).toBe(loaded);
  });
});
