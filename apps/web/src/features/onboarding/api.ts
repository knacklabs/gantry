import { browserCsrfHeader, browserFetch } from '../../lib/auth/browser-auth';
import type {
  OnboardingAssignmentRequest,
  OnboardingAssignmentResponse,
  OnboardingErrorCode,
  OnboardingPeopleRequest,
  OnboardingPeopleResponse,
  OnboardingMembersRequest,
  OnboardingMembersResponse,
  OnboardingModelCheckRequest,
  OnboardingModelCheckResponse,
  OnboardingModelsResponse,
  OnboardingSetupRequest,
  OnboardingSetupResponse,
  OnboardingStatusResponse,
  OnboardingVerificationCreateRequest,
  OnboardingVerificationCreateResponse,
  OnboardingVerificationGetRequest,
  OnboardingVerificationProjectRequest,
  OnboardingVerificationProjectResponse,
  OnboardingVerificationResponse,
  OnboardingWorkspaceConnectRequest,
  OnboardingWorkspaceConnectResponse,
  OnboardingWorkspaceDiscoverRequest,
  OnboardingWorkspaceDiscoverResponse,
  OnboardingWorkspaceJoinRequest,
  OnboardingWorkspaceJoinResponse,
} from './api-types';

export type * from './api-types';

export type OnboardingMutationOptions = {
  // Keep this key for an explicit retry of the same payload. Never keep secrets
  // in query keys, browser storage, error objects, or mutation caches.
  idempotencyKey: string;
  signal?: AbortSignal;
};

const recoveryMessages: Record<OnboardingErrorCode, string> = {
  UNAVAILABLE:
    'Slack could not be reached. Check workspace access, then retry.',
  INTERNAL_ERROR:
    'Onboarding could not load or save this request. Please retry.',
  NOT_FOUND:
    'This setup could not be found. Reload to check your saved progress.',
  METHOD_NOT_ALLOWED:
    'This setup request is unavailable. Reload and try again.',
  UNAUTHORIZED: 'Sign in again, then return to setup.',
  FORBIDDEN: 'Ask an administrator to finish this setup.',
  REAUTHENTICATION_REQUIRED: 'Sign in again, then review and retry this step.',
  CONFLICT: 'Setup changed. Reload its saved progress before trying again.',
  IDEMPOTENCY_CONFLICT:
    'This request key was already used. Reload and review your choices before saving again.',
  ONBOARDING_SETUP_EXISTS:
    'An employee setup already exists. Reload to resume it.',
  INVALID_REQUEST: 'Check the fields and try again.',
  INVALID_CONTROL_ALLOWLIST:
    'Check that the approver belongs to this conversation, then retry.',
  MODEL_CHECK_FAILED:
    'Validate the model configuration before saving the employee.',
  SLACK_WRONG_TOKEN_TYPE:
    'Check that you entered the Slack app token and bot token in the matching fields.',
  SLACK_MISSING_SCOPE:
    'Update the Slack app permissions, or invite the bot to the channel, then retry.',
  SLACK_TOKEN_REVOKED:
    'Create new Slack tokens and connect the workspace again.',
  SLACK_UNKNOWN_WORKSPACE:
    'Use app and bot tokens from the same Slack workspace.',
  CONVERSATION_DISCOVERY_EMPTY:
    'Invite the bot to a Slack channel, then refresh the channel list.',
  CHALLENGE_EXPIRED: 'Request a new challenge and send it in Slack.',
  CHALLENGE_ALREADY_ISSUED:
    'Use the current challenge, or explicitly request a new one.',
  CHALLENGE_MISMATCH:
    'Send the current challenge in the selected Slack conversation.',
  OUTBOUND_BEFORE_INBOUND:
    'Send the challenge in Slack and wait for the employee reply.',
  RUNTIME_PROJECTION_FAILED:
    'The runtime update failed. Retry the update to finish setup.',
  NOT_IMPLEMENTED:
    'This setup step is not available yet. Retry after Gantry has been updated.',
};

export class OnboardingApiError extends Error {
  constructor(
    readonly code: OnboardingErrorCode,
    readonly status: number,
    message?: unknown,
    readonly retryAfterSeconds?: number,
    readonly notMember = false,
    readonly externalConversationId?: string,
  ) {
    super(
      typeof message === 'string' && message.trim()
        ? message
        : recoveryMessages[code],
    );
    this.name = 'OnboardingApiError';
  }
}

type ReadOptions = { signal?: AbortSignal };

