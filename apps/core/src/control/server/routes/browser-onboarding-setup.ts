import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { PostgresOnboardingSetupStore } from '../../../adapters/storage/postgres/repositories/onboarding/setup-store.postgres.js';
import { PostgresOnboardingSetupRepository } from '../../../adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { PostgresOnboardingOperationRepository } from '../../../adapters/storage/postgres/repositories/onboarding/operation-repository.postgres.js';
import { ApplicationError } from '../../../application/common/application-error.js';
import {
  onboardingRequestHash,
  replayOnboardingOperation,
} from '../../../application/onboarding/operations.js';
import { OnboardingSetupService } from '../../../application/onboarding/setup-service.js';
import { getRuntimeSettingsForConfig } from '../../../config/index.js';
import { settingsToRevisionDocument } from '../../../config/settings/settings-revision-document.js';
import { CURRENT_SETTINGS_READER_VERSION } from '../../../config/settings/settings-fleet-import.js';
import type { AppId } from '../../../domain/app/app.js';
import { sendError, sendJson } from '../http.js';
import type { OnboardingRouteInput } from './browser-onboarding.js';
import type { OnboardingSetupRequest } from './browser-onboarding-contract.js';
import {
  onboardingModelChoice,
  onboardingModelService,
  onboardingRequestKey,
  readOnboardingBody,
} from './browser-onboarding-model.js';

export async function handleOnboardingSetupRoute(
  input: OnboardingRouteInput,
): Promise<void> {
  const idempotencyKey = onboardingRequestKey(input);
  const body = await readOnboardingBody(input, [
    'name',
    'jobTitle',
    'rolePrompt',
    'providerId',
    'authMode',
    'modelAlias',
    'agentHarness',
  ]);
  const choice = onboardingModelChoice(body);
  for (const [key, max] of [
    ['name', 100],
    ['jobTitle', 100],
    ['rolePrompt', 20000],
  ] as const) {
    if (
      typeof body[key] !== 'string' ||
      !body[key].trim() ||
      body[key].length > max
    )
      throw new ApplicationError(
        'INVALID_REQUEST',
        'Provide the employee and role.',
      );
  }
  const choices: OnboardingSetupRequest = {
    name: body.name as string,
    jobTitle: body.jobTitle as string,
    rolePrompt: body.rolePrompt as string,
    ...choice,
  };
  const storage = getRuntimeStorage();
  const existing = await new PostgresOnboardingSetupRepository(
    storage.service.db,
  ).getByAppId(input.session.appId);
  if (existing) {
    const operation = await new PostgresOnboardingOperationRepository(
      storage.service.db,
    ).get({ appId: input.session.appId, setupId: existing.id, idempotencyKey });
    if (!operation)
      throw new ApplicationError(
        'ONBOARDING_SETUP_EXISTS',
        'Resume the saved setup.',
      );
    sendJson(
      input.res,
      200,
      replayOnboardingOperation(
        operation,
        onboardingRequestHash('setup.create', choices),
      ),
    );
    return;
  }
  const checked = await onboardingModelService(input).check({
    appId: input.session.appId as AppId,
    choice,
    credentialWritesAllowed: true,
    actor: `browser:${input.session.userId}`,
  });
  if (checked.status !== 'pass') {
    // No setup records are created until main's credential/configuration check passes.
    sendError(
      input.res,
      409,
      'MODEL_CHECK_FAILED',
      'Check Model Access before saving the employee.',
    );
    return;
  }
  const result = await new OnboardingSetupService(
    new PostgresOnboardingSetupStore(
      storage.service.db,
      settingsToRevisionDocument(getRuntimeSettingsForConfig()),
      CURRENT_SETTINGS_READER_VERSION,
    ),
  ).create(
    {
      appId: input.session.appId,
      actorId: input.session.userId,
      idempotencyKey,
      validatedModel: {
        modelChoiceFingerprint: checked.modelChoiceFingerprint,
        modelValidationFingerprint: checked.modelValidationFingerprint,
      },
    },
    choices,
  );
  sendJson(input.res, 200, result);
}
