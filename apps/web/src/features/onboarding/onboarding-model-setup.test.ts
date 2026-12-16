import { describe, expect, it } from 'vitest';

import type { OnboardingStatusResponse } from './api';
import { onboardingControllerReducer } from './state';
import { identitySchema } from './splash/identity';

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
    slackCreateManifestUrl: null,
    slackPermissionGroups: [],
    conversation: null,
    conversations: [],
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
    for (const step of ['verification', 'complete'] as const) {
      const newer = status(step, 5);
      expect(
        onboardingControllerReducer(editing, { type: 'loaded', status: newer }),
      ).toEqual({ step: 'model', status: newer });
    }
    const workspace = onboardingControllerReducer(loaded, {
      type: 'navigate',
      step: 'workspace',
    });
    expect(
      onboardingControllerReducer(workspace, {
        type: 'loaded',
        status: status('model', 5),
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

// These field rules are independent of server navigation; the browser E2E owns
// submission and persistence. Blank or oversized identities must never advance.
describe('employee identity fields', () => {
  it.each([
    { name: '', jobTitle: 'Support' },
    { name: '   ', jobTitle: 'Support' },
    { name: 'Alex', jobTitle: '' },
    { name: 'Alex', jobTitle: '   ' },
    { name: 'x'.repeat(101), jobTitle: 'Support' },
    { name: 'Alex', jobTitle: 'x'.repeat(101) },
  ])('rejects invalid identity %j', (input) => {
    expect(identitySchema.safeParse(input).success).toBe(false);
  });
  it('trims identity fields and accepts their maximum length', () => {
    expect(
      identitySchema.parse({ name: ' Alex ', jobTitle: ' Support ' }),
    ).toEqual({ name: 'Alex', jobTitle: 'Support' });
    expect(
      identitySchema.safeParse({
        name: 'x'.repeat(100),
        jobTitle: 'x'.repeat(100),
      }).success,
    ).toBe(true);
  });
});
