import type { OnboardingOperationResult } from '../../domain/onboarding/types.js';
import { ApplicationError } from '../common/application-error.js';
import type { OnboardingMutationContext } from './setup-service.js';
import { onboardingRequestHash } from './operations.js';

export interface OnboardingAssignmentInput {
  setupId: string;
  expectedVersion: number;
  channels: Array<{
    externalConversationId: string;
    approverUserId?: string;
    replyUserIds: string[];
  }>;
}

export class OnboardingApproverError extends ApplicationError {
  constructor(
    readonly externalConversationId: string,
    title: string,
    approver: string,
  ) {
    super(
      'INVALID_REQUEST',
      `${approver} is not a member of #${title}. Choose a member of that channel.`,
    );
  }
}

// The database store commits the assignment, desired state and receipt together.
export interface OnboardingAssignmentStore {
  save(
    input: OnboardingMutationContext &
      OnboardingAssignmentInput & {
        requestHash: string;
      },
  ): Promise<OnboardingOperationResult>;
}

export class OnboardingAssignmentService {
  constructor(private readonly store: OnboardingAssignmentStore) {}

  async save(
    context: OnboardingMutationContext,
    input: OnboardingAssignmentInput,
  ) {
    if (
      ![
        context.appId,
        context.actorId,
        context.idempotencyKey,
        input.setupId,
      ].every(
        (value) => typeof value === 'string' && value.trim().length > 0,
      ) ||
      context.idempotencyKey.length > 200 ||
      !Number.isInteger(input.expectedVersion) ||
      input.expectedVersion < 1 ||
      !Array.isArray(input.channels) ||
      input.channels.length < 1 ||
      input.channels.length > 10
    ) {
      throw new ApplicationError(
        'INVALID_REQUEST',
        'Choose 1 to 10 channels and a valid request key.',
      );
    }
    const seen = new Set<string>();
    const channels = input.channels.map((channel) => {
      const externalConversationId =
        typeof channel?.externalConversationId === 'string'
          ? channel.externalConversationId.trim()
          : '';
      if (
        !externalConversationId ||
        seen.has(externalConversationId) ||
        !Array.isArray(channel.replyUserIds) ||
        !channel.replyUserIds.every(validUserId) ||
        (channel.approverUserId !== undefined &&
          !validUserId(channel.approverUserId))
      )
        throw new ApplicationError(
          'INVALID_REQUEST',
          'Choose distinct channels and valid members.',
        );
      seen.add(externalConversationId);
      return {
        externalConversationId,
        ...(channel.approverUserId
          ? { approverUserId: channel.approverUserId.trim() }
          : {}),
        replyUserIds: [
          ...new Set(channel.replyUserIds.map((value) => value.trim())),
        ].sort(),
      };
    });
    const choices = {
      setupId: input.setupId,
      expectedVersion: input.expectedVersion,
      channels,
    };
    return this.store.save({
      ...context,
      ...choices,
      requestHash: onboardingRequestHash('assignment.save', choices),
    });
  }
}

function validUserId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(value.trim())
  );
}
