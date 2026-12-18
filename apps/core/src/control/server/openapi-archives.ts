import { errors, type JsonSchema } from './openapi-route-helpers.js';
function response(description: string, schema: JsonSchema) {
  return { description, content: { 'application/json': { schema } } };
}
function archiveOperation(
  operationId: string,
  summary: string,
  schema: JsonSchema,
  parameters: JsonSchema[] = [],
  mutation = false,
) {
  return {
    operationId,
    summary,
    description: mutation
      ? 'Permanently erase kept data. Requires canonical Origin, CSRF token and recent sign-in in hosted mode. Attachment cleanup follows the database commit; leftover refs appear in cleanupFailed. There is no restore.'
      : 'Read kept data in the signed-in app. Requires an administrator browser session and same-origin access.',
    security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
    'x-gantry-required-scopes': ['agents:admin'],
    parameters: [
      ...parameters,
      ...(mutation
        ? [
            {
              in: 'header',
              name: 'X-CSRF-Token',
              required: true,
              schema: { type: 'string' },
            },
          ]
        : []),
    ],
    responses: {
      '200': response('Request succeeded.', schema),
      '400': errors['400'],
      '401': response(
        'Sign in is required. Hosted deletes require recent sign-in.',
        { type: 'object' },
      ),
      '403': response(
        'Administrator and same-origin access are required. Deletes also require CSRF.',
        { type: 'object' },
      ),
      '404': response('Archive or kept conversation not found in this app.', {
        type: 'object',
      }),
    },
  };
}
const archiveIdParameter = {
  in: 'path',
  name: 'archiveId',
  required: true,
  schema: { type: 'string' },
};
const archiveHeaderSchema = {
  type: 'object',
  required: ['id', 'name', 'deletedAt', 'kindsKept'],
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    deletedAt: { type: 'string', format: 'date-time' },
    kindsKept: {
      type: 'array',
      items: { type: 'string', enum: ['conversations', 'memory'] },
    },
  },
};
const archiveDeleteSchema = {
  type: 'object',
  required: ['deleted', 'cleanupFailed'],
  properties: {
    deleted: { const: true },
    cleanupFailed: { type: 'array', items: { type: 'string' } },
  },
};
export const archiveOpenApiPaths = {
  '/ui/api/archives': {
    get: archiveOperation(
      'listBrowserArchives',
      'List kept employee archives, newest first.',
      {
        type: 'object',
        required: ['archives'],
        properties: {
          archives: {
            type: 'array',
            items: {
              ...archiveHeaderSchema,
              required: [...archiveHeaderSchema.required, 'counts'],
              properties: {
                ...archiveHeaderSchema.properties,
                counts: {
                  type: 'object',
                  required: ['conversations', 'messages', 'memory'],
                  properties: {
                    conversations: { type: 'integer' },
                    messages: { type: 'integer' },
                    memory: { type: 'integer' },
                  },
                },
              },
            },
          },
        },
      },
    ),
  },
  '/ui/api/archives/{archiveId}': {
    get: archiveOperation(
      'getBrowserArchive',
      'Show kept conversations and short memory values.',
      {
        type: 'object',
        required: ['archive'],
        properties: {
          archive: {
            ...archiveHeaderSchema,
            required: [
              ...archiveHeaderSchema.required,
              'conversations',
              'memory',
            ],
            properties: {
              ...archiveHeaderSchema.properties,
              conversations: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['conversationId', 'label', 'messageCount'],
                  properties: {
                    conversationId: { type: 'string' },
                    label: { type: ['string', 'null'] },
                    messageCount: { type: 'integer' },
                  },
                },
              },
              memory: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['id', 'kind', 'key', 'value'],
                  properties: {
                    id: { type: 'string' },
                    kind: { type: 'string' },
                    key: { type: 'string' },
                    value: { type: 'string', maxLength: 200 },
                  },
                },
              },
            },
          },
        },
      },
      [archiveIdParameter],
    ),
    delete: archiveOperation(
      'deleteBrowserArchive',
      'Permanently delete everything kept in this archive.',
      archiveDeleteSchema,
      [archiveIdParameter],
      true,
    ),
  },
  '/ui/api/archives/{archiveId}/conversations/{conversationId}': {
    get: archiveOperation(
      'getBrowserArchiveConversation',
      'Read kept messages with sender, time, text and attachment names.',
      {
        type: 'object',
        required: ['messages'],
        properties: {
          messages: {
            type: 'array',
            items: {
              type: 'object',
              required: [
                'id',
                'senderDisplayName',
                'direction',
                'sentAt',
                'text',
                'attachments',
              ],
              properties: {
                id: { type: 'string' },
                senderDisplayName: { type: ['string', 'null'] },
                direction: { type: 'string' },
                sentAt: { type: 'string', format: 'date-time' },
                text: { type: 'string' },
                attachments: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['name', 'type'],
                    properties: {
                      name: { type: ['string', 'null'] },
                      type: { type: ['string', 'null'] },
                    },
                  },
                },
              },
            },
          },
        },
      },
      [
        archiveIdParameter,
        {
          in: 'path',
          name: 'conversationId',
          required: true,
          schema: { type: 'string' },
        },
      ],
    ),
  },
  '/ui/api/archives/{archiveId}/kinds/{kind}': {
    delete: archiveOperation(
      'deleteBrowserArchiveKind',
      'Permanently delete one kept kind; remove the archive after its last kind.',
      archiveDeleteSchema,
      [
        archiveIdParameter,
        {
          in: 'path',
          name: 'kind',
          required: true,
          schema: { type: 'string', enum: ['conversations', 'memory'] },
        },
      ],
      true,
    ),
  },
};
