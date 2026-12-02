import { PostgresOnboardingSetupRepository } from '../../../adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { ApplicationError } from '../../../application/common/application-error.js';
import { OnboardingModelService } from '../../../application/onboarding/model-validation.js';
import { resolveOnboardingModelChoice } from '../../../application/onboarding/model-choice.js';
import type { AppId } from '../../../domain/app/app.js';
import { listModelCatalogEntries } from '../../../shared/model-catalog.js';
import { listModelProviderDefinitions } from '../../../shared/model-provider-registry.js';
import { readJson, sendJson } from '../http.js';
import type { OnboardingRouteInput } from './browser-onboarding.js';
import {
  ONBOARDING_MODEL_PROVIDERS,
  ONBOARDING_ROUTES,
  type OnboardingModelCheckRequest,
  type OnboardingModelsResponse,
  type OnboardingModelRequest,
} from './browser-onboarding-contract.js';

export async function readOnboardingBody(
  input: OnboardingRouteInput,
  fields: string[],
): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await readJson(input.req);
  } catch {
    throw new ApplicationError('INVALID_REQUEST', 'Invalid JSON.');
  }
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !fields.includes(key))
  )
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Unsupported request fields.',
    );
  return body as Record<string, unknown>;
}
export function onboardingModelChoice(
  body: Record<string, unknown>,
): OnboardingModelRequest & { authMode: string } {
  if (!ONBOARDING_MODEL_PROVIDERS.some((id) => id === body.providerId))
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Choose a supported onboarding provider.',
    );
  const choice = resolveOnboardingModelChoice({
    providerId: body.providerId as string,
    authMode: body.authMode as string | undefined,
    modelAlias: body.modelAlias as string,
    agentHarness: body.agentHarness,
  });
  return {
    providerId: choice.providerId as OnboardingModelRequest['providerId'],
    authMode: choice.authMode,
    modelAlias: choice.modelAlias,
    agentHarness: choice.agentHarness,
  };
}
export function onboardingModelService(
  input: OnboardingRouteInput,
): OnboardingModelService {
  const storage = getRuntimeStorage();
  return new OnboardingModelService(
    storage.repositories.modelCredentials,
    ({ providerId, appId, chatAlias, modelCredentials }) =>
      input.ctx.preflightModelProvider(
        providerId,
        appId,
        chatAlias,
        modelCredentials,
      ),
    new PostgresOnboardingSetupRepository(storage.service.db),
    (event) => storage.runtimeEvents.publish(event),
  );
}
export function onboardingRequestKey(input: OnboardingRouteInput): string {
  const key = input.req.headers['idempotency-key'];
  if (typeof key !== 'string' || !key.trim() || key.length > 200)
    throw new ApplicationError('INVALID_REQUEST', 'Provide a request key.');
  return key;
}
export async function handleOnboardingModelRoute(
  input: OnboardingRouteInput,
): Promise<void> {
  if (input.pathname === ONBOARDING_ROUTES.models.path) {
    const result: OnboardingModelsResponse = {
      providers: ONBOARDING_MODEL_PROVIDERS.map((id) => {
        const provider = listModelProviderDefinitions().find(
          (entry) => entry.id === id,
        )!;
        return {
          id,
          label: provider.label,
          authModes: provider.credentialModes.map((mode) => ({
            id: mode.id,
            label: mode.label,
            fields: mode.fields.map((field) => ({
              name: field.name,
              label: field.label,
              secret: field.secret,
              required: field.required,
              ...(field.multiline === undefined
                ? {}
                : { multiline: field.multiline }),
            })),
          })),
        };
      }),
      aliases: [],
    };
    sendJson(input.res, 200, result);
    return;
  }
  onboardingRequestKey(input);
  const body = await readOnboardingBody(input, [
    'providerId',
    'authMode',
    'modelAlias',
    'agentHarness',
    'credentialPayload',
  ]);
  if (body.modelAlias === undefined) {
    // The first check must work before the browser has any unlocked aliases.
    body.modelAlias = listModelCatalogEntries().find((entry) => {
      if (
        entry.modelRoute.id !== body.providerId ||
        !entry.supportedWorkloads.includes('chat')
      )
        return false;
      try {
        onboardingModelChoice({ ...body, modelAlias: entry.recommendedAlias });
        return true;
      } catch {
        return false;
      }
    })?.recommendedAlias;
  }
  const choice = onboardingModelChoice(body);
  if (
    body.credentialPayload !== undefined &&
    (!body.credentialPayload ||
      typeof body.credentialPayload !== 'object' ||
      Array.isArray(body.credentialPayload))
  )
    throw new ApplicationError('INVALID_REQUEST', 'Provide credential fields.');
  const request: OnboardingModelCheckRequest = {
    ...choice,
    ...(body.credentialPayload === undefined
      ? {}
      : {
          credentialPayload: body.credentialPayload as Record<string, unknown>,
        }),
  };
  const result = await onboardingModelService(input).check({
    appId: input.session.appId as AppId,
    choice,
    credentialPayload: request.credentialPayload,
    credentialWritesAllowed: true,
    actor: `browser:${input.session.userId}`,
  });
  sendJson(input.res, 200, result);
}
