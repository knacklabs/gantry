import { archiveOpenApiPaths } from './openapi-archives.js';
import { employeeDeletionOpenApiPaths } from './openapi-employee-deletion.js';
import {
  errors,
  ids,
  type BodyKind,
  type JsonSchema,
  type RouteDoc,
} from './openapi-route-helpers.js';
import {
  openApiRequestSchemas,
  openApiResponseSchemas,
} from './openapi-operation-schemas.js';
import { coreOpenApiRouteDocs } from './openapi-routes-core.js';
import { extendedOpenApiRouteDocs } from './openapi-routes-extended.js';
import { adminOpenApiSchemas } from './openapi-schemas-admin.js';
import { automationOpenApiSchemas } from './openapi-schemas-automation.js';
import { extensionOpenApiSchemas } from './openapi-schemas-extensions.js';
import { llmOpenApiSchemas } from './openapi-schemas-llm.js';
import { controlOpenApiSchemas } from './openapi-schemas-control.js';
import { openApiSchemas } from './openapi-schemas.js';
import {
  auditPageParameter,
  auditPageResponseSchema,
} from './routes/browser-activity.js';
import {
  memoriesOperation,
  memoriesPath,
  memoryEngineOperation,
  memoryEnginePath,
} from './routes/browser-memory.js';
import { capacityOperation, capacityPath } from './routes/browser-capacity.js';
import { guardrailsSchema } from './routes/browser-guardrails.js';
import { questionAnswerSchema } from './routes/browser-questions.js';
import { attentionOpenApiPaths } from './routes/browser-attention.js';
import { conversationDirectoryOpenApiPaths } from './routes/browser-conversation-directory.js';
import { onboardingOpenApiPaths } from './openapi-onboarding-routes.js';

const routeDocs: RouteDoc[] = [
  ...coreOpenApiRouteDocs,
  ...extendedOpenApiRouteDocs,
];

function response(description: string, schema: JsonSchema) {
  return { description, content: { 'application/json': { schema } } };
}

const auditPageResponses = {
  '200': response('Recorded events, newest first.', auditPageResponseSchema),
  '400': response('Invalid or repeated page number.', { type: 'object' }),
  '401': response('Sign in is required.', { type: 'object' }),
};

function requestBody(kind: BodyKind | undefined): JsonSchema | undefined {
  if (!kind || kind === 'none') return undefined;
  if (kind === 'zip') {
    return {
      required: true,
      description: 'Zip archive containing a skill package.',
      content: {
        'application/zip': { schema: { type: 'string', format: 'binary' } },
      },
    };
  }
  throw new Error('JSON request bodies require an operation schema');
}

function jsonRequestBody(schema: JsonSchema): JsonSchema {
  return {
    required: true,
    description: 'JSON request payload.',
    content: { 'application/json': { schema } },
  };
}

function statusDescription(status: '200' | '201' | '202' | '409'): string {
  if (status === '201') return 'Resource created.';
  if (status === '202') return 'Request accepted for asynchronous processing.';
  if (status === '409') return 'Request conflicts with current API policy.';
  return 'Request succeeded.';
}

function operationFromDoc(doc: RouteDoc) {
  const status = doc.status ?? '200';
  const responseSchema = openApiResponseSchemas[doc.operationId];
  if (!responseSchema) {
    throw new Error(`Missing OpenAPI response schema for ${doc.operationId}`);
  }
  const operation: Record<string, unknown> = {
    operationId: doc.operationId,
    tags: [doc.tag],
    summary: doc.summary,
    description: doc.description,
    parameters: doc.parameters,
    responses: {
      [status]: response(statusDescription(status), responseSchema),
      ...errors,
      ...(doc.conflict
        ? { '409': { $ref: '#/components/responses/Conflict' } }
        : {}),
    },
  };
  const requestSchema = openApiRequestSchemas[doc.operationId];
  if (doc.body === 'json' && !requestSchema) {
    throw new Error(`Missing OpenAPI request schema for ${doc.operationId}`);
  }
  const body = requestSchema
    ? jsonRequestBody(requestSchema)
    : requestBody(doc.body);
  if (body) operation.requestBody = body;
  if (doc.scopes) {
    operation.security = [{ bearerAuth: doc.scopes }];
    operation['x-gantry-required-scopes'] = doc.scopes;
  }
  return operation;
}

