import { AGENT_HARNESSES } from '../../shared/agent-engine.js';
import type { JsonSchema } from './openapi-route-helpers.js';

const string: JsonSchema = { type: 'string', minLength: 1 };
const version: JsonSchema = { type: 'integer', minimum: 1 };
const nullableString: JsonSchema = { type: ['string', 'null'] };
const object = (
  properties: Record<string, JsonSchema>,
  required = Object.keys(properties),
): JsonSchema => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const assignedConversation = object({
  id: string,
  title: string,
  externalConversationId: string,
  kind: { type: 'string', enum: ['direct', 'group', 'channel'] },
  approverExternalUserId: nullableString,
  replyAllowedExternalUserIds: { type: 'array', items: string },
});
const modelChoice = {
  providerId: {
    type: 'string',
    enum: ['anthropic', 'bedrock', 'openai', 'openrouter', 'vertex'],
  },
  authMode: string,
  modelAlias: string,
  agentHarness: {
    type: 'string',
    enum: [...AGENT_HARNESSES],
  },
};
const fencedRequest = (
  properties: Record<string, JsonSchema> = {},
): JsonSchema => object({ expectedVersion: version, ...properties });
const receiptFields = {
  setupId: string,
  setupVersion: version,
  agentId: string,
  providerAccountId: string,
  conversationId: string,
  installationId: string,
  verificationId: string,
  expiresAt: { type: 'string', format: 'date-time' },
};
const receipt = object(receiptFields, []);
const errorSchema = { $ref: '#/components/schemas/ErrorEnvelope' };
const noStoreHeaders = {
  'Cache-Control': {
    description: 'Onboarding responses must never be cached.',
    schema: { type: 'string', const: 'no-store' },
  },
};
function response(description: string, schema: JsonSchema): JsonSchema {
  return {
    description,
    headers: noStoreHeaders,
    content: { 'application/json': { schema } },
  };
}
function operation(
  operationId: string,
  summary: string,
  options: {
    request?: JsonSchema;
    response?: JsonSchema;
    stub?: boolean;
    parameters?: JsonSchema[];
  } = {},
): Record<string, unknown> {
  const mutation = options.request !== undefined;
  return {
    operationId,
    tags: ['Onboarding'],
    summary,
    description: options.stub
      ? 'Reserved onboarding contract. Returns NOT_IMPLEMENTED after browser authorization.'
      : summary,
    security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
    'x-gantry-browser-auth': {
      session: 'cookie',
      role: 'administrator',
      bearer: 'rejected',
      cacheControl: 'no-store',
      ...(mutation
        ? {
            origin: 'canonical',
            csrf: 'synchronizer',
            recentReauthentication: 'required in local and hosted modes',
            expiredReauthentication: 'never replay the mutation automatically',
          }
        : {}),
    },
    parameters: [
      ...(mutation
        ? [
            {
              name: 'Origin',
              in: 'header',
              required: true,
              schema: string,
              description: 'Deployment canonical browser origin.',
            },
            {
              name: 'X-CSRF-Token',
              in: 'header',
              required: true,
              schema: string,
              description: 'Synchronizer token bound to this session.',
            },
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: true,
              schema: { ...string, maxLength: 200 },
              description: 'Stable request key for an identical retry.',
            },
          ]
        : []),
      ...(options.parameters ?? []),
    ],
    ...(mutation
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: options.request } },
          },
        }
      : {}),
    responses: {
      '200': response(
        options.stub
          ? 'Reserved success contract. This route currently returns 501.'
          : 'Request succeeded. Only redacted onboarding fields are returned.',
        options.response!,
      ),
      ...(options.stub
        ? {
            '501': response(
              'NOT_IMPLEMENTED: this onboarding step is not available yet.',
              errorSchema,
            ),
          }
        : {}),
      '400': response(
        'Invalid request. Correct the indicated fields before retrying.',
        errorSchema,
      ),
      '401': response(
        'Sign in with a browser session. Bearer credentials are rejected.',
        errorSchema,
      ),
      '403': response(
        'Administrator access, canonical Origin, synchronizer CSRF and recent reauthentication are required for mutations.',
        errorSchema,
      ),
      '409': response(
        'The setup changed or the request key conflicts. Reload status before retrying.',
        errorSchema,
      ),
      '500': response(
        'Onboarding could not complete this request. No upstream response body or secret is returned.',
        errorSchema,
      ),
    },
  };
}

