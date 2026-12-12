import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { PostgresOnboardingSetupRepository } from '../../../adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { ApplicationError } from '../../../application/common/application-error.js';
import type { AppId } from '../../../domain/app/app.js';
import type { ProviderAccountId } from '../../../domain/provider/provider.js';
import { sendJson } from '../http.js';
import { ONBOARDING_CHANNEL_PROVIDER } from './browser-onboarding-contract.js';
import type { OnboardingRouteInput } from './browser-onboarding.js';
import {
  onboardingRequestKey,
  readOnboardingBody,
} from './browser-onboarding-model.js';

export async function resolveOnboardingAssignmentConversation(
  input: OnboardingRouteInput,
  providerAccountId: unknown,
  externalConversationId: unknown,
) {
  if (
    typeof providerAccountId !== 'string' ||
    !providerAccountId.trim() ||
    typeof externalConversationId !== 'string' ||
    !externalConversationId.trim()
  )
    throw new ApplicationError('INVALID_REQUEST', 'Choose a conversation.');
  const storage = getRuntimeStorage();
  const appId = input.session.appId as AppId;
  const setup = await new PostgresOnboardingSetupRepository(
    storage.service.db,
  ).getByAppId(appId);
  if (!setup || setup.appId !== appId)
    throw new ApplicationError('NOT_FOUND', 'Resume employee setup.');
  if (setup.providerAccountId !== providerAccountId)
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Choose the connected workspace.',
    );
  const account =
    await storage.repositories.providerAccounts.getProviderAccount(
      providerAccountId as ProviderAccountId,
    );
  if (
    !account ||
    account.appId !== appId ||
    account.agentId !== setup.agentId ||
    account.providerId !== ONBOARDING_CHANNEL_PROVIDER ||
    account.status !== 'active'
  )
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Choose an active workspace.',
    );
  const conversation =
    await storage.repositories.conversations.getConversationByExternalRef({
      appId,
      providerId: account.providerId,
      providerAccountId: account.id,
      externalConversationId,
      includeInactive: true,
    });
  if (
    conversation &&
    (conversation.appId !== appId ||
      conversation.providerAccountId !== account.id)
  )
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Choose a conversation in the connected workspace.',
    );
  return { setup, account, conversation };
}

export async function handleOnboardingAssignmentRoute(
  input: OnboardingRouteInput,
): Promise<void> {
  const idempotencyKey = onboardingRequestKey(input);
  const body = await readOnboardingBody(input, [
    'expectedVersion',
    'providerAccountId',
    'externalConversationId',
    'approverExternalUserId',
    'replyAllowedExternalUserIds',
  ]);
  if (
    !Number.isInteger(body.expectedVersion) ||
    (body.expectedVersion as number) < 1 ||
    !Array.isArray(body.replyAllowedExternalUserIds) ||
    !body.replyAllowedExternalUserIds.every(
      (value): value is string => typeof value === 'string',
    ) ||
    (body.approverExternalUserId !== undefined &&
      typeof body.approverExternalUserId !== 'string')
  )
    throw new ApplicationError('INVALID_REQUEST', 'Check assignment fields.');
  const { setup } = await resolveOnboardingAssignmentConversation(
    input,
    body.providerAccountId,
    body.externalConversationId,
  );
  if (!input.ctx.saveOnboardingAssignment)
    throw new ApplicationError(
      'UNAVAILABLE',
      'Assignment service is unavailable.',
    );
  const result = await input.ctx.saveOnboardingAssignment(
    {
      appId: input.session.appId,
      actorId: input.session.userId,
      idempotencyKey,
    },
    {
      setupId: setup.id,
      expectedVersion: body.expectedVersion as number,
      externalConversationId: body.externalConversationId as string,
      approverUserId: body.approverExternalUserId as string | undefined,
      replyUserIds: body.replyAllowedExternalUserIds,
    },
  );
  sendJson(input.res, 200, result);
}
