import { describe, expect, it } from 'vitest';
import { invalidateOnboardingChoices } from '@core/application/onboarding/invalidation.js';
import type { OnboardingSetup } from '@core/domain/onboarding/types.js';

const setup: OnboardingSetup = {
  id: 'setup',
  appId: 'app',
  agentId: 'agent',
  version: 7,
  modelChoiceFingerprint: 'model',
  modelValidationFingerprint: 'checked',
  modelValidationVersion: 2,
  workspaceChoiceFingerprint: 'workspace',
  workspaceVersion: 3,
  providerAccountId: 'account',
  assignmentChoiceFingerprint: 'assignment',
  assignmentVersion: 4,
  conversationId: 'conversation',
  installationId: 'installation',
  installationCreatedByOnboarding: true,
  approverPersonId: 'approver',
  completedAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('onboarding dependency rules', () => {
  it('invalidates only dependent onboarding progress', () => {
    const model = invalidateOnboardingChoices(setup, {
      kind: 'model',
      fingerprint: 'new-model',
    });
    expect(model).toMatchObject({
      modelChoiceFingerprint: 'new-model',
      modelValidationFingerprint: null,
      modelValidationVersion: null,
      workspaceChoiceFingerprint: null,
      workspaceVersion: null,
      providerAccountId: null,
      assignmentChoiceFingerprint: null,
      assignmentVersion: null,
      conversationId: null,
      installationId: null,
      installationCreatedByOnboarding: false,
      approverPersonId: null,
    });
    const workspace = invalidateOnboardingChoices(setup, {
      kind: 'workspace',
      validated: true,
      providerAccountId: 'new-account',
      channel: 'slack',
    });
    expect(workspace).toMatchObject({
      modelChoiceFingerprint: 'model',
      modelValidationFingerprint: 'checked',
      modelValidationVersion: 2,
      workspaceVersion: 8,
      providerAccountId: 'new-account',
      assignmentChoiceFingerprint: null,
      assignmentVersion: null,
      conversationId: null,
      installationId: null,
      approverPersonId: null,
    });
    const assignment = invalidateOnboardingChoices(setup, {
      kind: 'assignment',
      approverUserId: 'UAPPROVER',
      replyUserIds: [],
      conversationId: 'new-conversation',
      installationId: 'new-installation',
      installationCreatedByOnboarding: false,
      approverPersonId: 'new-approver',
    });
    expect(assignment).toMatchObject({
      modelChoiceFingerprint: 'model',
      modelValidationFingerprint: 'checked',
      workspaceChoiceFingerprint: 'workspace',
      workspaceVersion: 3,
      providerAccountId: 'account',
      conversationId: 'new-conversation',
      installationId: 'new-installation',
      installationCreatedByOnboarding: false,
      assignmentVersion: 8,
      approverPersonId: 'new-approver',
    });

    for (const patch of [
      { conversationId: 'another-conversation' },
      { approverPersonId: 'another-approver' },
    ]) {
      const changed = invalidateOnboardingChoices(
        { ...setup, ...assignment },
        {
          kind: 'assignment',
          approverUserId: 'UAPPROVER',
          replyUserIds: [],
          conversationId: 'new-conversation',
          installationId: 'new-installation',
          installationCreatedByOnboarding: false,
          approverPersonId: 'new-approver',
          ...patch,
        },
      );
      expect(changed).toMatchObject({
        ...patch,
        modelChoiceFingerprint: 'model',
        workspaceChoiceFingerprint: 'workspace',
        assignmentVersion: 8,
      });
      expect(changed?.assignmentChoiceFingerprint).not.toBe(
        assignment?.assignmentChoiceFingerprint,
      );
    }
    expect(setup.version).toBe(7);
    expect(setup.conversationId).toBe('conversation');
    expect(
      invalidateOnboardingChoices(setup, {
        kind: 'model',
        fingerprint: 'model',
      }),
    ).toBeNull();
    const workspaceSetup = { ...setup, ...workspace };
    for (const patch of [
      { providerAccountId: 'another-account' },
      { channel: 'another-channel' },
    ]) {
      expect(
        invalidateOnboardingChoices(workspaceSetup, {
          kind: 'workspace',
          validated: true,
          providerAccountId: 'new-account',
          channel: 'slack',
          ...patch,
        }),
      ).toMatchObject({
        modelChoiceFingerprint: 'model',
        modelValidationFingerprint: 'checked',
        assignmentChoiceFingerprint: null,
        conversationId: null,
        approverPersonId: null,
      });
    }
    expect(
      invalidateOnboardingChoices(workspaceSetup, {
        kind: 'workspace',
        validated: true,
        providerAccountId: 'new-account',
        channel: 'slack',
      }),
    ).toBeNull();
    expect(
      invalidateOnboardingChoices(
        { ...setup, ...assignment },
        {
          kind: 'assignment',
          approverUserId: 'UAPPROVER',
          replyUserIds: [],
          conversationId: 'new-conversation',
          installationId: 'new-installation',
          installationCreatedByOnboarding: false,
          approverPersonId: 'new-approver',
        },
      ),
    ).toBeNull();
  });

  it('invalidates assignment proof when the reply list changes', () => {
    const choice = {
      kind: 'assignment' as const,
      approverUserId: 'UAPPROVER',
      conversationId: 'conversation',
      installationId: 'installation',
      installationCreatedByOnboarding: true,
      approverPersonId: 'approver',
      replyUserIds: ['UAPPROVER', 'UREPLIER'],
    };
    const saved = { ...setup, ...invalidateOnboardingChoices(setup, choice) };
    expect(
      invalidateOnboardingChoices(saved, {
        ...choice,
        replyUserIds: ['UREPLIER', 'UAPPROVER', 'UREPLIER'],
      }),
    ).toBeNull();
    for (const replyUserIds of [[], ['UAPPROVER']]) {
      const changed = invalidateOnboardingChoices(saved, {
        ...choice,
        replyUserIds,
      });
      expect(changed).toMatchObject({
        conversationId: 'conversation',
        assignmentVersion: 8,
      });
      expect(changed?.assignmentChoiceFingerprint).not.toBe(
        saved.assignmentChoiceFingerprint,
      );
    }
    // Two provider aliases can resolve to the same canonical person.
    expect(
      invalidateOnboardingChoices(saved, {
        ...choice,
        approverUserId: 'UOTHER',
      }),
    ).toMatchObject({ assignmentVersion: 8 });
  });
});
