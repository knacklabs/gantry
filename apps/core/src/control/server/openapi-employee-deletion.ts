import { DeleteEmployeeRequestSchema } from '@gantry/contracts';
import { ids, errors, type JsonSchema } from './openapi-route-helpers.js';
const response = (description: string, schema: JsonSchema) => ({
  description,
  content: { 'application/json': { schema } },
});
export const employeeDeletionOpenApiPaths = {
  '/ui/api/agents/{agentId}': {
    delete: {
      operationId: 'deleteBrowserEmployee',
      summary:
        'Permanently delete an AI employee and choose which data to keep.',
      description:
        'Requires an administrator browser session, canonical Origin, CSRF token and recent sign-in in hosted mode. Kept data moves to Archives. Cleanup failures are returned after the deletion is saved.',
      security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
      'x-gantry-required-scopes': ['agents:admin'],
      parameters: [
        ids.agent,
        {
          in: 'header',
          name: 'X-CSRF-Token',
          required: true,
          schema: { type: 'string' },
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: DeleteEmployeeRequestSchema.toJSONSchema(),
          },
        },
      },
      responses: {
        '200': response('Employee deleted. Any leftover files are named.', {
          type: 'object',
          required: ['deleted', 'cleanupFailed'],
          properties: {
            deleted: {
              type: 'object',
              required: ['id', 'name', 'counts', 'archiveId'],
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                counts: {
                  type: 'object',
                  additionalProperties: { type: 'integer' },
                },
                archiveId: { type: ['string', 'null'] },
              },
            },
            cleanupFailed: { type: 'array', items: { type: 'string' } },
          },
        }),
        '400': errors['400'],
        '401': response('Sign in again to continue.', { type: 'object' }),
        '403': response(
          'Administrator, same-origin and CSRF access are required.',
          { type: 'object' },
        ),
        '404': response('Employee not found in this app.', {
          type: 'object',
        }),
        '409': response('Deletion refused. Nothing changed.', {
          type: 'object',
        }),
      },
    },
  },
};