const verification = object({
  id: string,
  status: {
    type: 'string',
    enum: [
      'pending',
      'inbound_received',
      'satisfied',
      'completed',
      'expired',
      'invalidated',
    ],
  },
  projectionStatus: { type: 'string', enum: ['pending', 'failed', 'applied'] },
  expiresAt: { type: 'string', format: 'date-time' },
});
const nullable = (schema: JsonSchema): JsonSchema => ({
  anyOf: [schema, { type: 'null' }],
});
const pageParameters = [
  { name: 'cursor', in: 'query', required: false, schema: string },
  {
    name: 'limit',
    in: 'query',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100 },
  },
];
const accountParameter = {
  name: 'providerAccountId',
  in: 'query',
  required: true,
  schema: string,
};
const conversationParameter = {
  name: 'externalConversationId',
  in: 'query',
  required: true,
  schema: string,
};
const refreshParameter = {
  name: 'refresh',
  in: 'query',
  schema: { type: 'integer', enum: [1] },
};
const people = {
  type: 'array',
  items: object(
    {
      externalUserId: string,
      displayName: string,
      handle: string,
      avatarUrl: string,
    },
    ['externalUserId', 'displayName'],
  ),
};
const namesStatus = {
  type: 'string',
  enum: ['shown', 'needs_permission', 'unavailable'],
};
const modelRequired = ['providerId', 'modelAlias', 'agentHarness'];

export const onboardingOpenApiPaths: Record<
  string,
  Record<string, Record<string, unknown>>
