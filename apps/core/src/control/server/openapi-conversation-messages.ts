import { errors, type JsonSchema } from './openapi-route-helpers.js';

function response(description: string, schema: JsonSchema) {
  return { description, content: { 'application/json': { schema } } };
}

/** OpenAPI entry for the messages the conversation page reads. */
export const conversationMessagesOpenApiPaths = {
  '/ui/api/conversations/{conversationId}/messages': {
    get: {
      operationId: 'listBrowserConversationMessages',
      summary:
        'Read the latest 50 messages in the selected conversation, optionally within a date range, oldest first.',
      description:
        'Each message says whether the AI employee or a person sent it, and whether that person can approve in this conversation. An AI employee reply also returns its working notes (null when none) and the steps it took (empty when none). Chat-app user ids are never returned. hasMore is true when the range holds more than the 50 messages returned.',
      security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
      'x-gantry-required-scopes': ['messages:read'],
      parameters: [
        {
          name: 'conversationId',
          in: 'path',
          required: true,
          schema: { type: 'string' },
        },
        ...(['from', 'to'] as const).map((name) => ({
          name,
          in: 'query',
          required: false,
          description:
            name === 'from'
              ? 'Only messages created at or after this ISO date-time.'
              : 'Only messages created before this ISO date-time. Must be after from.',
          schema: { type: 'string', format: 'date-time' },
        })),
      ],
      responses: {
        '200': response('Recent messages for display.', {
          type: 'object',
          required: ['messages', 'hasMore'],
          properties: {
            messages: {
              type: 'array',
              maxItems: 50,
              items: {
                type: 'object',
                required: [
                  'id',
                  'sender',
                  'senderKind',
                  'isApprover',
                  'agentName',
                  'createdAt',
                  'workingNotes',
                  'workingSteps',
                  'text',
                ],
                properties: {
                  id: { type: 'string' },
                  sender: { type: 'string' },
                  senderKind: { type: 'string', enum: ['agent', 'person'] },
                  isApprover: { type: 'boolean' },
                  agentName: { type: ['string', 'null'] },
                  createdAt: { type: 'string', format: 'date-time' },
                  workingNotes: { type: ['string', 'null'] },
                  workingSteps: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['label', 'status'],
                      properties: {
                        label: { type: 'string' },
                        status: {
                          type: 'string',
                          enum: [
                            'done',
                            'failed',
                            'refused',
                            'waiting',
                            'unfinished',
                          ],
                        },
                      },
                    },
                  },
                  text: { type: 'string' },
                },
              },
            },
            hasMore: { type: 'boolean' },
          },
        }),
        '400': errors['400'],
        '401': response('Sign in is required.', { type: 'object' }),
        '403': response('Access to this conversation is required.', {
          type: 'object',
        }),
        '404': response('Conversation not found.', { type: 'object' }),
      },
    },
  },
};
