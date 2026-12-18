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
    const selection = {
      kind: 'assignment' as const,
      conversationId: 'new-conversation',
      installationId: 'new-installation',
      installationCreatedByOnboarding: false,
      approverPersonId: 'new-approver',
      channels: [
        {
          conversationId: 'new-conversation',
          approverUserId: 'UAPPROVER',
          replyUserIds: [],
        },
      ],
    };
    const assignment = invalidateOnboardingChoices(setup, selection);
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
          ...selection,
          channels: [
            {
              ...selection.channels[0],
              conversationId: patch.conversationId ?? selection.conversationId,
            },
          ],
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
      invalidateOnboardingChoices({ ...setup, ...assignment }, selection),
    ).toBeNull();
  });

  it('invalidates assignment proof when any channel setting changes', () => {
    const choice = {
      kind: 'assignment' as const,
      conversationId: 'conversation',
      installationId: 'installation',
      installationCreatedByOnboarding: true,
      approverPersonId: 'approver',
      channels: [
        {
          conversationId: 'conversation',
          approverUserId: 'UAPPROVER',
          replyUserIds: ['UAPPROVER', 'UREPLIER'],
        },
        {
          conversationId: 'conversation-two',
          approverUserId: 'UAPPROVER2',
          replyUserIds: ['UAPPROVER2'],
        },
      ],
    };
    const saved = { ...setup, ...invalidateOnboardingChoices(setup, choice) };
    expect(
      invalidateOnboardingChoices(saved, {
        ...choice,
        channels: [
          {
            ...choice.channels[0],
            replyUserIds: ['UREPLIER', 'UAPPROVER', 'UREPLIER'],
          },
          choice.channels[1],
        ],
      }),
    ).toBeNull();
    for (const replyUserIds of [[], ['UAPPROVER']]) {
      const changed = invalidateOnboardingChoices(saved, {
        ...choice,
        channels: [{ ...choice.channels[0], replyUserIds }, choice.channels[1]],
      });
      expect(changed).toMatchObject({
        conversationId: 'conversation',
        assignmentVersion: 8,
      });
      expect(changed?.assignmentChoiceFingerprint).not.toBe(
        saved.assignmentChoiceFingerprint,
      );
    }
    const secondApproverChanged = invalidateOnboardingChoices(saved, {
      ...choice,
      channels: [
        choice.channels[0],
        { ...choice.channels[1], approverUserId: 'UOTHER' },
      ],
    });
    expect(secondApproverChanged).toMatchObject({ assignmentVersion: 8 });
    expect(secondApproverChanged?.assignmentChoiceFingerprint).not.toBe(
      saved.assignmentChoiceFingerprint,
    );
  });
});
