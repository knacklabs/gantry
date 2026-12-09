import type {
  OnboardingOperationResult,
  OnboardingVerification,
} from '../../domain/onboarding/types.js';
import { ApplicationError } from '../common/application-error.js';
import { onboardingRequestHash } from './operations.js';
import type { OnboardingMutationContext } from './setup-service.js';

export interface VerificationInput {
  setupId: string;
  expectedVersion: number;
}
export type ChallengeResult = OnboardingOperationResult & {
  challenge?: string;
  code?: 'CHALLENGE_ALREADY_ISSUED';
};
export type VerificationFailure =
  | 'CHALLENGE_EXPIRED'
  | 'CHALLENGE_MISMATCH'
  | 'OUTBOUND_BEFORE_INBOUND'
  | 'RUNTIME_PROJECTION_FAILED';
export interface OnboardingVerificationStore {
  create(
    input: OnboardingMutationContext &
      VerificationInput & { reissue: boolean; requestHash: string },
  ): Promise<ChallengeResult>;
  get(input: {
    appId: string;
    setupId: string;
    verificationId?: string;
  }): Promise<OnboardingVerification | null>;
  project(
    input: OnboardingMutationContext &
      VerificationInput & { verificationId: string; requestHash: string },
    applyRuntime: (appId: string) => Promise<void>,
  ): Promise<{
    receipt: OnboardingOperationResult;
    failure?: VerificationFailure;
  }>;
}

export class OnboardingVerificationService {
  constructor(
    private readonly store: OnboardingVerificationStore,
    private readonly applyRuntime: (appId: string) => Promise<void>,
  ) {}

  create(
    context: OnboardingMutationContext,
    input: VerificationInput & { reissue: boolean },
  ) {
    validate(context, input);
    if (typeof input.reissue !== 'boolean')
      throw new ApplicationError(
        'INVALID_REQUEST',
        'Choose whether to reissue the code.',
      );
    const payload = {
      setupId: input.setupId,
      expectedVersion: input.expectedVersion,
      reissue: input.reissue,
    };
    return this.store.create({
      ...context,
      ...payload,
      requestHash: onboardingRequestHash('verification.create', payload),
    });
  }

  get(input: { appId: string; setupId: string; verificationId?: string }) {
    return this.store.get(input);
  }

  async project(
    context: OnboardingMutationContext,
    input: VerificationInput & { verificationId: string },
  ) {
    validate(context, input);
    if (!input.verificationId?.trim())
      throw new ApplicationError('INVALID_REQUEST', 'Choose a verification.');
    const payload = {
      setupId: input.setupId,
      expectedVersion: input.expectedVersion,
      verificationId: input.verificationId,
    };
    const result = await this.store.project(
      {
        ...context,
        ...payload,
        requestHash: onboardingRequestHash('verification.project', payload),
      },
      this.applyRuntime,
    );
    if (result.failure)
      throw new ApplicationError(
        result.failure,
        'Verification could not finish. Resume setup and retry.',
      );
    return result.receipt;
  }
}

function validate(
  context: OnboardingMutationContext,
  input: VerificationInput,
) {
  if (
    ![
      context.appId,
      context.actorId,
      context.idempotencyKey,
      input.setupId,
    ].every((value) => typeof value === 'string' && value.trim().length > 0) ||
    context.idempotencyKey.length > 200 ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1
  )
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Provide the saved setup version and a request key.',
    );
}