function buildPaths(): Record<string, Record<string, Record<string, unknown>>> {
  const paths: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const route of routeDocs) {
    paths[route.path] ??= {};
    paths[route.path][route.method] = operationFromDoc(route);
  }
  paths['/v1/providers/teams/{providerAccountId}/activities'] = {
    post: {
      operationId: 'receiveTeamsActivity',
      tags: ['Providers'],
      summary: 'Receive an authenticated Microsoft Teams activity.',
      description:
        'Available in full and ops profiles only for an account registered by an inbound Teams client. Authentication uses the Bot Framework JWT signature, issuer and bot audience, followed by the configured tenant check. A success response follows durable message saving. Outbound-only processes return 503 without consuming the body.',
      security: [{ botFrameworkAuth: [] }],
      'x-gantry-required-scopes': [],
      parameters: [
        {
          name: 'providerAccountId',
          in: 'path',
          required: true,
          schema: { type: 'string' },
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              description:
                'Microsoft Bot Framework activity. Gantry accepts text messages and Adaptive Card submits; other authenticated activities refresh routing.',
            },
          },
        },
      },
      responses: {
        '200': {
          description:
            'Activity saved or action handled. Adaptive Card invokes return the Microsoft invoke response envelope.',
        },
        '400': { description: 'Invalid activity.' },
        '401': {
          description:
            'Missing or invalid Bot Framework token, signature or audience.',
        },
        '403': {
          description: 'Activity tenant does not match the configured tenant.',
        },
        '500': {
          description:
            'Message could not be saved or action handling failed. Retry the activity.',
        },
        '503': {
          description:
            'No inbound Teams client is registered for this account.',
        },
      },
    },
  };
  return {
    ...paths,
    ...onboardingOpenApiPaths,
    '/ui/api/diagnostics': {
      get: {
        operationId: 'getBrowserDiagnostics',
        summary:
          'Read runtime readiness and checks for the signed-in Console, including while draining.',
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-required-scopes': ['sessions:read'],
        responses: {
          '200': response(
            'Current process checks, even when the runtime is not ready.',
            {
              type: 'object',
              required: ['ready', 'draining', 'checks'],
              properties: {
                ready: { type: 'boolean' },
                draining: { type: 'boolean' },
                liveCapacity: {
                  type: 'string',
                  enum: ['available', 'saturated'],
                },
                checks: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['name', 'status'],
                    properties: {
                      name: { type: 'string' },
                      status: { type: 'string', enum: ['pass', 'fail'] },
                    },
                  },
                },
              },
            },
          ),
          '401': response('Sign in is required.', { type: 'object' }),
          '403': response('Access denied.', { type: 'object' }),
        },
      },
    },
    '/ui/api/activity': {
      get: {
        operationId: 'listBrowserActivity',
        summary:
          'List recorded events in the signed-in workspace, newest first, for administrators and viewers.',
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-required-scopes': ['sessions:read'],
        parameters: [auditPageParameter],
        responses: {
          ...auditPageResponses,
          '403': response('Access denied.', { type: 'object' }),
        },
      },
    },
    [memoriesPath]: { get: memoriesOperation },
    [memoryEnginePath]: { get: memoryEngineOperation },
    [capacityPath]: { get: capacityOperation },
    '/ui/api/guardrails': {
      get: {
        operationId: 'getBrowserGuardrails',
        summary:
          'Show administrators configured guardrail counts, auto-approve mode and sandbox limits without rules or paths.',
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-required-scopes': ['agents:admin'],
        responses: {
          '200': response('Configured guardrail settings.', guardrailsSchema),
          '401': response('Sign in is required.', { type: 'object' }),
          '403': response('Access denied.', { type: 'object' }),
        },
      },
    },
    '/ui/api/models': {
      get: {
        operationId: 'listBrowserModels',
        summary:
          'List catalog models and routes with active credentials for the signed-in app.',
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-required-scopes': ['sessions:read'],
        responses: {
          '200': response('Catalog entries and their configuration status.', {
            type: 'object',
            required: ['models'],
            properties: {
              models: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['id', 'displayName', 'routeLabel', 'available'],
                  properties: {
                    id: { type: 'string' },
                    displayName: { type: 'string' },
                    routeLabel: { type: 'string' },
                    available: { type: 'boolean' },
                  },
                },
              },
            },
          }),
          '401': response('Sign in is required.', { type: 'object' }),
          '403': response('Access denied.', { type: 'object' }),
        },
      },
    },
    '/ui/api/jobs': {
      get: {
        operationId: 'listBrowserJobs',
        summary: 'List visible jobs and schedules for the signed-in app.',
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-required-scopes': ['jobs:read'],
        responses: {
          '200': response('Up to 500 jobs.', {
            type: 'object',
            required: ['jobs'],
            properties: { jobs: { type: 'array', items: { type: 'object' } } },
          }),
          '401': response('Sign in is required.', { type: 'object' }),
        },
      },
    },
    '/ui/api/jobs/{jobId}': {
      get: {
        operationId: 'getBrowserJob',
        summary: 'Read a job and its recent runs for the signed-in app.',
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-required-scopes': ['jobs:read'],
        parameters: [
          {
            name: 'jobId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': response('Job and up to 50 recent runs, newest first.', {
            type: 'object',
            required: ['job', 'runs'],
            properties: {
              job: { type: 'object' },
              runs: { type: 'array', items: { type: 'object' } },
            },
          }),
          '401': response('Sign in is required.', { type: 'object' }),
          '404': response('Job not found or outside this app.', {
            type: 'object',
          }),
        },
      },
    },
    '/ui/api/questions': {
      get: {
        operationId: 'listBrowserQuestions',
        summary:
          'List waiting questions, choices and saved progress for the signed-in app.',
        description:
          'Viewers and administrators can read questions. Permission requests are excluded.',
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-required-scopes': ['sessions:read'],
        responses: {
          '200': response('Pending question requests.', {
            type: 'object',
            required: ['role', 'questions'],
            properties: {
              role: { enum: ['viewer', 'administrator'] },
              questions: { type: 'array', items: { type: 'object' } },
            },
          }),
          '401': response('Sign in is required.', { type: 'object' }),
        },
      },
    },
    '/ui/api/questions/{requestId}/answer': {
      post: {
        operationId: 'answerBrowserQuestion',
        summary: 'Finish a waiting question with the selected choices.',
        description:
          'Requires an administrator session, the canonical Origin and a valid CSRF token. Supply zero-based option indexes for every unanswered question. Completed answers are preserved.',
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-required-scopes': ['sessions:write'],
        parameters: [
          {
            name: 'requestId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
          {
            name: 'x-csrf-token',
            in: 'header',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: jsonRequestBody(questionAnswerSchema.toJSONSchema()),
        responses: {
          '200': response('Answer saved.', {
            type: 'object',
            required: ['resolved'],
            properties: { resolved: { const: true } },
          }),
          '400': errors['400'],
          '403': response(
            'Administrator access, the canonical Origin and a valid CSRF token are required.',
            { type: 'object' },
          ),
          '409': response('The request could not be completed.', {
            type: 'object',
          }),
        },
      },
    },
    ...attentionOpenApiPaths,
    ...conversationDirectoryOpenApiPaths,
    ...employeeDeletionOpenApiPaths,
    ...archiveOpenApiPaths,
    '/ui/api/agents/{agentId}/workflow-map': {
      get: {
        operationId: 'getBrowserAgentWorkflowMap',
        summary:
          'Read employee conversations, jobs, model, sources and approvers.',
        description:
          'Requires an administrator browser session. Cross-site reads are refused. The employee must belong to the session app.',
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-required-scopes': ['agents:admin'],
        parameters: [ids.agent],
        responses: {
          '200': response('Relationships grouped by kind, then label and id.', {
            type: 'object',
            required: ['relationships'],
            properties: {
              relationships: { type: 'array', items: { type: 'object' } },
            },
          }),
          '401': response('Sign in is required.', { type: 'object' }),
          '403': response(
            'Administrator and same-origin access are required.',
            { type: 'object' },
          ),
          '404': response('Employee not found in this app.', {
            type: 'object',
          }),
        },
      },
    },
    '/ui/api/agents/{agentId}/audit': {
      get: {
        operationId: 'getBrowserAgentAudit',
        summary: 'Read employee audit pages, newest first.',
        description:
          'Requires an administrator browser session. Cross-site reads are refused. Returns 50 events per page ordered by creation time and event id descending, without event payloads. Runtime cursor subscriptions keep their ascending order.',
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-required-scopes': ['agents:admin'],
        parameters: [ids.agent, auditPageParameter],
        responses: {
          ...auditPageResponses,
          '403': response(
            'Administrator and same-origin access are required.',
            { type: 'object' },
          ),
          '404': response('Employee not found in this app.', {
            type: 'object',
          }),
        },
      },
    },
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
    '/ui/api/channel-accounts/{providerAccountId}/conversations/{conversationId}/join':
      {
        post: {
          operationId: 'joinBrowserChannelConversation',
          summary:
            'Confirm membership or join a public channel before installation.',
          description:
            'Requires an administrator browser session, canonical Origin and synchronizer CSRF token. Uses the selected account credentials; private channels require an invite. Provider failures retain their typed guidance.',
          security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
          parameters: [
            ...['providerAccountId', 'conversationId'].map((name) => ({
              name,
              in: 'path',
              required: true,
              schema: { type: 'string' },
            })),
            ...['Origin', 'X-CSRF-Token'].map((name) => ({
              name,
              in: 'header',
              required: true,
              schema: { type: 'string' },
            })),
          ],
          responses: {
            '200': response(
              'The provider confirms membership. No membership copy is persisted.',
              {
                type: 'object',
                required: ['conversation'],
                properties: {
                  conversation: {
                    type: 'object',
                    required: [
                      'id',
                      'providerAccountId',
                      'kind',
                      'status',
                      'joined',
                      'createdAt',
                      'updatedAt',
                    ],
                    properties: {
                      id: { type: 'string' },
                      providerAccountId: { type: 'string' },
                      kind: { type: 'string' },
                      title: { type: 'string' },
                      status: { type: 'string' },
                      createdAt: { type: 'string', format: 'date-time' },
                      updatedAt: { type: 'string', format: 'date-time' },
                      joined: { type: 'boolean', const: true },
                    },
                  },
                },
              },
            ),
            ...errors,
          },
        },
      },
  };
}

export const GANTRY_OPENAPI_DOCUMENT = {
  openapi: '3.1.0',
  info: {
    title: 'Gantry Control API',
    version: '1.0.0',
    description:
      'Provider-neutral runtime Control API for SDK sessions, jobs, providers, conversations, memory, capabilities, skills, MCP servers, webhooks, and signed external ingresses.',
    license: { name: 'MIT' },
  },
  servers: [
    {
      url: 'http://127.0.0.1:8787',
      description:
        'TCP control server when GANTRY_CONTROL_PORT is set. Defaults to loopback; set GANTRY_CONTROL_HOST=0.0.0.0 only behind an authenticated deployment boundary.',
    },
  ],
  tags: [
    { name: 'Onboarding', description: 'Browser-only first employee setup.' },
    { name: 'System', description: 'Runtime health and diagnostics.' },
    { name: 'Agents', description: 'Agent identity and administration.' },
    { name: 'Capabilities', description: 'Capability selection.' },
    { name: 'Sessions', description: 'Durable SDK chat sessions.' },
    { name: 'LLM', description: 'Direct model invocation passthrough.' },
    { name: 'Models', description: 'Provider-neutral model catalog.' },
    { name: 'Providers', description: 'Provider connections.' },
    { name: 'Conversations', description: 'Conversations and bindings.' },
    { name: 'People', description: 'App-scoped person identity and aliases.' },
    { name: 'Jobs', description: 'Scheduled and manual agent jobs.' },
    { name: 'Runs', description: 'Job run history and events.' },
    { name: 'Usage', description: 'App-scoped token usage aggregation.' },
    { name: 'Webhooks', description: 'Outbound callback delivery.' },
    { name: 'External Ingresses', description: 'Signed inbound entrypoints.' },
    { name: 'Memory', description: 'App-scoped durable memory.' },
    {
      name: 'Observer',
      description: 'App-scoped proactive insight status and history.',
    },
    { name: 'Settings', description: 'Read-only settings projection.' },
    { name: 'Skills', description: 'Reviewed local skill packages.' },
    { name: 'MCP Servers', description: 'Reviewed third-party MCP servers.' },
  ],
  paths: buildPaths(),
  components: {
    securitySchemes: {
      browserSession: {
        type: 'apiKey',
        in: 'cookie',
        name: 'gantry_session',
        description:
          'Local browser session. Onboarding requires administrator access and rejects Bearer credentials.',
      },
      hostedBrowserSession: {
        type: 'apiKey',
        in: 'cookie',
        name: '__Host-gantry-session',
        description:
          'Hosted browser session. Onboarding requires administrator access and rejects Bearer credentials.',
      },
      botFrameworkAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'Bot Framework JWT',
        description:
          'Microsoft Bot Connector service token for the configured bot app ID. Gantry control tokens do not authenticate Teams activities.',
      },
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'Gantry control API token',
        description:
          'Use a token from GANTRY_CONTROL_API_KEYS_JSON. Operation-specific scopes are listed in x-gantry-required-scopes.',
      },
    },
    schemas: {
      ...openApiSchemas,
      ...adminOpenApiSchemas,
      ...automationOpenApiSchemas,
      ...extensionOpenApiSchemas,
      ...llmOpenApiSchemas,
      ...controlOpenApiSchemas,
      ErrorEnvelope: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message', 'details', 'retryable', 'requestId'],
            properties: {
              code: { type: 'string', example: 'INVALID_REQUEST' },
              message: { type: 'string' },
              details: { oneOf: [{ type: 'object' }, { type: 'null' }] },
              retryable: { type: 'boolean' },
              requestId: { type: 'string', format: 'uuid' },
            },
          },
        },
      },
    },
    responses: {
      BadRequest: response('Invalid request.', {
        $ref: '#/components/schemas/ErrorEnvelope',
      }),
      Unauthorized: response('Missing or invalid API key.', {
        $ref: '#/components/schemas/ErrorEnvelope',
      }),
      Forbidden: response('API key lacks app access or required scopes.', {
        $ref: '#/components/schemas/ErrorEnvelope',
      }),
      NotFound: response('Requested resource was not found.', {
        $ref: '#/components/schemas/ErrorEnvelope',
      }),
      Conflict: response('Revision conflict.', {
        $ref: '#/components/schemas/ErrorEnvelope',
      }),
      InternalError: response('Unexpected control server failure.', {
        $ref: '#/components/schemas/ErrorEnvelope',
      }),
    },
  },
} as const;

export function getGantryOpenApiDocument(): typeof GANTRY_OPENAPI_DOCUMENT {
  return GANTRY_OPENAPI_DOCUMENT;
}
