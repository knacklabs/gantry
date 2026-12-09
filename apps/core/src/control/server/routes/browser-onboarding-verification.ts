import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { PostgresOnboardingSetupRepository } from '../../../adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { ApplicationError } from '../../../application/common/application-error.js';
import { sendError, sendJson } from '../http.js';
import { ONBOARDING_ROUTES } from './browser-onboarding-contract.js';
import {
  onboardingRequestKey,
  readOnboardingBody,
} from './browser-onboarding-model.js';
import type { OnboardingRouteInput } from './browser-onboarding.js';

export async function handleOnboardingVerificationRoute(
  input: OnboardingRouteInput,
): Promise<void> {
  const storage = getRuntimeStorage();
  const setup = await new PostgresOnboardingSetupRepository(
    storage.service.db,
  ).getByAppId(input.session.appId);
  if (!setup) throw new ApplicationError('NOT_FOUND', 'Resume employee setup.');
  if (!input.ctx.createOnboardingVerificationService)
    throw new ApplicationError('UNAVAILABLE', 'Verification is unavailable.');
  const service = input.ctx.createOnboardingVerificationService();
  if (input.pathname === ONBOARDING_ROUTES.verificationGet.path) {
    const url = new URL(input.req.url ?? input.pathname, 'http://localhost');
    const verificationId = url.searchParams.get('verificationId') ?? undefined;
    if (
      (verificationId !== undefined &&
        (!verificationId.trim() || verificationId.length > 200)) ||
      [...url.searchParams.keys()].some((key) => key !== 'verificationId')
    )
      throw new ApplicationError('INVALID_REQUEST', 'Choose a verification.');
    const verification = await service.get({
      appId: setup.appId,
      setupId: setup.id,
      verificationId,
    });
    if (!verification)
      throw new ApplicationError(
        'NOT_FOUND',
        'Request an onboarding challenge first.',
      );
    sendJson(input.res, 200, {
      id: verification.id,
      status: verification.status,
      projectionStatus: verification.projectionStatus,
      expiresAt: verification.expiresAt,
    });
    return;
  }
  const context = {
    appId: setup.appId,
    actorId: input.session.userId,
    idempotencyKey: onboardingRequestKey(input),
  };
  const creating = input.pathname === ONBOARDING_ROUTES.verificationCreate.path;
  const body = await readOnboardingBody(
    input,
    creating
      ? ['expectedVersion', 'reissue']
      : ['expectedVersion', 'verificationId'],
  );
  if (
    !Number.isInteger(body.expectedVersion) ||
    (body.expectedVersion as number) < 1 ||
    (creating
      ? typeof body.reissue !== 'boolean'
      : typeof body.verificationId !== 'string')
  )
    throw new ApplicationError('INVALID_REQUEST', 'Check verification fields.');
  const fence = {
    setupId: setup.id,
    expectedVersion: body.expectedVersion as number,
  };
  if (creating) {
    const result = await service.create(context, {
      ...fence,
      reissue: body.reissue as boolean,
    });
    if (result.code) {
      const { code, ...receipt } = result;
      sendError(
        input.res,
        409,
        code,
        'The code was already issued. Resume verification or explicitly request a new code.',
        receipt,
      );
    } else sendJson(input.res, 200, result);
  } else {
    sendJson(
      input.res,
      200,
      await service.project(context, {
        ...fence,
        verificationId: body.verificationId as string,
      }),
    );
  }
}
