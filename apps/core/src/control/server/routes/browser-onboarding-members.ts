import { ApplicationError } from '../../../application/common/application-error.js';
import type { AppId } from '../../../domain/app/app.js';
import { sendJson } from '../http.js';
import { createBrowserConversationAdministrationService } from './browser-conversation-members.js';
import { resolveOnboardingAssignmentConversation } from './browser-onboarding-assignment.js';
import type { OnboardingMembersResponse } from './browser-onboarding-contract.js';
import type { OnboardingRouteInput } from './browser-onboarding.js';

export async function handleOnboardingMembersRoute(
  input: OnboardingRouteInput,
): Promise<void> {
  const params = new URL(input.req.url || '/', 'http://localhost').searchParams;
  const fields = [
    'providerAccountId',
    'externalConversationId',
    'cursor',
    'limit',
  ];
  if (
    [...params.keys()].some(
      (key) => !fields.includes(key) || params.getAll(key).length !== 1,
    )
  )
    throw new ApplicationError('INVALID_REQUEST', 'Check member page fields.');
  const limit = Number(params.get('limit') ?? 100);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Choose a member page size between 1 and 100.',
    );
  const { conversation } = await resolveOnboardingAssignmentConversation(
    input,
    params.get('providerAccountId'),
    params.get('externalConversationId'),
  );
  const appId = input.session.appId as AppId;
  const page = await createBrowserConversationAdministrationService(
    appId,
  ).listConversationMemberIds({
    appId,
    conversationId: conversation.id,
    cursor: params.get('cursor') || undefined,
    limit,
  });
  const response: OnboardingMembersResponse = {
    members: page.members.map((externalUserId) => ({
      externalUserId,
      displayName: externalUserId,
    })),
    nextCursor: page.nextCursor,
  };
  sendJson(input.res, 200, response);
}
