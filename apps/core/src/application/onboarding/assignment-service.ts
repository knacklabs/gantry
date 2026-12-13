import type { OnboardingOperationResult } from '../../domain/onboarding/types.js';
import { ApplicationError } from '../common/application-error.js';
import type { OnboardingMutationContext } from './setup-service.js';
import { onboardingRequestHash } from './operations.js';

export interface OnboardingAssignmentInput {
  setupId: string;
  expectedVersion: number;
  conversationId?: string;
  externalConversationId?: string;
  approverUserId?: string;
  replyUserIds: string[];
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
      ![input.conversationId, input.externalConversationId].some(
        (value) => typeof value === 'string' && value.trim().length > 0,
      ) ||
      context.idempotencyKey.length > 200 ||
      !Number.isInteger(input.expectedVersion) ||
      input.expectedVersion < 1 ||
      !Array.isArray(input.replyUserIds) ||
      !input.replyUserIds.every(validUserId) ||
      (input.approverUserId !== undefined && !validUserId(input.approverUserId))
    ) {
      throw new ApplicationError(
        'INVALID_REQUEST',
        'Choose a conversation, valid members and a request key.',
      );
    }
    const choices: OnboardingAssignmentInput = {
      setupId: input.setupId,
      expectedVersion: input.expectedVersion,
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.externalConversationId
        ? { externalConversationId: input.externalConversationId }
        : {}),
      ...(input.approverUserId
        ? { approverUserId: input.approverUserId.trim() }
        : {}),
      replyUserIds: [
        ...new Set(input.replyUserIds.map((value) => value.trim())),
      ].sort(),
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
