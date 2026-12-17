import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DiscoverProviderAccountRequestSchema } from '@gantry/contracts';
import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { createRepositoryRuntimeSecretProvider } from '../../../adapters/credentials/repository-runtime-secret-provider.js';
import { DiscoverProviderConversationsService } from '../../../application/provider-conversations/provider-conversation-control-use-cases.js';
import { RuntimeSecretConversationDiscovery } from '../../../channels/control-provider-catalog.js';
import { providerJidPrefix } from '../../../channels/provider-registry.js';
import type { AppId } from '../../../domain/app/app.js';
import type { ProviderAccountId } from '../../../domain/provider/provider.js';
import type { ConversationId } from '../../../domain/conversation/conversation.js';
import { nowIso } from '../app-identity.js';
import {
  readJson,
  sendApplicationError,
  sendError,
  sendJson,
} from '../http.js';
import { browserConversationToResponse } from './provider-conversation-mappers.js';

function discoveryService(appId: AppId) {
  const { repositories } = getRuntimeStorage();
  return new DiscoverProviderConversationsService({
    providerAccounts: repositories.providerAccounts,
    conversations: repositories.conversations,
    discovery: new RuntimeSecretConversationDiscovery(
      createRepositoryRuntimeSecretProvider({
        appId,
        repository: repositories.capabilitySecrets,
      }),
    ),
    ids: { generate: randomUUID },
    clock: { now: nowIso },
    providerJidPrefix,
  });
}

export async function discoverBrowserConversations(
  req: IncomingMessage,
  res: ServerResponse,
  appId: AppId,
  providerAccountId: ProviderAccountId,
): Promise<void> {
  try {
    const parsed = DiscoverProviderAccountRequestSchema.safeParse(
      await readJson(req),
    );
    if (!parsed.success) {
      sendError(res, 400, 'INVALID_REQUEST', 'Invalid discovery request');
      return;
    }
    const page = await discoveryService(appId).execute({
      appId,
      providerAccountId,
      ...parsed.data,
    });
    sendJson(res, 200, {
      nextCursor: page.nextCursor,
      conversations: page.items.map((item) => ({
        ...browserConversationToResponse(item),
        joined: item.joined,
      })),
    });
  } catch (error) {
    if (!sendApplicationError(res, error)) throw error;
  }
}

export async function joinBrowserConversation(
  res: ServerResponse,
  appId: AppId,
  providerAccountId: ProviderAccountId,
  conversationId: ConversationId,
): Promise<void> {
  try {
    const conversation = await discoveryService(appId).join({
      appId,
      providerAccountId,
      conversationId,
    });
    sendJson(res, 200, {
      conversation: {
        ...browserConversationToResponse(conversation),
        joined: true,
      },
    });
  } catch (error) {
    if (!sendApplicationError(res, error)) throw error;
  }
}
