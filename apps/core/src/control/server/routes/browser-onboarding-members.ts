import { z } from 'zod';
import { createRepositoryRuntimeSecretProvider } from '../../../adapters/credentials/repository-runtime-secret-provider.js';
import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { RuntimeSecretConversationDiscovery } from '../../../channels/control-provider-catalog.js';
import type {
  Conversation,
  ConversationId,
} from '../../../domain/conversation/conversation.js';
import { nowIso } from '../../../shared/time/datetime.js';
import { ApplicationError } from '../../../application/common/application-error.js';
import type { AppId } from '../../../domain/app/app.js';
import { sendJson } from '../http.js';
import { createBrowserConversationAdministrationService } from './browser-conversation-members.js';
import {
  resolveOnboardingAssignmentConversation,
  resolveWorkspace,
} from './browser-onboarding-assignment.js';
import type {
  OnboardingMembersResponse,
  OnboardingPeopleResponse,
} from './browser-onboarding-contract.js';
import type { OnboardingRouteInput } from './browser-onboarding.js';

const peopleQuery = z.strictObject({
  providerAccountId: z.string().min(1),
  externalUserIds: z
    .string()
    .transform((value) => value.split(','))
    .pipe(
      z
        .array(z.string().regex(/^[UW][A-Z0-9]{2,20}$/))
        .min(1)
        .max(100),
    ),
  refresh: z.literal('1').optional(),
});

function query(input: OnboardingRouteInput) {
  const params = new URL(input.req.url || '/', 'http://localhost').searchParams;
  if (
    params.size !== new Set(params.keys()).size ||
    (params.has('refresh') && params.get('refresh') !== '1')
  )
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Check the people request fields.',
    );
  return params;
}

export async function handleOnboardingPeopleRoute(input: OnboardingRouteInput) {
  const parsed = peopleQuery.safeParse(Object.fromEntries(query(input)));
  if (!parsed.success)
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Choose between 1 and 100 workspace members.',
    );
  const { providerAccountId, externalUserIds, refresh } = parsed.data;
  const { account } = await resolveWorkspace(input, providerAccountId);
  const result: OnboardingPeopleResponse =
    await createBrowserConversationAdministrationService(
      account.appId,
    ).describeMembers({
      providerAccount: account,
      externalUserIds,
      refresh: refresh === '1',
    });
  sendJson(input.res, 200, result);
}

export async function handleOnboardingMembersRoute(
  input: OnboardingRouteInput,
): Promise<void> {
  const params = query(input);
  const fields = [
    'providerAccountId',
    'externalConversationId',
    'cursor',
    'limit',
    'refresh',
  ];
  if ([...params.keys()].some((key) => !fields.includes(key)))
    throw new ApplicationError('INVALID_REQUEST', 'Check member page fields.');
  const limit = Number(params.get('limit') ?? 100);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Choose a member page size between 1 and 100.',
    );
  const { account, conversation: existing } =
    await resolveOnboardingAssignmentConversation(
      input,
      params.get('providerAccountId'),
      params.get('externalConversationId'),
    );
  const appId = input.session.appId as AppId;
  const selected = await new RuntimeSecretConversationDiscovery(
    createRepositoryRuntimeSecretProvider({
      appId,
      repository: getRuntimeStorage().repositories.capabilitySecrets,
    }),
  ).checkMembership({
    providerAccount: account,
    conversationId: params.get('externalConversationId')!,
  });
  if (!selected.joined || (selected.status && selected.status !== 'active'))
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Join this public channel, or invite the bot to a private channel, then retry.',
    );
  const now = nowIso();
  const conversation: Conversation = {
    id:
      existing?.id ??
      (`conversation:${account.id}:${selected.externalId}` as ConversationId),
    appId,
    providerAccountId: account.id,
    externalRef: selected.externalRef ?? {
      kind: 'conversation',
      value: selected.externalId,
    },
    kind: selected.kind,
    title: selected.title,
    status: 'active',
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  const page = await createBrowserConversationAdministrationService(
    appId,
  ).listConversationMembers(
    {
      appId,
      conversationId: conversation.id,
      cursor: params.get('cursor') || undefined,
      limit,
      refresh: params.get('refresh') === '1',
    },
    { conversation, providerAccount: account },
  );
  const response: OnboardingMembersResponse = {
    members: page.members,
    namesStatus: page.namesStatus,
    nextCursor: page.nextCursor,
  };
  sendJson(input.res, 200, response);
}
