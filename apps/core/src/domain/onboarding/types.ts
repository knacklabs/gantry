export type OnboardingVerificationStatus =
  | 'pending'
  | 'inbound_received'
  | 'satisfied'
  | 'completed'
  | 'expired'
  | 'invalidated';
export type OnboardingProjectionStatus = 'pending' | 'failed' | 'applied';

export interface OnboardingSetup {
  id: string;
  appId: string;
  agentId: string;
  version: number;
  modelChoiceFingerprint: string | null;
  modelValidationFingerprint: string | null;
  modelValidationVersion: number | null;
  workspaceChoiceFingerprint: string | null;
  workspaceVersion: number | null;
  providerAccountId: string | null;
  assignmentChoiceFingerprint: string | null;
  assignmentVersion: number | null;
  conversationId: string | null;
  installationId: string | null;
  installationCreatedByOnboarding: boolean;
  approverPersonId: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// Receipts contain references only. Never persist credentials or the plaintext challenge.
export interface OnboardingOperationResult {
  setupId?: string;
  setupVersion?: number;
  agentId?: string;
  providerAccountId?: string;
  conversationId?: string;
  installationId?: string;
  verificationId?: string;
  expiresAt?: string;
}

export interface OnboardingOperation {
  setupId: string;
  idempotencyKey: string;
  requestHash: string;
  resultJson: OnboardingOperationResult;
  createdAt: string;
}

export interface OnboardingVerification {
  id: string;
  setupId: string;
  setupVersion: number;
  challengeHash: string;
  agentId: string;
  providerAccountId: string;
  conversationId: string;
  threadId: string | null;
  inboundMessageId: string | null;
  outboundMessageId: string | null;
  runId: string | null;
  status: OnboardingVerificationStatus;
  projectionStatus: OnboardingProjectionStatus;
  expiresAt: string;
  satisfiedAt: string | null;
  projectedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OnboardingReminderDismissal {
  setupId: string;
  personId: string;
  dismissedAt: string;
}