async function request<T>(
  path: string,
  options: ReadOptions = {},
  mutation?: { body: object; idempotencyKey: string },
): Promise<T> {
  if (
    mutation &&
    (!mutation.idempotencyKey.trim() || mutation.idempotencyKey.length > 200)
  )
    throw new OnboardingApiError('INVALID_REQUEST', 400);
  let response: Response;
  try {
    response = await browserFetch(`/ui/api/onboarding/${path}`, {
      method: mutation ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: options.signal,
      headers: mutation
        ? {
            ...browserCsrfHeader(),
            'Content-Type': 'application/json',
            'Idempotency-Key': mutation.idempotencyKey,
          }
        : undefined,
      body: mutation ? JSON.stringify(mutation.body) : undefined,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new OnboardingApiError('INTERNAL_ERROR', 0);
  }
  const retry = response.headers.get('Retry-After');
  const retryAfterSeconds =
    retry && /^\d+$/.test(retry) ? Number(retry) : undefined;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new OnboardingApiError(
      'INTERNAL_ERROR',
      response.status,
      undefined,
      retryAfterSeconds,
    );
  }
  if (!response.ok) {
    const error =
      body &&
      typeof body === 'object' &&
      'error' in body &&
      body.error &&
      typeof body.error === 'object'
        ? body.error
        : {};
    const code = 'code' in error ? error.code : undefined;
    const message = 'message' in error ? error.message : undefined;
    const details = 'details' in error ? error.details : undefined;
    // A generic server error gives no guidance for finding a Slack approver.
    if (
      path.startsWith('members?') &&
      code === 'UNAVAILABLE' &&
      message === recoveryMessages.INTERNAL_ERROR
    )
      throw new OnboardingApiError(code, response.status);
    throw new OnboardingApiError(
      typeof code === 'string' && Object.hasOwn(recoveryMessages, code)
        ? (code as OnboardingErrorCode)
        : 'INTERNAL_ERROR',
      response.status,
      message,
      retryAfterSeconds,
      details !== null &&
        typeof details === 'object' &&
        'isMember' in details &&
        details.isMember === false,
      details &&
        typeof details === 'object' &&
        'externalConversationId' in details &&
        typeof details.externalConversationId === 'string'
        ? details.externalConversationId
        : undefined,
    );
  }
  return body as T;
}

function query(path: string, params: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  return `${path}?${search}`;
}

function mutate<T>(
  path: string,
  body: object,
  options: OnboardingMutationOptions,
) {
  return request<T>(path, options, {
    body,
    idempotencyKey: options.idempotencyKey,
  });
}

export const onboardingApi = {
  status: (options?: ReadOptions) =>
    request<OnboardingStatusResponse>('status', options),
  models: (options?: ReadOptions) =>
    request<OnboardingModelsResponse>('models', options),
  setup: (body: OnboardingSetupRequest, options: OnboardingMutationOptions) =>
    mutate<OnboardingSetupResponse>('setup', body, options),
  checkModel: (
    body: OnboardingModelCheckRequest,
    options: OnboardingMutationOptions,
  ) => mutate<OnboardingModelCheckResponse>('model/check', body, options),
  connectWorkspace: (
    body: OnboardingWorkspaceConnectRequest,
    options: OnboardingMutationOptions,
  ) =>
    mutate<OnboardingWorkspaceConnectResponse>('slack/connect', body, options),
  channels: (
    params: OnboardingWorkspaceDiscoverRequest,
    options?: ReadOptions,
  ) =>
    request<OnboardingWorkspaceDiscoverResponse>(
      query('slack/channels', params),
      options,
    ),
  joinChannel: (
    body: OnboardingWorkspaceJoinRequest,
    options: OnboardingMutationOptions,
  ) =>
    mutate<OnboardingWorkspaceJoinResponse>(
      'slack/channels/join',
      body,
      options,
    ),
  people: (params: OnboardingPeopleRequest, options?: ReadOptions) =>
    request<OnboardingPeopleResponse>(query('people', params), options),
  members: (params: OnboardingMembersRequest, options?: ReadOptions) =>
    request<OnboardingMembersResponse>(query('members', params), options),
  assign: (
    body: OnboardingAssignmentRequest,
    options: OnboardingMutationOptions,
  ) => mutate<OnboardingAssignmentResponse>('assignment', body, options),
  createChallenge: (
    body: OnboardingVerificationCreateRequest,
    options: OnboardingMutationOptions,
  ) => mutate<OnboardingVerificationCreateResponse>('challenge', body, options),
  verification: (
    params: OnboardingVerificationGetRequest = {},
    options?: ReadOptions,
  ) =>
    request<OnboardingVerificationResponse>(
      query('verification', params),
      options,
    ),
  project: (
    body: OnboardingVerificationProjectRequest,
    options: OnboardingMutationOptions,
  ) =>
    mutate<OnboardingVerificationProjectResponse>(
      'verification/project',
      body,
      options,
    ),
};
