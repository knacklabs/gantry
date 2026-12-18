import { z } from 'zod';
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

export async function resolveWorkspace(
  input: OnboardingRouteInput,
  providerAccountId: unknown,
) {
  if (typeof providerAccountId !== 'string' || !providerAccountId.trim())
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
  return { setup, account };
}

async function resolveConversation(
  { setup, account }: Awaited<ReturnType<typeof resolveWorkspace>>,
  externalConversationId: unknown,
) {
  if (
    typeof externalConversationId !== 'string' ||
    !externalConversationId.trim()
  )
    throw new ApplicationError('INVALID_REQUEST', 'Choose a conversation.');
  const storage = getRuntimeStorage();
  const appId = account.appId;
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

export async function resolveOnboardingAssignmentConversation(
  input: OnboardingRouteInput,
  providerAccountId: unknown,
  externalConversationId: unknown,
) {
  return resolveConversation(
    await resolveWorkspace(input, providerAccountId),
    externalConversationId,
  );
}

const assignmentChannels = z
  .array(
    z.strictObject({
      externalConversationId: z.string().trim().min(1),
      approverExternalUserId: z.string().optional(),
      replyAllowedExternalUserIds: z.array(z.string()),
    }),
  )
  .min(1)
  .max(10);

export async function handleOnboardingAssignmentRoute(
  input: OnboardingRouteInput,
): Promise<void> {
  const idempotencyKey = onboardingRequestKey(input);
  const body = await readOnboardingBody(input, [
    'expectedVersion',
    'providerAccountId',
    'channels',
  ]);
  const parsed = assignmentChannels.safeParse(body.channels);
  if (
    typeof body.expectedVersion !== 'number' ||
    !Number.isInteger(body.expectedVersion) ||
    body.expectedVersion < 1 ||
    !parsed.success
  )
    throw new ApplicationError('INVALID_REQUEST', 'Check assignment fields.');
  const workspace = await resolveWorkspace(input, body.providerAccountId);
  for (const channel of parsed.data)
    await resolveConversation(workspace, channel.externalConversationId);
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
      setupId: workspace.setup.id,
      expectedVersion: body.expectedVersion,
      channels: parsed.data.map((channel) => ({
        externalConversationId: channel.externalConversationId,
        approverUserId: channel.approverExternalUserId,
        replyUserIds: channel.replyAllowedExternalUserIds,
      })),
    },
  );
  sendJson(input.res, 200, result);
}
