import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  listConversationEmployees,
  listConversationIdsWithMessages,
} from '../../../adapters/storage/postgres/repositories/conversation-directory.postgres.js';
import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { ConversationControlService } from '../../../application/conversations/conversation-control-use-cases.js';
import { BuiltInControlChannelProviderCatalog } from '../../../channels/control-provider-catalog.js';
import type { AppId } from '../../../domain/app/app.js';
import { sendError, sendJson } from '../http.js';
import { errors, type JsonSchema } from '../openapi-route-helpers.js';
import {
  browserConversationToResponse,
  includeInactiveSchema,
  parseIncludeInactive,
} from './provider-conversation-mappers.js';

type ConversationDirectoryItem = ReturnType<
  typeof browserConversationToResponse
> & {
  chatApp: { id: string; label: string } | null;
  workspace: string | null;
  employees: { id: string; name: string }[];
};

/**
 * An account label that only repeats the chat app (such as a bot labelled
 * with the app's own name) says nothing about the workspace, so it is left out.
 */
function workspaceName(
  label: string,
  chatApp: { id: string; label: string },
): string | null {
  const name = label.trim();
  const lower = name.toLowerCase();
  return lower &&
    lower !== chatApp.id.toLowerCase() &&
    lower !== chatApp.label.toLowerCase()
    ? name
    : null;
}

/**
 * Lists the app's conversations with the chat app, workspace and AI
 * employees of each. A conversation whose account is gone stays in the list
 * with no chat app, because the account link has no foreign key.
 */
export async function sendBrowserConversationDirectory(
  req: IncomingMessage,
  res: ServerResponse,
  appId: AppId,
): Promise<void> {
  const includeInactive = parseIncludeInactive(req.url);
  if (!includeInactive.success) {
    sendError(res, 400, 'INVALID_REQUEST', 'Use true or false.');
    return;
  }
  const inUseOnly =
    new URL(req.url || '/', 'http://localhost').searchParams.get(
      'inUseOnly',
    ) === 'true';
  const storage = getRuntimeStorage();
  const [listed, accounts, employees, withMessages] = await Promise.all([
    new ConversationControlService(storage.repositories).list({
      appId,
      includeInactive: includeInactive.data === 'true',
    }),
    storage.repositories.providerAccounts.listProviderAccounts(appId),
    listConversationEmployees(storage.service.db, appId),
    inUseOnly
      ? listConversationIdsWithMessages(storage.service.db, appId)
      : Promise.resolve(new Set<string>()),
  ]);
  // Channel discovery saves every channel it finds. Only a conversation with
  // an AI employee or stored messages belongs in the directory.
  const conversations = inUseOnly
    ? listed.filter(
        (conversation) =>
          employees.has(conversation.id) || withMessages.has(conversation.id),
      )
    : listed;
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const chatAppLabels = new Map<string, string>(
    new BuiltInControlChannelProviderCatalog()
      .listProviders()
      .map((provider) => [provider.id, provider.displayName]),
  );
  const items = conversations.map((conversation): ConversationDirectoryItem => {
    const account = accountById.get(conversation.providerAccountId);
    const chatApp = account
      ? {
          id: account.providerId,
          label: chatAppLabels.get(account.providerId) ?? account.providerId,
        }
      : null;
    return {
      ...browserConversationToResponse(conversation),
      chatApp,
      workspace:
        account && chatApp ? workspaceName(account.label, chatApp) : null,
      employees: employees.get(conversation.id) ?? [],
    };
  });
  sendJson(res, 200, { conversations: items });
}

const browserSession = [{ browserSession: [] }, { hostedBrowserSession: [] }];

const conversationItemSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'providerAccountId',
    'kind',
    'title',
    'status',
    'createdAt',
    'updatedAt',
    'chatApp',
    'workspace',
    'employees',
  ],
  properties: {
    id: { type: 'string' },
    providerAccountId: { type: 'string' },
    kind: { type: 'string' },
    title: { type: ['string', 'null'] },
    status: { type: 'string' },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
    chatApp: {
      oneOf: [
        {
          type: 'object',
          required: ['id', 'label'],
          properties: { id: { type: 'string' }, label: { type: 'string' } },
        },
        { type: 'null' },
      ],
    },
    workspace: { type: ['string', 'null'] },
    employees: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'name'],
        properties: { id: { type: 'string' }, name: { type: 'string' } },
      },
    },
  },
};

export const conversationDirectoryOpenApiPaths = {
  '/ui/api/conversations': {
    get: {
      operationId: 'listBrowserConversations',
      summary:
        'List active conversations for the signed-in app. Include archived and disabled conversations on request.',
      description:
        'Each conversation carries its chat app and workspace, when known, and the active AI employees who work in it.',
      security: browserSession,
      'x-gantry-required-scopes': ['conversations:read'],
      parameters: [
        {
          name: 'includeInactive',
          in: 'query',
          schema: includeInactiveSchema.toJSONSchema(),
        },
        {
          name: 'inUseOnly',
          in: 'query',
          description:
            'When true, list only conversations with an active AI employee or stored messages.',
          schema: { type: 'string', enum: ['true', 'false'] },
        },
      ],
      responses: {
        '200': {
          description: 'Conversations in this app.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['conversations'],
                properties: {
                  conversations: {
                    type: 'array',
                    items: conversationItemSchema,
                  },
                },
              },
            },
          },
        },
        '400': errors['400'],
        '401': errors['401'],
        '403': errors['403'],
      },
    },
  },
};