> = {
  '/ui/api/onboarding/status': {
    get: operation(
      'getOnboardingStatus',
      'Resume the current app onboarding setup and its referenced records.',
      {
        response: object({
          setup: nullable(
            object({
              id: string,
              version,
              agentId: string,
              providerAccountId: nullableString,
              conversationId: nullableString,
              approverPersonId: nullableString,
              completedAt: nullableString,
            }),
          ),
          agent: nullable(
            object({
              id: string,
              name: string,
              jobTitle: string,
              rolePrompt: string,
              modelAlias: string,
              agentHarness: modelChoice.agentHarness,
              providerId: string,
              authMode: nullableString,
            }),
          ),
          workspace: nullable(object({ id: string, label: string })),
          slackCreateManifestUrl: {
            ...nullableString,
            format: 'uri',
            description:
              'Create manifest URL generated locally for the authorized saved employee before workspace tokens exist; null before employee setup.',
          },
          slackPermissionGroups: {
            type: 'array',
            items: object({
              title: string,
              description: string,
              scopes: { type: 'array', items: string },
            }),
          },
          conversation: nullable(assignedConversation),
          conversations: { type: 'array', items: assignedConversation },
          verification: nullable(verification),
          step: {
            type: 'string',
            enum: [
              'identity',
              'model',
              'workspace',
              'assignment',
              'verification',
              'complete',
            ],
          },
        }),
      },
    ),
  },
  '/ui/api/onboarding/setup': {
    post: operation(
      'createOnboardingSetup',
      'Check the selected model and atomically create the first employee and setup. An identical request key replays its receipt.',
      {
        request: object(
          {
            ...modelChoice,
            name: { ...string, maxLength: 100 },
            jobTitle: { ...string, maxLength: 100 },
            rolePrompt: { ...string, maxLength: 20000 },
          },
          [...modelRequired, 'name', 'jobTitle', 'rolePrompt'],
        ),
        response: receipt,
      },
    ),
  },
  '/ui/api/onboarding/models': {
    get: operation(
      'listOnboardingModels',
      'List credential modes without unlocking aliases before a successful check.',
      {
        response: object({
          providers: {
            type: 'array',
            items: object({
              id: modelChoice.providerId,
              label: string,
              authModes: {
                type: 'array',
                items: object({
                  id: string,
                  label: string,
                  fields: {
                    type: 'array',
                    items: object(
                      {
                        name: string,
                        label: string,
                        secret: { type: 'boolean' },
                        required: { type: 'boolean' },
                        multiline: { type: 'boolean' },
                      },
                      ['name', 'label', 'secret', 'required'],
                    ),
                  },
                }),
              },
            }),
          },
          aliases: { type: 'array', maxItems: 0, items: string },
        }),
      },
    ),
  },
  '/ui/api/onboarding/model/check': {
    post: operation(
      'checkOnboardingModel',
      'Check model access before saving a candidate credential; a failed check keeps the healthy credential. Omit modelAlias on the first check to use a compatible catalog entry before aliases are unlocked.',
      {
        request: object(
          {
            ...modelChoice,
            credentialPayload: {
              type: 'object',
              writeOnly: true,
              description:
                'Provider-mode credential fields. Never returned, logged or included in audit metadata.',
            },
          },
          ['providerId', 'agentHarness'],
        ),
        response: {
          oneOf: [
            object({
              status: { const: 'pass' },
              aliases: { type: 'array', items: string },
              modelChoiceFingerprint: string,
              modelValidationFingerprint: string,
            }),
            object({
              status: { type: 'string', enum: ['fail', 'deployment-deferred'] },
              aliases: { type: 'array', maxItems: 0, items: string },
              message: string,
            }),
          ],
        },
      },
    ),
  },
  '/ui/api/onboarding/slack/connect': {
    post: operation('connectOnboardingSlack', 'Connect the Slack workspace.', {
      request: fencedRequest({
        appToken: {
          ...string,
          writeOnly: true,
          description:
            'App token or named env:/aws-sm: runtime secret reference. Named references are resolved without copying their values.',
        },
        botToken: {
          ...string,
          writeOnly: true,
          description:
            'Bot token or named env:/aws-sm: runtime secret reference. Raw tokens are ingested securely and never returned.',
        },
      }),
      response: receipt,
    }),
  },
  '/ui/api/onboarding/slack/channels': {
    get: operation(
      'discoverOnboardingSlackChannels',
      'List visible Slack conversations and bot membership.',
      {
        parameters: [
          accountParameter,
          ...pageParameters,
          {
            name: 'query',
            in: 'query',
            required: false,
            schema: { type: 'string', maxLength: 80 },
          },
        ],
        response: object({
          items: {
            type: 'array',
            items: object({
              id: string,
              name: string,
              joined: { type: 'boolean' },
              kind: { type: 'string', enum: ['direct', 'group', 'channel'] },
              isPrivate: { type: 'boolean' },
            }),
          },
          nextCursor: nullableString,
        }),
      },
    ),
  },
  '/ui/api/onboarding/slack/channels/join': {
    post: operation(
      'joinOnboardingSlackChannel',
      'Join a visible public Slack channel, or confirm current membership without joining when confirmOnly is true. Records workspace proof without assigning a conversation.',
      {
        request: object(
          {
            expectedVersion: version,
            providerAccountId: string,
            externalConversationId: string,
            confirmOnly: { type: 'boolean' },
          },
          ['expectedVersion', 'providerAccountId', 'externalConversationId'],
        ),
        response: receipt,
      },
    ),
  },
  '/ui/api/onboarding/people': {
    get: operation(
      'listOnboardingPeople',
      'Look up people for saved assignments.',
      {
        parameters: [
          accountParameter,
          {
            name: 'externalUserIds',
            in: 'query',
            required: true,
            schema: {
              type: 'string',
              pattern: '^[UW][A-Z0-9]{2,20}(,[UW][A-Z0-9]{2,20}){0,99}$',
            },
          },
          refreshParameter,
        ],
        response: object({ people, namesStatus }),
      },
    ),
  },
  '/ui/api/onboarding/members': {
    get: operation(
      'listOnboardingMembers',
      'List one page of Slack conversation members for assignment.',
      {
        parameters: [
          accountParameter,
          conversationParameter,
          ...pageParameters,
          refreshParameter,
        ],
        response: object({
          members: people,
          namesStatus,
          nextCursor: nullableString,
        }),
      },
    ),
  },
  '/ui/api/onboarding/assignment': {
    post: operation(
      'assignOnboardingConversation',
      'Choose channels and set an approver and reply access for each.',
      {
        request: fencedRequest({
          providerAccountId: string,
          channels: {
            type: 'array',
            minItems: 1,
            maxItems: 10,
            items: object(
              {
                externalConversationId: string,
                approverExternalUserId: string,
                replyAllowedExternalUserIds: { type: 'array', items: string },
              },
              ['externalConversationId', 'replyAllowedExternalUserIds'],
            ),
          },
        }),
        response: receipt,
      },
    ),
  },
  '/ui/api/onboarding/challenge': {
    post: operation(
      'createOnboardingChallenge',
      'Create or explicitly reissue the real Slack reply challenge. An identical retry returns CHALLENGE_ALREADY_ISSUED (409) with a secret-free receipt in error.details; it never returns the code again or replaces a satisfied challenge.',
      {
        request: fencedRequest({ reissue: { type: 'boolean' } }),
        response: object({ ...receiptFields, challenge: string }, [
          'challenge',
        ]),
      },
    ),
  },
  '/ui/api/onboarding/verification': {
    get: operation(
      'getOnboardingVerification',
      'Read the selected verification or the latest verification for this setup.',
      {
        parameters: [
          {
            name: 'verificationId',
            in: 'query',
            required: false,
            schema: string,
          },
        ],
        response: verification,
      },
    ),
  },
  '/ui/api/onboarding/verification/project': {
    post: operation(
      'projectOnboardingVerification',
      'Apply the verified runtime configuration; retry RUNTIME_PROJECTION_FAILED (500) without losing a satisfied challenge. CHALLENGE_EXPIRED, CHALLENGE_MISMATCH and OUTBOUND_BEFORE_INBOUND return 409.',
      {
        request: fencedRequest({ verificationId: string }),
        response: receipt,
      },
    ),
  },
};
