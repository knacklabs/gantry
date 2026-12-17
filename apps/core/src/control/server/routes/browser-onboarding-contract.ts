import type { AgentHarness } from '../../../shared/agent-engine.js';
import type { OnboardingModelCheckResult } from '../../../application/onboarding/model-validation.js';
import type {
  OnboardingOperationResult,
  OnboardingProjectionStatus,
  OnboardingVerificationStatus,
} from '../../../domain/onboarding/types.js';

export const ONBOARDING_CHANNEL_PROVIDER = 'slack';

export const ONBOARDING_ROUTES = {
  status: { method: 'GET', path: '/ui/api/onboarding/status' },
  setup: { method: 'POST', path: '/ui/api/onboarding/setup' },
  models: { method: 'GET', path: '/ui/api/onboarding/models' },
  modelCheck: { method: 'POST', path: '/ui/api/onboarding/model/check' },
  workspaceConnect: {
    method: 'POST',
    path: '/ui/api/onboarding/slack/connect',
  },
  workspaceDiscover: {
    method: 'GET',
    path: '/ui/api/onboarding/slack/channels',
  },
  workspaceJoin: {
    method: 'POST',
    path: '/ui/api/onboarding/slack/channels/join',
  },
  people: { method: 'GET', path: '/ui/api/onboarding/people' },
  members: { method: 'GET', path: '/ui/api/onboarding/members' },
  assignment: { method: 'POST', path: '/ui/api/onboarding/assignment' },
  verificationCreate: { method: 'POST', path: '/ui/api/onboarding/challenge' },
  verificationGet: { method: 'GET', path: '/ui/api/onboarding/verification' },
  verificationProject: {
    method: 'POST',
    path: '/ui/api/onboarding/verification/project',
  },
} as const;

export const ONBOARDING_MODEL_PROVIDERS = [
  'anthropic',
  'bedrock',
  'openai',
  'openrouter',
  'vertex',
] as const;
export type OnboardingModelProvider =
  (typeof ONBOARDING_MODEL_PROVIDERS)[number];
export interface OnboardingModelRequest {
  providerId: OnboardingModelProvider;
  authMode?: string;
  modelAlias: string;
  agentHarness: AgentHarness;
}
export interface OnboardingSetupRequest extends OnboardingModelRequest {
  name: string;
  jobTitle: string;
  rolePrompt: string;
}
export type OnboardingSetupResponse = OnboardingOperationResult;
export interface OnboardingModelCheckRequest extends Omit<
  OnboardingModelRequest,
  'modelAlias'
> {
  modelAlias?: string;
  credentialPayload?: Record<string, unknown>;
}
export type OnboardingModelCheckResponse = OnboardingModelCheckResult;
export interface OnboardingModelsResponse {
  providers: Array<{
    id: OnboardingModelProvider;
    label: string;
    authModes: Array<{
      id: string;
      label: string;
      fields: Array<{
        name: string;
        label: string;
        secret: boolean;
        required: boolean;
        multiline?: boolean;
      }>;
    }>;
  }>;
  aliases: [];
}
interface OnboardingConversation {
  id: string;
  title: string;
  externalConversationId: string;
  kind: 'direct' | 'group' | 'channel';
  approverExternalUserId: string | null;
  replyAllowedExternalUserIds: string[];
}

