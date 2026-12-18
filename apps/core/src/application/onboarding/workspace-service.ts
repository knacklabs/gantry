import { ApplicationError } from '../common/application-error.js';
import type { OnboardingOperationResult } from '../../domain/onboarding/types.js';
import type { DiscoveredConversationPage } from '../provider-conversations/provider-conversation-control-use-cases.js';
import type { OnboardingMutationContext } from './setup-service.js';
import { onboardingRequestHash } from './operations.js';

export class OnboardingMembershipError extends ApplicationError {
  constructor() {
    super(
      'UNAVAILABLE',
      'The bot is not in this channel. Join the public channel or invite the bot, then retry.',
    );
  }
}

export interface OnboardingWorkspaceConnectInput {
  setupId: string;
  expectedVersion: number;
  appToken: string;
  botToken: string;
}
export interface OnboardingWorkspaceJoinInput {
  setupId: string;
  expectedVersion: number;
  providerAccountId: string;
  externalConversationId: string;
  confirmOnly?: boolean;
}
export interface OnboardingWorkspaceDiscoveryInput {
  appId: string;
  providerAccountId: string;
  query?: string;
  cursor?: string;
  limit?: number;
}
export interface OnboardingWorkspaceStore {
  connect(
    input: OnboardingMutationContext &
      OnboardingWorkspaceConnectInput & { requestHash: string },
  ): Promise<OnboardingOperationResult>;
  discover(
    input: OnboardingWorkspaceDiscoveryInput,
  ): Promise<DiscoveredConversationPage>;
  join(
    input: OnboardingMutationContext &
      OnboardingWorkspaceJoinInput & { requestHash: string },
  ): Promise<OnboardingOperationResult>;
}
export class OnboardingWorkspaceService {
  constructor(private readonly store: OnboardingWorkspaceStore) {}
  connect(
    context: OnboardingMutationContext,
    input: OnboardingWorkspaceConnectInput,
  ) {
    validateMutation(context, input);
    if (!input.appToken?.trim() || !input.botToken?.trim()) invalid();
    const choices = {
      setupId: input.setupId,
      expectedVersion: input.expectedVersion,
      appToken: input.appToken.trim(),
      botToken: input.botToken.trim(),
    };
    return this.store.connect({
      ...context,
      ...choices,
      requestHash: onboardingRequestHash('workspace.connect', choices),
    });
  }
  discover(input: OnboardingWorkspaceDiscoveryInput) {
    if (
      !input.appId?.trim() ||
      !input.providerAccountId?.trim() ||
      (input.limit !== undefined &&
        (!Number.isInteger(input.limit) ||
          input.limit < 1 ||
          input.limit > 100)) ||
      (input.query !== undefined &&
        (typeof input.query !== 'string' || input.query.length > 80)) ||
      (input.cursor !== undefined &&
        (typeof input.cursor !== 'string' || input.cursor.length > 1000))
    )
      invalid();
    const query = input.query?.trim().replace(/^#/, '').trimStart();
    return this.store.discover({
      ...input,
      query: query || undefined,
      limit: input.limit ?? 100,
    });
  }
  join(
    context: OnboardingMutationContext,
    input: OnboardingWorkspaceJoinInput,
  ) {
    validateMutation(context, input);
    if (
      !input.providerAccountId?.trim() ||
      !/^[CGD][A-Z0-9]{7,20}$/.test(input.externalConversationId) ||
      (input.confirmOnly !== undefined &&
        typeof input.confirmOnly !== 'boolean')
    )
      invalid();
    const choices = {
      setupId: input.setupId,
      expectedVersion: input.expectedVersion,
      providerAccountId: input.providerAccountId,
      externalConversationId: input.externalConversationId,
      ...(input.confirmOnly !== undefined
        ? { confirmOnly: input.confirmOnly }
        : {}),
    };
    return this.store.join({
      ...context,
      ...choices,
      requestHash: onboardingRequestHash('workspace.join', choices),
    });
  }
}
function validateMutation(
  context: OnboardingMutationContext,
  input: { setupId: string; expectedVersion: number },
) {
  if (
    ![
      context.appId,
      context.actorId,
      context.idempotencyKey,
      input.setupId,
    ].every((value) => typeof value === 'string' && value.trim()) ||
    context.idempotencyKey.length > 200 ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1
  )
    invalid();
}
function invalid(): never {
  throw new ApplicationError(
    'INVALID_REQUEST',
    'Provide the saved setup, workspace choices and a valid request key.',
  );
}
