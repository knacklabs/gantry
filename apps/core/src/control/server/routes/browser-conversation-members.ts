import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  getRuntimeStorage,
  resolveRuntimePersonIdentity,
} from '../../../adapters/storage/postgres/runtime-store.js';
import { createRepositoryRuntimeSecretProvider } from '../../../adapters/credentials/repository-runtime-secret-provider.js';
import { ConversationAdministrationService } from '../../../application/provider-conversations/conversation-administration-service.js';
import {
  RuntimeSecretConversationMembershipValidator,
  createMemberDirectoryCache,
} from '../../../channels/conversation-membership-validation.js';
import { ApplicationError } from '../../../application/common/application-error.js';
import type { AppId } from '../../../domain/app/app.js';
import type { ConversationId } from '../../../domain/conversation/conversation.js';
import { sendApplicationError, sendJson } from '../http.js';

function readPageFields(req: IncomingMessage, allowed: string[]) {
  const params = new URL(req.url || '/', 'http://localhost').searchParams;
  if (
    [...params.keys()].some((key) => !allowed.includes(key)) ||
    params.size !== new Set(params.keys()).size ||
    (params.has('refresh') && params.get('refresh') !== '1')
  )
    throw new ApplicationError('INVALID_REQUEST', 'Check the request fields.');
  return params;
}

export function readMemberPageLimit(params: URLSearchParams): number {
  const limit = Number(params.get('limit') ?? 100);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new ApplicationError(
      'INVALID_REQUEST',
      'Choose a member page size between 1 and 100.',
    );
  return limit;
}

export async function sendBrowserConversationMembers(
  req: IncomingMessage,
  res: ServerResponse,
  appId: AppId,
  conversationId: ConversationId,
): Promise<void> {
  try {
    const params = readPageFields(req, ['cursor', 'limit', 'refresh']);
    const limit = readMemberPageLimit(params);
    const page = await createBrowserConversationAdministrationService(
      appId,
    ).listConversationMembers({
      appId,
      conversationId,
      cursor: params.get('cursor') || undefined,
      limit,
      refresh: params.get('refresh') === '1',
    });
    sendJson(res, 200, page);
  } catch (error) {
    if (!sendApplicationError(res, error)) throw error;
  }
}

export async function sendBrowserConversationApprovers(
  req: IncomingMessage,
  res: ServerResponse,
  appId: AppId,
  conversationId: ConversationId,
): Promise<void> {
  try {
    const params = readPageFields(req, ['refresh']);
    sendJson(
      res,
      200,
      await createBrowserConversationAdministrationService(
        appId,
      ).describeApprovers({
        appId,
        conversationId,
        refresh: params.get('refresh') === '1',
      }),
    );
  } catch (error) {
    if (!sendApplicationError(res, error)) throw error;
  }
}

const peopleCaches = new WeakMap<
  ReturnType<typeof getRuntimeStorage>,
  ReturnType<typeof createMemberDirectoryCache>
>();

export function createBrowserConversationAdministrationService(appId: AppId) {
  const storage = getRuntimeStorage();
  const { repositories } = storage;
  let cache = peopleCaches.get(storage);
  if (!cache) {
    cache = createMemberDirectoryCache();
    peopleCaches.set(storage, cache);
  }
  return new ConversationAdministrationService(
    {
      providerAccounts: repositories.providerAccounts,
      conversations: repositories.conversations,
    },
    new RuntimeSecretConversationMembershipValidator(
      createRepositoryRuntimeSecretProvider({
        appId,
        repository: repositories.capabilitySecrets,
      }),
      cache,
    ),
    resolveRuntimePersonIdentity,
  );
}