export interface OnboardingStatusResponse {
  slackCreateManifestUrl: string | null;
  slackPermissionGroups: Array<{
    title: string;
    description: string;
    scopes: string[];
  }>;
  setup: {
    id: string;
    version: number;
    agentId: string;
    providerAccountId: string | null;
    conversationId: string | null;
    approverPersonId: string | null;
    completedAt: string | null;
  } | null;
  agent: {
    id: string;
    name: string;
    jobTitle: string;
    rolePrompt: string;
    modelAlias: string;
    agentHarness: AgentHarness;
    providerId: string;
    authMode: string | null;
  } | null;
  workspace: { id: string; label: string } | null;
  conversation: OnboardingConversation | null;
  conversations: OnboardingConversation[];
  verification: OnboardingVerificationResponse | null;
  step:
    | 'identity'
    | 'model'
    | 'workspace'
    | 'assignment'
    | 'verification'
    | 'complete';
}
export interface OnboardingVersionRequest {
  expectedVersion: number;
}
export interface OnboardingPageRequest {
  cursor?: string;
  limit?: number;
}
export interface OnboardingWorkspaceDiscoverRequest extends OnboardingPageRequest {
  providerAccountId: string;
  query?: string;
}
export interface OnboardingWorkspaceConnectRequest extends OnboardingVersionRequest {
  appToken: string;
  botToken: string;
}
export type OnboardingWorkspaceConnectResponse = OnboardingOperationResult;
export interface OnboardingWorkspaceJoinRequest extends OnboardingVersionRequest {
  providerAccountId: string;
  externalConversationId: string;
  confirmOnly?: boolean;
}
export interface OnboardingWorkspaceDiscoverResponse {
  items: Array<{
    id: string;
    name: string;
    joined: boolean;
    kind: 'direct' | 'group' | 'channel';
    isPrivate: boolean;
  }>;
  nextCursor: string | null;
}
export type OnboardingWorkspaceJoinResponse = OnboardingOperationResult;
export interface OnboardingMembersRequest extends OnboardingPageRequest {
  providerAccountId: string;
  externalConversationId: string;
  refresh?: 1;
}
export interface OnboardingPerson {
  externalUserId: string;
  displayName: string;
  handle?: string;
  avatarUrl?: string;
}
export interface OnboardingPeopleRequest {
  providerAccountId: string;
  externalUserIds: string[];
  refresh?: 1;
}
export type OnboardingNamesStatus =
  | 'shown'
  | 'needs_permission'
  | 'unavailable';
export interface OnboardingPeopleResponse {
  people: OnboardingPerson[];
  namesStatus: OnboardingNamesStatus;
}
export interface OnboardingMembersResponse {
  members: OnboardingPerson[];
  namesStatus: OnboardingNamesStatus;
  nextCursor: string | null;
}
export interface OnboardingAssignmentRequest extends OnboardingVersionRequest {
  providerAccountId: string;
  channels: Array<{
    externalConversationId: string;
    approverExternalUserId?: string;
    replyAllowedExternalUserIds: string[];
  }>;
}
export type OnboardingAssignmentResponse = OnboardingOperationResult;
export interface OnboardingVerificationCreateRequest extends OnboardingVersionRequest {
  reissue: boolean;
}
export interface OnboardingVerificationCreateResponse extends OnboardingOperationResult {
  challenge: string;
}
export interface OnboardingVerificationGetRequest {
  verificationId?: string;
}
export interface OnboardingVerificationResponse {
  id: string;
  status: OnboardingVerificationStatus;
  projectionStatus: OnboardingProjectionStatus;
  expiresAt: string;
}
export interface OnboardingVerificationProjectRequest extends OnboardingVersionRequest {
  verificationId: string;
}
export type OnboardingVerificationProjectResponse = OnboardingOperationResult;
export type OnboardingErrorCode =
  | 'INVALID_REQUEST'
  | 'INVALID_CONTROL_ALLOWLIST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'REAUTHENTICATION_REQUIRED'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'NOT_IMPLEMENTED'
  | 'INTERNAL_ERROR'
  | 'UNAVAILABLE'
  | 'CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'ONBOARDING_SETUP_EXISTS'
  | 'MODEL_CHECK_FAILED'
  | 'SLACK_WRONG_TOKEN_TYPE'
  | 'SLACK_MISSING_SCOPE'
  | 'SLACK_TOKEN_REVOKED'
  | 'SLACK_UNKNOWN_WORKSPACE'
  | 'CONVERSATION_DISCOVERY_EMPTY'
  | 'CHALLENGE_EXPIRED'
  | 'CHALLENGE_ALREADY_ISSUED'
  | 'CHALLENGE_MISMATCH'
  | 'OUTBOUND_BEFORE_INBOUND'
  | 'RUNTIME_PROJECTION_FAILED';
