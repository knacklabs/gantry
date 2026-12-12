import type { OnboardingOperationResult } from '../../domain/onboarding/types.js';
import {
  isAgentHarness,
  type AgentHarness,
} from '../../shared/agent-engine.js';
import { ApplicationError } from '../common/application-error.js';
import { onboardingRequestHash } from './operations.js';

export interface OnboardingInitialChoices {
  name: string;
  jobTitle: string;
  rolePrompt: string;
  modelAlias: string;
  providerId?: string;
  authMode?: string;
  agentHarness: AgentHarness;
}

export interface OnboardingMutationContext {
  appId: string;
  actorId: string;
  idempotencyKey: string;
  validatedModel?: {
    modelChoiceFingerprint: string;
    modelValidationFingerprint: string;
  };
}

// The database implementation owns one transaction across all first-save records.
export interface OnboardingSetupStore {
  create(
    input: OnboardingMutationContext & {
      choices: OnboardingInitialChoices;
      requestHash: string;
    },
  ): Promise<OnboardingOperationResult>;
}

export class OnboardingSetupService {
  constructor(private readonly store: OnboardingSetupStore) {}

  async create(
    context: OnboardingMutationContext,
    input: OnboardingInitialChoices,
  ): Promise<OnboardingOperationResult> {
    if (
      !context.appId?.trim() ||
      !context.actorId?.trim() ||
      !context.idempotencyKey?.trim() ||
      context.idempotencyKey.length > 200 ||
      !isAgentHarness(input.agentHarness) ||
      (input.providerId !== undefined &&
        (typeof input.providerId !== 'string' || !input.providerId.trim())) ||
      (input.authMode !== undefined &&
        (typeof input.authMode !== 'string' || !input.authMode.trim())) ||
      ![input.name, input.jobTitle, input.rolePrompt, input.modelAlias].every(
        (value) => typeof value === 'string' && value.trim().length > 0,
      )
    ) {
      throw new ApplicationError(
        'INVALID_REQUEST',
        'Provide the employee, role, model and a request key.',
      );
    }
    // Reconstruct the payload so extra runtime fields cannot become durable request data.
    const choices: OnboardingInitialChoices = {
      name: input.name,
      jobTitle: input.jobTitle,
      rolePrompt: input.rolePrompt,
      modelAlias: input.modelAlias,
      agentHarness: input.agentHarness,
      ...(input.providerId !== undefined
        ? { providerId: input.providerId }
        : {}),
      ...(input.authMode !== undefined ? { authMode: input.authMode } : {}),
    };
    return this.store.create({
      ...context,
      choices,
      requestHash: onboardingRequestHash('setup.create', choices),
    });
  }
}
