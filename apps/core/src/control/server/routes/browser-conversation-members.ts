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
import type { AppId } from '../../../domain/app/app.js';
import type { ConversationId } from '../../../domain/conversation/conversation.js';
import { sendApplicationError, sendJson } from '../http.js';

export async function sendBrowserConversationMembers(
  req: IncomingMessage,
  res: ServerResponse,
  appId: AppId,
  conversationId: ConversationId,
): Promise<void> {
  try {
    const params = new URL(req.url || '/', 'http://localhost').searchParams;
    const page = await createBrowserConversationAdministrationService(
      appId,
    ).listConversationMemberIds({
      appId,
      conversationId,
      cursor: params.get('cursor') || undefined,
      limit: Number(params.get('limit') ?? 100),
    });
    sendJson(res, 200, page);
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
