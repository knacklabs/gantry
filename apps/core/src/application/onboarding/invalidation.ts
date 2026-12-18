import type { OnboardingSetupChoices } from '../../domain/onboarding/ports.js';
import type { OnboardingSetup } from '../../domain/onboarding/types.js';
import { stableSha256Json } from '../../shared/stable-hash.js';

type AssignmentChoice = Pick<
  OnboardingSetupChoices,
  | 'conversationId'
  | 'installationId'
  | 'installationCreatedByOnboarding'
  | 'approverPersonId'
>;

export type OnboardingChoiceChange =
  | { kind: 'model'; fingerprint: string }
  | { kind: 'model-validation'; choiceFingerprint: string; fingerprint: string }
  | {
      kind: 'workspace';
      channel: string;
      providerAccountId: string;
      validated: boolean;
    }
  | ({
      kind: 'assignment';
      channels: Array<{
        conversationId: string;
        approverUserId: string;
        replyUserIds: string[];
      }>;
    } & AssignmentChoice);

// A null result means navigation or an unchanged choice: do not call updateChoices.
// updateChoices owns the version increment, completion reset and verification retirement.
export function invalidateOnboardingChoices(
  setup: OnboardingSetup,
  change: OnboardingChoiceChange,
): OnboardingSetupChoices | null {
  const choices: OnboardingSetupChoices = {
    modelChoiceFingerprint: setup.modelChoiceFingerprint,
    modelValidationFingerprint: setup.modelValidationFingerprint,
    modelValidationVersion: setup.modelValidationVersion,
    workspaceChoiceFingerprint: setup.workspaceChoiceFingerprint,
    workspaceVersion: setup.workspaceVersion,
    providerAccountId: setup.providerAccountId,
    assignmentChoiceFingerprint: setup.assignmentChoiceFingerprint,
    assignmentVersion: setup.assignmentVersion,
    conversationId: setup.conversationId,
    installationId: setup.installationId,
    installationCreatedByOnboarding: setup.installationCreatedByOnboarding,
    approverPersonId: setup.approverPersonId,
  };
  if (change.kind === 'model-validation') {
    if (
      setup.modelChoiceFingerprint !== change.choiceFingerprint ||
      (setup.modelValidationFingerprint === change.fingerprint &&
        setup.modelValidationVersion !== null)
    )
      return null;
    return {
      ...choices,
      modelValidationFingerprint: change.fingerprint,
      modelValidationVersion: setup.version + 1,
    };
  }
  if (change.kind === 'assignment') {
    const assignment = {
      conversationId: change.conversationId,
      installationId: change.installationId,
      installationCreatedByOnboarding: change.installationCreatedByOnboarding,
      approverPersonId: change.approverPersonId,
    };
    const fingerprint = stableSha256Json({
      ...assignment,
      channels: change.channels.map(
        ({ conversationId, approverUserId, replyUserIds }) => ({
          conversationId,
          approverUserId: approverUserId.trim(),
          replyUserIds: [
            ...new Set(replyUserIds.map((value) => value.trim())),
          ].sort(),
        }),
      ),
    });
    if (setup.assignmentChoiceFingerprint === fingerprint) return null;
    return {
      ...choices,
      ...assignment,
      assignmentChoiceFingerprint: fingerprint,
      assignmentVersion: setup.version + 1,
    };
  }
  if (change.kind === 'workspace') {
    const fingerprint = stableSha256Json({
      channel: change.channel,
      providerAccountId: change.providerAccountId,
    });
    if (
      setup.providerAccountId === change.providerAccountId &&
      (!change.validated || setup.workspaceChoiceFingerprint === fingerprint)
    )
      return null;
    choices.workspaceChoiceFingerprint = change.validated ? fingerprint : null;
    choices.workspaceVersion = change.validated ? setup.version + 1 : null;
    choices.providerAccountId = change.providerAccountId;
  } else {
    if (setup.modelChoiceFingerprint === change.fingerprint) return null;
    choices.modelChoiceFingerprint = change.fingerprint;
    choices.modelValidationFingerprint = null;
    choices.modelValidationVersion = null;
    choices.workspaceChoiceFingerprint = null;
    choices.workspaceVersion = null;
    choices.providerAccountId = null;
  }
  return {
    ...choices,
    assignmentChoiceFingerprint: null,
    assignmentVersion: null,
    conversationId: null,
    installationId: null,
    installationCreatedByOnboarding: false,
    approverPersonId: null,
  };
}
