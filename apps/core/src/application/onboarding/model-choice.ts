import { isAgentHarness } from '../../shared/agent-engine.js';
import { resolveModelSelectionForWorkload } from '../../shared/model-catalog.js';
import { resolveExecutionRoute } from '../../shared/model-execution-route.js';
import {
  getModelProviderDefinition,
  resolveModelCredentialMode,
} from '../../shared/model-provider-registry.js';
import { stableSha256Json } from '../../shared/stable-hash.js';
import { ApplicationError } from '../common/application-error.js';

export interface OnboardingModelChoiceInput {
  providerId: string;
  authMode?: string;
  modelAlias: string;
  agentHarness: unknown;
}

export function resolveOnboardingModelChoice(
  input: OnboardingModelChoiceInput,
) {
  const invalid = () =>
    new ApplicationError(
      'INVALID_REQUEST',
      'Choose a supported model, authentication method and compatible harness.',
    );
  if (
    !isAgentHarness(input.agentHarness) ||
    typeof input.providerId !== 'string' ||
    (input.authMode !== undefined && typeof input.authMode !== 'string') ||
    typeof input.modelAlias !== 'string'
  ) {
    throw invalid();
  }
  const model = resolveModelSelectionForWorkload(input.modelAlias, 'chat');
  const provider = getModelProviderDefinition(input.providerId);
  if (!provider || !model.ok || model.entry.modelRoute.id !== provider.id)
    throw invalid();
  const route = resolveExecutionRoute({
    entry: model.entry,
    agentHarness: input.agentHarness,
  });
  if (!route.ok) throw invalid();
  let authMode: string;
  try {
    authMode = resolveModelCredentialMode(provider, input.authMode).id;
  } catch {
    throw invalid();
  }
  if (!route.value.supportedCredentialModes.includes(authMode)) throw invalid();
  const choice = {
    providerId: provider.id,
    authMode,
    modelAlias: model.alias,
    agentHarness: input.agentHarness,
  };
  return { ...choice, fingerprint: stableSha256Json(choice) };
}
