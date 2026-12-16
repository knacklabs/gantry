import {
  RuntimeSecretConversationDiscovery,
  SlackSetupDiscoveryClient,
} from '../../../channels/control-provider-catalog.js';
import { createRepositoryRuntimeSecretProvider } from '../../../adapters/credentials/repository-runtime-secret-provider.js';
import { PostgresOnboardingWorkspaceStore } from '../../../adapters/storage/postgres/repositories/onboarding/workspace-store.postgres.js';
import { OnboardingWorkspaceService } from '../../../application/onboarding/workspace-service.js';
import type { OnboardingWorkspaceSettingsEditor } from '../../../domain/onboarding/ports.js';
import type { ProviderId } from '../../../domain/provider/provider.js';
import { ONBOARDING_CHANNEL_PROVIDER } from './browser-onboarding-contract.js';
import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { PostgresOnboardingSetupRepository } from '../../../adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { ApplicationError } from '../../../application/common/application-error.js';
import { sendJson } from '../http.js';
import type { OnboardingRouteInput } from './browser-onboarding.js';
import {
  ONBOARDING_ROUTES,
  type OnboardingWorkspaceDiscoverResponse,
} from './browser-onboarding-contract.js';
import {
  onboardingRequestKey,
  readOnboardingBody,
} from './browser-onboarding-model.js';

export function createOnboardingWorkspaceService(
  editSettings: OnboardingWorkspaceSettingsEditor,
): OnboardingWorkspaceService {
  return new OnboardingWorkspaceService(
    new PostgresOnboardingWorkspaceStore(
      getRuntimeStorage().service.db,
      (appId, repository) =>
        new RuntimeSecretConversationDiscovery(
          createRepositoryRuntimeSecretProvider({ appId, repository }),
        ),
      (credentials) => new SlackSetupDiscoveryClient().identify(credentials),
      editSettings,
      ONBOARDING_CHANNEL_PROVIDER as ProviderId,
    ),
  );
}

export async function handleOnboardingWorkspaceRoute(
  input: OnboardingRouteInput,
): Promise<void> {
  const service = input.ctx.createOnboardingWorkspaceService?.();
  if (!service)
    throw new ApplicationError(
      'UNAVAILABLE',
      'Workspace setup is unavailable.',
    );
  const appId = input.session.appId;
  if (input.pathname === ONBOARDING_ROUTES.workspaceDiscover.path) {
    const params = new URL(input.req.url || '/', 'http://localhost')
      .searchParams;
    if (
      [...params.keys()].some(
        (key) =>
          !['providerAccountId', 'cursor', 'limit', 'query'].includes(key) ||
          params.getAll(key).length !== 1,
      )
    )
      throw new ApplicationError(
        'INVALID_REQUEST',
        'Check channel page fields.',
      );
    const page = await service.discover({
      appId,
      providerAccountId: params.get('providerAccountId') ?? '',
      query: params.get('query') ?? undefined,
      cursor: params.get('cursor') ?? undefined,
      limit: Number(params.get('limit') ?? 100),
    });
    const response: OnboardingWorkspaceDiscoverResponse = {
      items: page.items.map((item) => ({
        id: item.externalId,
        name: item.title ?? item.externalId,
        joined: item.joined,
        kind:
          item.kind === 'direct' || item.kind === 'group'
            ? item.kind
            : 'channel',
        isPrivate: item.isPrivate === true,
      })),
      nextCursor: page.nextCursor,
    };
    sendJson(input.res, 200, response);
    return;
  }
  const idempotencyKey = onboardingRequestKey(input);
  const connect = input.pathname === ONBOARDING_ROUTES.workspaceConnect.path;
  const body = await readOnboardingBody(
    input,
    connect
      ? ['expectedVersion', 'appToken', 'botToken']
      : [
          'expectedVersion',
          'providerAccountId',
          'externalConversationId',
          'confirmOnly',
        ],
  );
  if (
    !Number.isInteger(body.expectedVersion) ||
    (body.expectedVersion as number) < 1
  )
    throw new ApplicationError('INVALID_REQUEST', 'Resume setup and retry.');
  if (
    !connect &&
    body.confirmOnly !== undefined &&
    typeof body.confirmOnly !== 'boolean'
  )
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Check the channel confirmation.',
    );
  const fields = connect
    ? ['appToken', 'botToken']
    : ['providerAccountId', 'externalConversationId'];
  if (
    fields.some(
      (key) => typeof body[key] !== 'string' || !(body[key] as string).trim(),
    )
  )
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Complete the workspace fields.',
    );
  const setup = await new PostgresOnboardingSetupRepository(
    getRuntimeStorage().service.db,
  ).getByAppId(appId);
  if (!setup || setup.appId !== appId)
    throw new ApplicationError('NOT_FOUND', 'Resume employee setup.');
  const context = { appId, actorId: input.session.userId, idempotencyKey };
  const fence = {
    setupId: setup.id,
    expectedVersion: body.expectedVersion as number,
  };
  const result = connect
    ? await service.connect(context, {
        ...fence,
        appToken: body.appToken as string,
        botToken: body.botToken as string,
      })
    : await service.join(context, {
        ...fence,
        providerAccountId: body.providerAccountId as string,
        externalConversationId: body.externalConversationId as string,
        ...(body.confirmOnly !== undefined
          ? { confirmOnly: body.confirmOnly as boolean }
          : {}),
      });
  sendJson(input.res, 200, result);
}
