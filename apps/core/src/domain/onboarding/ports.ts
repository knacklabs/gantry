import type {
  OnboardingOperation,
  OnboardingSetup,
  OnboardingVerification,
  OnboardingVerificationStatus,
} from './types.js';
import type { Conversation } from '../conversation/conversation.js';
import type {
  ConversationInstall,
  ProviderAccount,
} from '../provider/provider.js';

// Settings owns its document format; persistence supplies the canonical assignment records.
export type OnboardingAssignmentSettingsEditor = (input: {
  setupId: string;
  document: Record<string, unknown>;
  conversation: Conversation;
  installation: ConversationInstall;
  installationCreatedByOnboarding: boolean;
  previousInstallation?: ConversationInstall;
  previousConversation?: Conversation;
  approverUserId: string;
  replyUserIds: '*' | string[];
  now: string;
}) => Record<string, unknown> | null;

export interface OnboardingScope {
  appId: string;
  setupId: string;
}
export interface OnboardingVersionFence extends OnboardingScope {
  expectedVersion: number;
}

export type OnboardingSetupChoices = Pick<
  OnboardingSetup,
  | 'modelChoiceFingerprint'
  | 'modelValidationFingerprint'
  | 'modelValidationVersion'
  | 'workspaceChoiceFingerprint'
  | 'workspaceVersion'
  | 'providerAccountId'
  | 'assignmentChoiceFingerprint'
  | 'assignmentVersion'
  | 'conversationId'
  | 'installationId'
  | 'installationCreatedByOnboarding'
  | 'approverPersonId'
>;

// Implementations may bind these ports to the caller's transaction for atomic setup saves.
export interface OnboardingSetupRepository {
  getByAppId(appId: string): Promise<OnboardingSetup | null>;
  create(input: {
    id: string;
    appId: string;
    agentId: string;
    modelChoiceFingerprint?: string;
    modelValidationFingerprint?: string;
    now: string;
  }): Promise<OnboardingSetup>;
  // Compare-and-swap, increment version once, clear completedAt; stale writes return null.
  updateChoices(
    input: OnboardingVersionFence & {
      choices: OnboardingSetupChoices;
      now: string;
    },
  ): Promise<OnboardingSetup | null>;
  // Atomically require current setupVersion, satisfied verification and applied projection.
  complete(
    input: OnboardingVersionFence & {
      verificationId: string;
      now: string;
    },
  ): Promise<OnboardingSetup | null>;
}

export type OnboardingOperationWriteResult =
  | { outcome: 'stored' | 'replayed'; operation: OnboardingOperation }
  | { outcome: 'conflict' };

export interface OnboardingOperationRepository {
  get(
    input: OnboardingScope & { idempotencyKey: string },
  ): Promise<OnboardingOperation | null>;
  // Same setup/key/hash replays its receipt; a different hash conflicts without overwriting it.
  record(
    input: OnboardingScope & Omit<OnboardingOperation, 'setupId'>,
  ): Promise<OnboardingOperationWriteResult>;
}

export interface OnboardingVerificationRepository {
  get(
    input: OnboardingScope & { verificationId: string },
  ): Promise<OnboardingVerification | null>;
  latest(input: OnboardingScope): Promise<OnboardingVerification | null>;
  // Lock the setup and check its version before inserting; stale versions return null.
  create(
    input: OnboardingVersionFence & {
      verification: OnboardingVerification;
    },
  ): Promise<OnboardingVerification | null>;
  // Reissue retires only unsatisfied challenges; a satisfied one survives projection retries.
  invalidateUnsatisfied(
    input: OnboardingVersionFence & { now: string },
  ): Promise<boolean>;
  // Check both stored setup versions and expected status atomically; stale results return null.
  // Only forward status transitions are allowed; projection failure preserves satisfaction.
  advance(
    input: OnboardingVersionFence & {
      verificationId: string;
      expectedStatus: OnboardingVerificationStatus;
      changes: Pick<
        OnboardingVerification,
        | 'status'
        | 'projectionStatus'
        | 'inboundMessageId'
        | 'outboundMessageId'
        | 'runId'
        | 'satisfiedAt'
        | 'projectedAt'
        | 'completedAt'
      >;
      now: string;
    },
  ): Promise<OnboardingVerification | null>;
}

export type OnboardingWorkspaceSettingsEditor = (input: {
  document: Record<string, unknown>;
  account: ProviderAccount;
  previousAccount?: ProviderAccount;
}) => Record<string, unknown> | null;
