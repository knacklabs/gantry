import { describe, expect, it } from 'vitest';

import type { OnboardingStatusResponse } from './features/onboarding/api';
import { canOpenConsole } from './features/onboarding/steps/verification/verification-state';

const completed: OnboardingStatusResponse = {
  step: 'complete',
  setup: {
    id: 'setup',
    version: 4,
    agentId: 'employee',
    providerAccountId: 'workspace',
    conversationId: 'conversation',
    approverPersonId: 'approver',
    completedAt: '2026-12-10T00:00:00Z',
  },
  agent: null,
  workspace: null,
  slackCreateManifestUrl: null,
  slackPermissionGroups: [],
  conversation: null,
  conversations: [],
  verification: {
    id: 'verification',
    status: 'completed',
    projectionStatus: 'applied',
    expiresAt: '2026-12-10T00:00:00Z',
  },
};

// This pure gate is shared by the home entry and the Step 4 handoff. Browser
// E2E owns obtaining current-version completion through the real API.
describe('Console handoff', () => {
  it.each([
    'identity',
    'model',
    'workspace',
    'assignment',
    'verification',
  ] as const)(
    'keeps the Console handoff closed at the server-authorized %s step',
    (step) => expect(canOpenConsole({ ...completed, step })).toBe(false),
  );
  it.each([
    'pending',
    'inbound_received',
    'satisfied',
    'expired',
    'invalidated',
  ] as const)('cannot use a %s challenge as completed verification', (status) =>
    expect(
      canOpenConsole({
        ...completed,
        verification: { ...completed.verification!, status },
      }),
    ).toBe(false),
  );
  it.each(['pending', 'failed'] as const)(
    'keeps the handoff closed while runtime projection is %s',
    (projectionStatus) =>
      expect(
        canOpenConsole({
          ...completed,
          verification: { ...completed.verification!, projectionStatus },
        }),
      ).toBe(false),
  );
  it('requires saved completion as well as the completed response', () => {
    expect(canOpenConsole({ ...completed, setup: null })).toBe(false);
    expect(canOpenConsole({ ...completed, verification: null })).toBe(false);
    expect(
      canOpenConsole({
        ...completed,
        setup: { ...completed.setup!, completedAt: null },
      }),
    ).toBe(false);
    expect(canOpenConsole(completed)).toBe(true);
  });
});
