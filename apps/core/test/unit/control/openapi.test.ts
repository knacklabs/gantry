import { handleBrowserArchiveRoutes } from '@core/control/server/routes/browser-archives.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';

import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  AddPersonAliasRequestSchema,
  AgentAccessRequestSchema,
  IdentityEvidenceTypeSchema,
  IdentityResolveRequestSchema,
  IdentityResolveResponseSchema,
  PersonAliasResponseSchema,
  PersonMergeApplyRequestSchema,
  PersonMergeApplyResponseSchema,
  PersonMergePreviewResponseSchema,
  PersonMergeRequestSchema,
  PersonUnmergeRequestSchema,
  PersonUnmergeResponseSchema,
  PersonResponseSchema,
  PeopleListResponseSchema,
} from '@gantry/contracts';

import { requiredModelCredentialProviders } from '@core/application/model-resolution/required-model-credential-providers.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import { getGantryOpenApiDocument } from '@core/control/server/openapi.js';
import { handleAgentRoutes } from '@core/control/server/routes/agents.js';
import { handleBrainRoutes } from '@core/control/server/routes/brain.js';
import { handleCapabilityCatalogRoutes } from '@core/control/server/routes/capability-catalog.js';
import { handleCredentialRoutes } from '@core/control/server/routes/credentials.js';
import { handleExternalIngressRoutes } from '@core/control/server/routes/external-ingress.js';
import { handleGuidedActionRoutes } from '@core/control/server/routes/guided-actions.js';
import { handleJobRoutes } from '@core/control/server/routes/jobs.js';
import { handleLlmRoutes } from '@core/control/server/routes/llm.js';
import { handleMemoryRoutes } from '@core/control/server/routes/memory.js';
import { handleObserverRoutes } from '@core/control/server/routes/observer.js';
import { handleMcpServerRoutes } from '@core/control/server/routes/mcp-servers.js';
import { handleModelRoutes } from '@core/control/server/routes/models.js';
import { handleOpenApiRoutes } from '@core/control/server/routes/openapi.js';
import { handleBrowserChannelAccountRoutes } from '@core/control/server/routes/browser-channel-accounts.js';
import { handleBrowserAgentRoutes } from '@core/control/server/routes/browser-agents.js';
import { handleBrowserActivity } from '@core/control/server/routes/browser-activity.js';
import { handleBrowserMemory } from '@core/control/server/routes/browser-memory.js';
import { handleBrowserCapacity } from '@core/control/server/routes/browser-capacity.js';
import { handleBrowserGuardrails } from '@core/control/server/routes/browser-guardrails.js';
import { handleBrowserModels } from '@core/control/server/routes/browser-models.js';
import { handleBrowserDiagnostics } from '@core/control/server/routes/browser-diagnostics.js';
import { handleBrowserJobRoutes } from '@core/control/server/routes/browser-jobs.js';
import { handleBrowserQuestionRoutes } from '@core/control/server/routes/browser-questions.js';
import { handleBrowserAttentionRoutes } from '@core/control/server/routes/browser-attention.js';
import { handleBrowserOnboardingRoutes } from '@core/control/server/routes/browser-onboarding.js';
import { handlePeopleRoutes } from '@core/control/server/routes/people.js';
import { handleProviderConversationRoutes } from '@core/control/server/routes/provider-conversation-routes.js';
import { handleRunRoutes } from '@core/control/server/routes/runs.js';
import { handleSessionRoutes } from '@core/control/server/routes/sessions.js';
import { handleSettingsRoutes } from '@core/control/server/routes/settings.js';
import { handleSkillRoutes } from '@core/control/server/routes/skills.js';
import { handleSystemRoutes } from '@core/control/server/routes/system.js';
import { handleTeamsActivityRoutes } from '@core/control/server/routes/teams-activities.js';
import { handleUsageRoutes } from '@core/control/server/routes/usage.js';
import { handleWebhookRoutes } from '@core/control/server/routes/webhooks.js';

const expectedOnboardingRoutes = [
  'GET /ui/api/onboarding/status',
  'POST /ui/api/onboarding/setup',
  'GET /ui/api/onboarding/models',
  'POST /ui/api/onboarding/model/check',
  'POST /ui/api/onboarding/slack/connect',
  'GET /ui/api/onboarding/slack/channels',
  'POST /ui/api/onboarding/slack/channels/join',
  'GET /ui/api/onboarding/members',
  'GET /ui/api/onboarding/people',
  'POST /ui/api/onboarding/assignment',
  'POST /ui/api/onboarding/challenge',
  'GET /ui/api/onboarding/verification',
  'POST /ui/api/onboarding/verification/project',
];

const expectedControlRoutes = [
  ...expectedOnboardingRoutes,
  'GET /ui/api/conversations',
  'GET /ui/api/conversations/{conversationId}/messages',
  'GET /ui/api/diagnostics',
  'GET /ui/api/models',
  'GET /ui/api/activity',
  'GET /ui/api/capacity',
  'GET /ui/api/memory-engine',
  'GET /ui/api/memories',
  'GET /ui/api/guardrails',
  'GET /ui/api/jobs',
  'GET /ui/api/jobs/{jobId}',
  'GET /ui/api/questions',
  'POST /ui/api/questions/{requestId}/answer',
  'GET /ui/api/attention',
  'POST /ui/api/attention/{itemId}/dismiss',
  'GET /ui/api/archives',
  'GET /ui/api/archives/{archiveId}',
  'GET /ui/api/archives/{archiveId}/conversations/{conversationId}',
  'DELETE /ui/api/archives/{archiveId}/kinds/{kind}',
  'DELETE /ui/api/archives/{archiveId}',
  'DELETE /ui/api/agents/{agentId}',
  'GET /ui/api/agents/{agentId}/audit',
  'GET /ui/api/agents/{agentId}/workflow-map',
  'POST /ui/api/channel-accounts/{providerAccountId}/conversations/{conversationId}/join',
  'POST /llm/v1/chat/completions',
  'POST /llm/v1/messages',
  'POST /llm/v1/messages/count_tokens',
  'GET /v1/agents',
  'POST /v1/agents',
  'GET /v1/agents/{agentId}',
  'PATCH /v1/agents/{agentId}',
  'GET /v1/agents/{agentId}/access',
  'PUT /v1/agents/{agentId}/access',
  'GET /v1/agents/{agentId}/admin',
  'GET /v1/agents/{agentId}/delegates',
  'PUT /v1/agents/{agentId}/delegates',
  'GET /v1/agents/{agentId}/conversation-installs',
  'DELETE /v1/agents/{agentId}/conversation-installs/{conversationId}',
  'PATCH /v1/agents/{agentId}/conversation-installs/{conversationId}',
  'PUT /v1/agents/{agentId}/conversation-installs/{conversationId}',
  'GET /v1/agents/{agentId}/profile-files',
  'GET /v1/agents/{agentId}/profile-files/{kind}',
  'PUT /v1/agents/{agentId}/profile-files/{kind}',
  'GET /v1/agents/{agentId}/mcp-servers',
  'DELETE /v1/agents/{agentId}/mcp-servers/{serverId}',
  'PATCH /v1/agents/{agentId}/mcp-servers/{serverId}',
  'PUT /v1/agents/{agentId}/mcp-servers/{serverId}',
  'GET /v1/agents/{agentId}/skills',
  'DELETE /v1/agents/{agentId}/skills/{skillId}',
  'PUT /v1/agents/{agentId}/skills/{skillId}',
  'POST /v1/brain/import',
  'GET /v1/brain/status',
  'GET /v1/capabilities',
  'GET /v1/capabilities/{capabilityId}',
  'GET /v1/conversations',
  'GET /v1/conversations/{conversationId}',
  'GET /v1/conversations/{conversationId}/approvers',
  'PUT /v1/conversations/{conversationId}/approvers',
  'GET /v1/conversations/{conversationId}/messages',
  'GET /v1/conversations/{conversationId}/threads',
  'GET /v1/credentials/models',
  'DELETE /v1/credentials/models/{providerId}',
  'PATCH /v1/credentials/models/{providerId}',
  'PUT /v1/credentials/models/{providerId}',
  'GET /v1/doctor',
  'POST /v1/guided-actions/preview',
  'POST /v1/guided-actions/execute',
  'GET /v1/health',
  'POST /v1/identity/resolve',
  'GET /v1/status',
  'GET /v1/inventory',
  'GET /v1/ingresses',
  'POST /v1/ingresses',
  'DELETE /v1/ingresses/{ingressId}',
  'GET /v1/ingresses/{ingressId}',
  'PATCH /v1/ingresses/{ingressId}',
  'POST /v1/ingresses/{ingressId}/invoke',
  'POST /v1/ingresses/{ingressId}/rotate',
  'POST /v1/ingresses/{ingressId}/wait',
  'GET /v1/jobs',
  'POST /v1/jobs',
  'DELETE /v1/jobs/{jobId}',
  'GET /v1/jobs/{jobId}',
  'PATCH /v1/jobs/{jobId}',
  'GET /v1/jobs/{jobId}/events',
  'POST /v1/jobs/{jobId}/pause',
  'POST /v1/jobs/{jobId}/resume',
  'POST /v1/jobs/{jobId}/trigger',
  'GET /v1/mcp-servers',
  'POST /v1/mcp-servers',
  'GET /v1/mcp-servers/{serverId}',
  'POST /v1/mcp-servers/{serverId}/disable',
  'POST /v1/mcp-servers/{serverId}/test',
  'GET /v1/memory',
  'POST /v1/memory',
  'DELETE /v1/memory/{memoryId}',
  'PATCH /v1/memory/{memoryId}',
  'GET /v1/memory/dreaming/status',
  'GET /v1/memory/reviews',
  'GET /v1/memory/reviews/{reviewId}',
  'POST /v1/memory/dreaming/trigger',
  'POST /v1/memory/reviews/{reviewId}/decision',
  'POST /v1/memory/search',
  'GET /v1/observer/insights',
  'GET /v1/observer/status',
  'POST /v1/observer/preview',
  'GET /v1/observer/deliveries',
  'GET /v1/models',
  'GET /v1/models/defaults',
  'PATCH /v1/models/defaults',
  'POST /v1/models/preview',
  'GET /v1/provider-accounts',
  'POST /v1/provider-accounts',
  'DELETE /v1/provider-accounts/{providerAccountId}',
  'GET /v1/provider-accounts/{providerAccountId}',
  'PATCH /v1/provider-accounts/{providerAccountId}',
  'POST /v1/provider-accounts/{providerAccountId}/discover-conversations',
  'GET /v1/people',
  'GET /v1/people/{personId}',
  'POST /v1/people/{personId}/aliases',
  'DELETE /v1/people/{personId}/aliases/{aliasId}',
  'POST /v1/people/{personId}/merge',
  'POST /v1/people/{personId}/merge:preview',
  'POST /v1/people/{personId}/unmerge',
  'GET /v1/providers',
  'POST /v1/providers/teams/{providerAccountId}/activities',
  'GET /v1/runs',
  'GET /v1/runs/{runId}',
  'GET /v1/runs/{runId}/events',
  'GET /v1/sessions/{sessionId}',
  'GET /v1/sessions/{sessionId}/events',
  'GET /v1/sessions/{sessionId}/interactions',
  'POST /v1/sessions/{sessionId}/interactions/{interactionId}/respond',
  'GET /v1/sessions/{sessionId}/messages',
  'POST /v1/sessions/{sessionId}/messages',
  'GET /v1/sessions/{sessionId}/runs',
  'GET /v1/sessions/{sessionId}/wait',
  'POST /v1/sessions/ensure',
  'GET /v1/settings',
  'PATCH /v1/settings',
  'GET /v1/skills',
  'POST /v1/skills/install',
  'GET /v1/skills/{skillId}/files',
  'GET /v1/skills/{skillId}/files/{filePath}',
  'GET /v1/triggers/{triggerId}/wait',
  'GET /v1/usage',
  'GET /v1/webhooks',
  'POST /v1/webhooks',
  'DELETE /v1/webhooks/{webhookId}',
  'PATCH /v1/webhooks/{webhookId}',
  'POST /v1/webhooks/{webhookId}/purge-dead-letter',
  'POST /v1/webhooks/{webhookId}/replay-dead-letter',
  'POST /v1/webhooks/{webhookId}/test',
].sort();

type TestResponse = ServerResponse & {
  body: string;
  headers: Record<string, string>;
};

function responseRecorder(): TestResponse {
  return {
    statusCode: 0,
    body: '',
    headers: {},
    setHeader(name: string, value: number | string | string[]) {
      this.headers[name.toLowerCase()] = Array.isArray(value)
        ? value.join(', ')
        : String(value);
      return this;
    },
    end(chunk?: unknown) {
      this.body += chunk ? String(chunk) : '';
      return this;
    },
  } as TestResponse;
}

function request(
  method: string,
  headers: Record<string, string> = {},
): IncomingMessage {
  return {
    method,
    headers,
    on: () => undefined,
    once: () => undefined,
  } as unknown as IncomingMessage;
}

function documentedRoutes(): string[] {
  const spec = getGantryOpenApiDocument();
  return Object.entries(spec.paths)
    .flatMap(([path, item]) =>
      Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`),
    )
    .sort();
}

const schemaAjv = new Ajv({ allowUnionTypes: true, strict: false });
schemaAjv.addFormat('date-time', /^\d{4}-\d{2}-\d{2}T/);
const schemaValidators = new Map<string, (value: unknown) => boolean>();

function openApiSchemaAccepts(name: string, value: unknown): boolean {
  let validate = schemaValidators.get(name);
  if (!validate) {
    const compiled = schemaAjv.compile({
      $ref: `#/components/schemas/${name}`,
      components: {
        schemas: getGantryOpenApiDocument().components.schemas,
      },
    });
    validate = (candidate) => compiled(candidate);
    schemaValidators.set(name, validate);
  }
  return validate(value);
}

function expectSchemaParity(
  name: string,
  contract: { safeParse(value: unknown): { success: boolean } },
  cases: Array<{ value: unknown; valid: boolean }>,
): void {
  for (const { value, valid } of cases) {
    expect(contract.safeParse(value).success).toBe(valid);
    expect(openApiSchemaAccepts(name, value)).toBe(valid);
  }
}

const personAlias = {
  id: 'alias-1',
  appId: 'app-one',
  personId: 'person-1',
  provider: 'slack',
  providerAccountId: null,
  externalUserId: 'U1',
  displayName: null,
  verificationStatus: 'verified',
  verifiedAt: null,
  verifiedBy: null,
  retiredAt: null,
  retiredBy: null,
  evidence: { evidenceType: 'provider_user' },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const personMergePreview = {
  summary: 'Merge preview only. No data changed.',
  sourcePersonId: 'person-source',
  targetPersonId: 'person-target',
  aliasesToMove: [personAlias],
  memoryRowsToMove: 1,
  fingerprint: 'sha256:test',
  excludedMemoryScopes: { group: 2, channel: 3, common: 4 },
  conflicts: [
    {
      type: 'memory',
      sourceMemoryId: 'memory-source',
      targetMemoryId: 'memory-target',
      agentId: null,
      kind: 'fact',
      key: 'timezone',
    },
  ],
};

function samplePath(pathname: string): string {
  return pathname.replace(/\{[^}]+\}/g, 'test-id');
}

function mockContext(): ControlRouteContext {
  return {
    app: {} as ControlRouteContext['app'],
    runtimeHome: '/tmp/gantry-test',
    keys: [],
    socketPath: '/tmp/gantry-control.sock',
    port: 8787,
    maxConcurrentStreams: 25,
    maxConcurrentWaits: 50,
    maxConcurrentTriggerWaits: 50,
    state: { activeStreams: 0, activeWaits: 0, activeTriggerWaits: 0 },
    triggerRateLimiter: {
      consume: () => true,
    },
    getRuntimeSettings: () =>
      ({}) as ReturnType<ControlRouteContext['getRuntimeSettings']>,
    getInternalRuntimeSettings: () =>
      ({}) as ReturnType<ControlRouteContext['getInternalRuntimeSettings']>,
    getDefaultModelConfig: () => ({ source: 'test' }),
    getModelDefaults: () => ({
      defaults: {
        chat: {
          configuredAlias: null,
          effectiveAlias: null,
          source: 'test',
          workload: 'chat',
          modelEntry: null,
        },
        oneTime: {
          configuredAlias: null,
          effectiveAlias: null,
          source: 'test',
          workload: 'one_time_job',
          modelEntry: null,
        },
        recurring: {
          configuredAlias: null,
          effectiveAlias: null,
          source: 'test',
          workload: 'recurring_job',
          modelEntry: null,
        },
        memoryExtractor: {
          configuredAlias: null,
          effectiveAlias: null,
          source: 'test',
          workload: 'memory_extractor',
          modelEntry: null,
        },
        memoryDreaming: {
          configuredAlias: null,
          effectiveAlias: null,
          source: 'test',
          workload: 'memory_dreaming',
          modelEntry: null,
        },
        memoryConsolidation: {
          configuredAlias: null,
          effectiveAlias: null,
          source: 'test',
          workload: 'memory_consolidation',
          modelEntry: null,
        },
      },
    }),
    patchModelDefaults: () => ({ ok: true }),
    getActiveModelCredentialProviderIds: async () => [],
    countPendingAccessRequests: async () => 0,
    listControlPlaneJobs: async () => [],
    syncSettingsFromProjection: async () => undefined,
    processTeamsActivity: async ({ response }) => {
      response.statusCode = 200;
      response.end();
    },
    getSelectedAgentHarness: () => 'auto',
  };
}

async function isRecognizedByRuntime(method: string, pathname: string) {
  const req = request(method);
  const res = responseRecorder();
  const ctx = mockContext();
  const url = new URL(pathname, 'http://localhost');
  const handlers = [
    () =>
      handleBrowserArchiveRoutes(req, res, ctx, pathname, {
        authentication: { mode: 'local', canonicalOrigin: 'http://localhost' },
      }),
    () =>
      handleBrowserAgentRoutes(req, res, ctx, pathname, url, {
        authentication: { mode: 'local', canonicalOrigin: 'http://localhost' },
      }),
    () =>
      handleBrowserChannelAccountRoutes(req, res, ctx, pathname, {
        authentication: { mode: 'local', canonicalOrigin: 'http://localhost' },
      }),
    () =>
      handleBrowserOnboardingRoutes(req, res, ctx, pathname, {
        authentication: { mode: 'local', canonicalOrigin: 'http://localhost' },
      }),
    () =>
      handleBrowserActivity(req, res, pathname, url, {
        authentication: { mode: 'local' },
      }),
    () =>
      handleBrowserMemory(req, res, pathname, createDefaultRuntimeSettings()),
    () =>
      handleBrowserCapacity(req, res, pathname, createDefaultRuntimeSettings()),
    () =>
      handleBrowserGuardrails(
        req,
        res,
        pathname,
        createDefaultRuntimeSettings(),
      ),
    () =>
      handleBrowserModels(req, res, pathname, {
        authentication: { mode: 'local' },
      }),
    () =>
      handleBrowserDiagnostics(req, res, ctx, pathname, {
        authentication: { mode: 'local' },
      }),
    () =>
      handleBrowserJobRoutes(req, res, ctx, pathname, {
        authentication: { mode: 'local' },
      }),
    () =>
      handleBrowserQuestionRoutes(req, res, pathname, {
        authentication: { mode: 'local', canonicalOrigin: 'http://localhost' },
      }),
    () =>
      handleBrowserAttentionRoutes(req, res, pathname, {
        authentication: { mode: 'local', canonicalOrigin: 'http://localhost' },
      }),
    () => handleOpenApiRoutes(req, res, pathname),
    () => handleSystemRoutes(req, res, ctx, pathname),
    () => handleGuidedActionRoutes(req, res, ctx, pathname),
    () => handleAgentRoutes(req, res, ctx, pathname),
    () => handleCapabilityCatalogRoutes(req, res, ctx, pathname),
    () => handleSessionRoutes(req, res, ctx, url, pathname),
    () => handleProviderConversationRoutes(req, res, ctx, url, pathname),
    () => handleTeamsActivityRoutes(req, res, ctx, pathname),
    () => handlePeopleRoutes(req, res, ctx, url, pathname),
    () => handleMemoryRoutes(req, res, ctx, url, pathname),
    () => handleObserverRoutes(req, res, ctx, url, pathname),
    () => handleBrainRoutes(req, res, ctx, url, pathname),
    () => handleModelRoutes(req, res, ctx, pathname),
    () => handleCredentialRoutes(req, res, ctx, pathname),
    () => handleLlmRoutes(req, res, ctx, pathname),
    () => handleJobRoutes(req, res, ctx, url, pathname),
    () => handleExternalIngressRoutes(req, res, ctx, pathname),
    () => handleRunRoutes(req, res, ctx, url, pathname),
    () => handleUsageRoutes(req, res, ctx, url, pathname),
    () => handleSettingsRoutes(req, res, ctx, pathname),
    () => handleSkillRoutes(req, res, ctx, url, pathname),
    () => handleMcpServerRoutes(req, res, ctx, url, pathname),
    () => handleWebhookRoutes(req, res, ctx, pathname),
  ];
  for (const handler of handlers) {
    if (await handler()) return true;
  }
  return false;
}

describe('control OpenAPI documentation', () => {
  it('keeps the OpenAPI route inventory in sync with the control API surface', () => {
    // Test audit: extend the inventory owner to protect the public deletion
    // body and browser security contract. A missing path or drifting schema
    // breaks clients; existing inventory alone cannot catch body drift. No seam.
    expect(documentedRoutes()).toEqual(expectedControlRoutes);
    // Test audit: extend this public documentation contract. Missing archive
    // paths, scopes or delete parameters break API clients; HTTP tests cannot
    // detect documentation drift. No new production seam.
    for (const [path, method] of [
      ['/ui/api/archives', 'get'],
      ['/ui/api/archives/{archiveId}', 'get'],
      ['/ui/api/archives/{archiveId}/conversations/{conversationId}', 'get'],
      ['/ui/api/archives/{archiveId}/kinds/{kind}', 'delete'],
      ['/ui/api/archives/{archiveId}', 'delete'],
    ]) {
      const archiveOperation = getGantryOpenApiDocument().paths[path][method];
      expect(archiveOperation.security).toEqual([
        { browserSession: [] },
        { hostedBrowserSession: [] },
      ]);
      expect(archiveOperation['x-gantry-required-scopes']).toEqual([
        'agents:admin',
      ]);
      if (method === 'delete')
        expect(archiveOperation.parameters).toContainEqual(
          expect.objectContaining({ name: 'X-CSRF-Token', required: true }),
        );
    }
    expect(
      getGantryOpenApiDocument().paths[
        '/ui/api/archives/{archiveId}/kinds/{kind}'
      ].delete.parameters,
    ).toContainEqual(
      expect.objectContaining({
        name: 'kind',
        schema: { type: 'string', enum: ['conversations', 'memory'] },
      }),
    );
    const operation =
      getGantryOpenApiDocument().paths['/ui/api/agents/{agentId}'].delete;
    expect(operation.security).toEqual([
      { browserSession: [] },
      { hostedBrowserSession: [] },
    ]);
    expect(operation.responses).toHaveProperty('409');
    const schema = operation.requestBody.content['application/json'].schema;
    const validate = new Ajv2020({ strict: false }).compile(schema);
    expect(validate({ keep: ['memory'] })).toBe(true);
    for (const body of [{}, { keep: ['files'] }, { keep: [], other: true }])
      expect(validate(body)).toBe(false);
  });

  it('documents observer insight type filtering and structured evidence', () => {
    const spec = getGantryOpenApiDocument();

    expect(spec.paths['/v1/observer/insights']?.get.parameters).toContainEqual(
      expect.objectContaining({
        name: 'type',
        schema: {
          type: 'string',
          enum: [
            'commitment',
            'contradiction',
            'open_question',
            'stale_fact',
            'decision_without_owner',
            'duplicated_work',
            'repetition',
          ],
        },
      }),
    );
    expect(
      spec.components.schemas.ProactiveInsight.properties.evidenceRefs,
    ).toEqual({
      type: 'array',
      items: {
        type: 'object',
        required: ['conversationId', 'messageId', 'ts'],
        properties: {
          conversationId: { type: 'string' },
          messageId: { type: 'string' },
          ts: { type: 'string' },
        },
      },
    });
  });

  it('accepts MCP source operation scopes in agent access documents', () => {
    expect(
      AgentAccessRequestSchema.safeParse({
        sources: {
          skills: [{ id: 'skill:one' }],
          mcpServers: [{ id: 'mcp:github', tools: ['read_*'] }],
          tools: [],
        },
        selections: [],
      }).success,
    ).toBe(true);
  });

  it('keeps People request schemas aligned with their contracts and route inputs', () => {
    expectSchemaParity('IdentityEvidenceType', IdentityEvidenceTypeSchema, [
      ...['provider_user', 'email', 'phone', 'web_user'].map((value) => ({
        value,
        valid: true,
      })),
      { value: 'provider_email', valid: false },
    ]);
    expectSchemaParity('IdentityResolveRequest', IdentityResolveRequestSchema, [
      {
        value: {
          appId: 'app-one',
          provider: 'email',
          providerAccountId: null,
          externalUserId: 'person@example.com',
          displayName: null,
          evidenceType: 'email',
          createIfMissing: true,
        },
        valid: true,
      },
      {
        value: { externalUserId: 'U1', evidenceType: 'provider_user' },
        valid: false,
      },
    ]);
    expectSchemaParity('AddPersonAliasRequest', AddPersonAliasRequestSchema, [
      {
        value: {
          appId: 'app-one',
          provider: 'slack',
          providerAccountId: null,
          externalUserId: 'U1',
          displayName: null,
          evidenceType: 'provider_user',
          evidence: { source: 'admin' },
        },
        valid: true,
      },
      {
        value: {
          provider: 'slack',
          externalUserId: 'U1',
          evidenceType: 'provider_user',
        },
        valid: true,
      },
      {
        value: { provider: 'slack', externalUserId: 'U1' },
        valid: false,
      },
    ]);
    expectSchemaParity('PersonMergeRequest', PersonMergeRequestSchema, [
      {
        value: {
          appId: 'app-one',
          sourcePersonId: 'person-source',
          idempotencyKey: 'merge-1',
          conflictResolution: 'keep_target',
        },
        valid: true,
      },
      { value: { sourcePersonId: 'person-source' }, valid: true },
      {
        value: {
          sourcePersonId: 'person-source',
          conflictResolution: 'prefer_target',
        },
        valid: false,
      },
    ]);
    expectSchemaParity(
      'PersonMergeApplyRequest',
      PersonMergeApplyRequestSchema,
      [
        {
          value: {
            sourcePersonId: 'person-source',
            fingerprint: 'sha256:preview',
          },
          valid: true,
        },
        { value: { sourcePersonId: 'person-source' }, valid: false },
      ],
    );
    expectSchemaParity('PersonUnmergeRequest', PersonUnmergeRequestSchema, [
      {
        value: { auditId: 'audit-1', fingerprint: 'sha256:preview' },
        valid: true,
      },
      { value: { auditId: 'audit-1' }, valid: false },
    ]);
    expect(
      AddPersonAliasRequestSchema.parse({
        appId: 'app-one',
        provider: 'slack',
        externalUserId: 'U1',
        evidenceType: 'provider_user',
      }).appId,
    ).toBe('app-one');
    expect(
      PersonMergeRequestSchema.parse({
        appId: 'app-one',
        sourcePersonId: 'person-source',
      }).appId,
    ).toBe('app-one');
  });

  it('keeps People response schemas aligned with nullability, status, and merge contracts', () => {
    expectSchemaParity('PersonAlias', PersonAliasResponseSchema, [
      ...['verified', 'unverified', 'retired'].map((verificationStatus) => ({
        value: { ...personAlias, verificationStatus },
        valid: true,
      })),
      {
        value: { ...personAlias, verificationStatus: 'rejected' },
        valid: false,
      },
    ]);
    expectSchemaParity('Person', PersonResponseSchema, [
      {
        value: {
          personId: 'person-1',
          appId: 'app-one',
          kind: 'human',
          displayName: null,
          status: 'archived',
          aliases: [personAlias],
          memoryCounts: {
            personal: 5,
            active: 2,
            archived: 1,
            superseded: 1,
            deleted: 1,
          },
          aliasCounts: { verified: 1, unverified: 0, retired: 0 },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
        valid: true,
      },
      {
        value: {
          personId: 'person-1',
          appId: 'app-one',
          kind: 'human',
          status: 'merged',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
        valid: false,
      },
    ]);
    expectSchemaParity('PeopleListResponse', PeopleListResponseSchema, [
      { value: { people: [], nextCursor: null }, valid: true },
      { value: { people: [], nextCursor: 'cursor' }, valid: true },
      { value: { people: [] }, valid: false },
    ]);
    expectSchemaParity(
      'IdentityResolveResponse',
      IdentityResolveResponseSchema,
      [
        {
          value: {
            status: 'resolved',
            personId: 'person-1',
            memoryHydrationEligible: true,
            matchedAlias: {
              ...personAlias,
              verificationStatus: 'unverified',
            },
            verificationStatus: 'unverified',
          },
          valid: true,
        },
        {
          value: {
            status: 'created',
            personId: 'person-1',
            memoryHydrationEligible: true,
            createdAlias: personAlias,
            verificationStatus: 'verified',
          },
          valid: true,
        },
        {
          value: {
            status: 'unresolved',
            personId: null,
            memoryHydrationEligible: false,
          },
          valid: true,
        },
        {
          value: {
            status: 'retired_alias',
            personId: null,
            memoryHydrationEligible: false,
          },
          valid: false,
        },
        {
          value: {
            status: 'unresolved',
            memoryHydrationEligible: false,
          },
          valid: false,
        },
      ],
    );
    expectSchemaParity(
      'PersonMergePreviewResponse',
      PersonMergePreviewResponseSchema,
      [
        { value: personMergePreview, valid: true },
        {
          value: { ...personMergePreview, summary: 'Merge completed.' },
          valid: false,
        },
      ],
    );
    expectSchemaParity(
      'PersonMergeApplyResponse',
      PersonMergeApplyResponseSchema,
      [
        {
          value: {
            ...personMergePreview,
            summary:
              'Person merge completed. Personal memory and aliases now belong to the target person.',
            idempotencyKey: 'merge-1',
            auditId: 'audit-1',
            applied: true,
          },
          valid: true,
        },
        {
          value: {
            ...personMergePreview,
            summary:
              'Person merge completed. Personal memory and aliases now belong to the target person.',
            auditId: 'audit-1',
            applied: true,
          },
          valid: false,
        },
      ],
    );
    expectSchemaParity('PersonUnmergeResponse', PersonUnmergeResponseSchema, [
      {
        value: {
          summary:
            'Person unmerge completed. The archived person and merge-owned data were restored.',
          auditId: 'audit-1',
          sourcePersonId: 'person-source',
          targetPersonId: 'person-target',
          restoredPerson: {
            personId: 'person-source',
            appId: 'app-one',
            kind: 'human',
            status: 'active',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
          aliasesRestored: [personAlias],
          memoryRowsRestored: 2,
          unmergedAt: '2026-01-02T00:00:00.000Z',
        },
        valid: true,
      },
      {
        value: {
          auditId: 'audit-1',
          sourcePersonId: 'person-source',
          targetPersonId: 'person-target',
        },
        valid: false,
      },
    ]);
  });

  it('documents People operation schemas and app scope inputs', () => {
    const spec = getGantryOpenApiDocument();

    expect(spec.paths['/v1/identity/resolve']?.post).toMatchObject({
      requestBody: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/IdentityResolveRequest' },
          },
        },
      },
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/IdentityResolveResponse' },
            },
          },
        },
      },
    });
    expect(spec.paths['/v1/people']?.get.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'appId', in: 'query' }),
        expect.objectContaining({
          name: 'limit',
          in: 'query',
          schema: expect.objectContaining({ maximum: 200, default: 50 }),
        }),
        expect.objectContaining({ name: 'cursor', in: 'query' }),
      ]),
    );
    expect(
      spec.paths['/v1/people/{personId}/aliases/{aliasId}']?.delete.parameters,
    ).toContainEqual(expect.objectContaining({ name: 'appId', in: 'query' }));
    expect(spec.paths['/v1/people/{personId}']?.get.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'personId', in: 'path' }),
        expect.objectContaining({ name: 'appId', in: 'query' }),
      ]),
    );
    expect(spec.paths['/v1/people/{personId}/merge']?.post).toMatchObject({
      requestBody: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/PersonMergeApplyRequest' },
          },
        },
      },
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/PersonMergeApplyResponse',
              },
            },
          },
        },
      },
    });
    expect(spec.paths['/v1/people/{personId}/unmerge']?.post).toMatchObject({
      requestBody: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/PersonUnmergeRequest' },
          },
        },
      },
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PersonUnmergeResponse' },
            },
          },
        },
      },
    });
  });

  it('serves the unified status read model from the system route', async () => {
    const settings = createDefaultRuntimeSettings();
    settings.providers.telegram = { enabled: true };
    settings.providerAccounts.telegram_default = {
      agentId: 'main_agent',
      provider: 'telegram',
      label: 'Telegram',
      runtimeSecretRefs: { bot_token: 'TELEGRAM_BOT_TOKEN' },
    };
    settings.agents.main_agent = {
      name: 'Default Agent',
      folder: 'main_agent',
      model: 'opus',
      bindings: {},
      sources: { skills: [], mcpServers: [], tools: [] },
      capabilities: [{ id: 'browser.use', version: 'builtin' }],
    };
    settings.conversations.main_dm = {
      providerAccount: 'telegram_default',
      externalId: '123',
      kind: 'dm',
      displayName: 'Main DM',
      senderPolicy: { allow: '*', mode: 'trigger' },
      controlApprovers: ['123'],
    };
    settings.bindings.main_binding = {
      agent: 'main_agent',
      conversation: 'main_dm',
      trigger: '@Default Agent',
      addedAt: '2026-01-01T00:00:00.000Z',
      requiresTrigger: false,
      memoryScope: 'conversation',
    };
    const ctx = {
      ...mockContext(),
      keys: [
        {
          kid: 'test',
          tokenHash: createHash('sha256').update('test-token').digest(),
          scopes: new Set(['agents:admin' as const]),
          appId: 'default',
        },
      ],
      getRuntimeSettings: () => settings,
      getInternalRuntimeSettings: () => settings,
      getActiveModelCredentialProviderIds: async () =>
        requiredModelCredentialProviders(settings),
    };
    const req = request('GET', { authorization: 'Bearer test-token' });
    const res = responseRecorder();

    await expect(handleSystemRoutes(req, res, ctx, '/v1/status')).resolves.toBe(
      true,
    );

    expect(JSON.parse(res.body)).toMatchObject({
      title: 'Gantry',
      runtime: 'Ready',
      workspaceKey: 'default',
      agents: { ready: 1, total: 1 },
      conversations: { ready: 1, total: 1 },
      jobs: { ready: 0, needsAction: 0, blocked: 0 },
      access: { approved: 1, needsApproval: 0 },
      memory: 'Ready',
      providers: { ready: 1, needsConnection: 0, blocked: 0 },
      nextAction: { kind: 'none', label: 'none' },
    });
  });

  it('computes status model readiness from internal settings, not redacted settings', async () => {
    const settings = createDefaultRuntimeSettings();
    settings.providers.telegram = { enabled: true };
    settings.providerAccounts.telegram_default = {
      agentId: 'main_agent',
      provider: 'telegram',
      label: 'Telegram',
      runtimeSecretRefs: { bot_token: 'TELEGRAM_BOT_TOKEN' },
    };
    settings.conversations.main_dm = {
      providerAccount: 'telegram_default',
      externalId: '123',
      kind: 'dm',
      displayName: 'Main DM',
      senderPolicy: { allow: '*', mode: 'trigger' },
      controlApprovers: ['123'],
    };
    settings.bindings.main_binding = {
      agent: 'main_agent',
      conversation: 'main_dm',
      trigger: '@Gantry',
      addedAt: '2026-01-01T00:00:00.000Z',
      requiresTrigger: false,
      memoryScope: 'conversation',
    };
    settings.memory.embeddings.enabled = true;
    settings.memory.embeddings.provider = 'openai';
    const publicSettings = structuredClone(settings) as ReturnType<
      ControlRouteContext['getRuntimeSettings']
    >;
    delete (publicSettings.memory as { llm?: unknown }).llm;
    delete (publicSettings.memory as { embeddings?: unknown }).embeddings;
    const ctx = {
      ...mockContext(),
      keys: [
        {
          kid: 'test',
          tokenHash: createHash('sha256').update('test-token').digest(),
          scopes: new Set(['agents:admin' as const]),
          appId: 'default',
        },
      ],
      getRuntimeSettings: () => publicSettings,
      getInternalRuntimeSettings: () => settings,
      getActiveModelCredentialProviderIds: async () => ['anthropic'],
    };
    const req = request('GET', { authorization: 'Bearer test-token' });
    const res = responseRecorder();

    await expect(handleSystemRoutes(req, res, ctx, '/v1/status')).resolves.toBe(
      true,
    );

    expect(JSON.parse(res.body)).toMatchObject({
      nextAction: { kind: 'missing_model_credential' },
    });
  });

  it('rejects sessions-only keys for unified status', async () => {
    const ctx = {
      ...mockContext(),
      keys: [
        {
          kid: 'test',
          tokenHash: createHash('sha256').update('test-token').digest(),
          scopes: new Set(['sessions:read' as const]),
          appId: 'default',
        },
      ],
    };
    const req = request('GET', { authorization: 'Bearer test-token' });
    const res = responseRecorder();

    await expect(handleSystemRoutes(req, res, ctx, '/v1/status')).resolves.toBe(
      true,
    );

    expect(res.statusCode).toBe(403);
    expect(res.body).toContain('agents:admin');
  });

  it('documents paths and methods that the runtime router recognizes', async () => {
    for (const route of documentedRoutes()) {
      const [method, pathname] = route.split(' ');
      await expect(
        isRecognizedByRuntime(method, samplePath(pathname)),
        route,
      ).resolves.toBe(true);
    }
  });

  it('documents the control API with security scopes and stable operation ids', () => {
    const spec = getGantryOpenApiDocument();
    for (const route of expectedOnboardingRoutes) {
      const [method, pathname] = route.split(' ');
      const operation = spec.paths[pathname]?.[method.toLowerCase()];
      expect(operation, route).toMatchObject({
        security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
        'x-gantry-browser-auth': {
          session: 'cookie',
          role: 'administrator',
          bearer: 'rejected',
          cacheControl: 'no-store',
          ...(method === 'POST'
            ? {
                origin: 'canonical',
                csrf: 'synchronizer',
                recentReauthentication: 'required in local and hosted modes',
                expiredReauthentication:
                  'never replay the mutation automatically',
              }
            : {}),
        },
      });
    }

    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toBe('Gantry Control API');
    expect(spec.paths['/v1/status']?.get).toMatchObject({
      operationId: 'getStatus',
      'x-gantry-required-scopes': ['agents:admin'],
    });
    expect(spec.paths['/v1/usage']?.get).toMatchObject({
      operationId: 'queryUsage',
      'x-gantry-required-scopes': ['usage:read'],
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UsageQueryResponse' },
            },
          },
        },
      },
    });
    expect(spec.paths['/v1/usage']?.get.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'from', required: true }),
        expect.objectContaining({ name: 'to', required: true }),
        expect.objectContaining({
          name: 'group_by',
          schema: expect.objectContaining({
            enum: ['agent', 'api_key', 'model', 'day'],
          }),
        }),
      ]),
    );
    expect(spec.paths['/v1/sessions/{sessionId}/messages']?.post).toMatchObject(
      {
        operationId: 'sendSessionMessage',
        'x-gantry-required-scopes': ['sessions:write'],
      },
    );
    expect(spec.paths['/llm/v1/messages']?.post).toMatchObject({
      operationId: 'invokeLlmMessages',
      'x-gantry-required-scopes': ['llm:invoke'],
      requestBody: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/LlmMessagesRequest' },
          },
        },
      },
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/LlmMessagesResponse' },
            },
          },
        },
      },
    });
    expect(spec.paths['/llm/v1/messages']?.post.description).toContain(
      'Rejects provider-side server tools',
    );
    expect(spec.paths['/llm/v1/messages/count_tokens']?.post).toMatchObject({
      operationId: 'invokeLlmMessagesCountTokens',
      'x-gantry-required-scopes': ['llm:invoke'],
      requestBody: {
        content: {
          'application/json': {
            schema: {
              $ref: '#/components/schemas/LlmMessagesCountTokensRequest',
            },
          },
        },
      },
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/LlmMessagesCountTokensResponse',
              },
            },
          },
        },
      },
    });
    expect(spec.components.schemas.LlmMessagesCountTokensRequest).toMatchObject(
      {
        required: ['model', 'messages'],
        properties: { model: { type: 'string' }, messages: { type: 'array' } },
      },
    );
    expect(
      spec.components.schemas.LlmMessagesCountTokensResponse,
    ).toMatchObject({
      required: ['input_tokens'],
      properties: { input_tokens: { type: 'integer', minimum: 0 } },
    });
    expect(spec.paths['/llm/v1/chat/completions']?.post.description).toContain(
      'Rejects hosted provider tools',
    );
    expect(spec.paths['/llm/v1/chat/completions']?.post).toMatchObject({
      requestBody: {
        content: {
          'application/json': {
            schema: {
              $ref: '#/components/schemas/LlmChatCompletionsRequest',
            },
          },
        },
      },
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/LlmChatCompletionsResponse',
              },
            },
          },
        },
      },
    });
    expect(spec.components.schemas.LlmMessagesRequest).toMatchObject({
      required: ['model', 'messages', 'max_tokens'],
      additionalProperties: false,
      properties: {
        max_tokens: { type: 'integer', minimum: 1 },
        stream: { type: 'boolean' },
      },
    });
    expect(spec.components.schemas.LlmChatCompletionsRequest).toMatchObject({
      required: ['model', 'messages'],
      additionalProperties: false,
      properties: {
        max_tokens: { type: 'integer', minimum: 1 },
        max_completion_tokens: { type: 'integer', minimum: 1 },
        stream: { type: 'boolean' },
      },
    });
    expect(
      spec.paths['/v1/sessions/{sessionId}/messages']?.post.requestBody.content[
        'application/json'
      ].schema,
    ).toEqual({ $ref: '#/components/schemas/SendSessionMessageRequest' });
    expect(spec.components.schemas.SessionDetails).toMatchObject({
      required: ['session', 'providerSession'],
      additionalProperties: false,
      properties: {
        session: {
          required: ['id', 'appId', 'agentId', 'status', 'createdAt', 'updatedAt'], // prettier-ignore
          additionalProperties: false,
        },
        providerSession: { oneOf: expect.any(Array) },
      },
    });
    const responseModes = ['sse', 'webhook', 'both', 'none'];
    expect(
      spec.components.schemas.SessionEnsureRequest.properties.responseMode,
    ).toEqual({ type: 'string', enum: responseModes });
    expect(
      spec.components.schemas.SendSessionMessageRequest.properties.responseMode,
    ).toEqual({ type: 'string', enum: responseModes });
    expect(spec.paths['/v1/webhooks']?.post.requestBody).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/WebhookCreateRequest' },
        },
      },
    });
    expect(
      spec.paths['/v1/webhooks/{webhookId}']?.patch.requestBody,
    ).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/WebhookUpdateRequest' },
        },
      },
    });
    expect(spec.components.schemas.Webhook).toMatchObject({
      required: expect.arrayContaining([
        'eventTypes',
        'agentId',
        'sessionId',
        'jobId',
      ]),
      properties: {
        eventTypes: {
          type: ['array', 'null'],
          minItems: 1,
          uniqueItems: true,
        },
        agentId: { type: ['string', 'null'] },
        sessionId: { type: ['string', 'null'] },
        jobId: { type: ['string', 'null'] },
      },
    });
    expect(spec.components.schemas.SessionMessage).toMatchObject({
      required: [
        'id',
        'appId',
        'conversationId',
        'direction',
        'trust',
        'createdAt',
        'parts',
        'attachments',
      ],
      additionalProperties: false,
      properties: {
        id: { type: 'string' },
        direction: {
          enum: ['inbound', 'outbound', 'system', 'tool'],
        },
        parts: { type: 'array' },
        attachments: { type: 'array' },
      },
    });
    expect(
      spec.components.schemas.SessionMessage.properties,
    ).not.toHaveProperty('messageId');
    expect(
      spec.paths['/v1/sessions/{sessionId}/events']?.get.responses['200']
        .content['application/json'].schema,
    ).toEqual({
      $ref: '#/components/schemas/SessionRuntimeEventListResponse',
    });
    expect(spec.components.schemas.SessionRuntimeEvent).toMatchObject({
      required: expect.arrayContaining([
        'eventId',
        'eventType',
        'sessionId',
        'threadId',
        'correlationId',
        'createdAt',
        'payload',
      ]),
      properties: {
        sessionId: { type: ['string', 'null'] },
        threadId: { type: ['string', 'null'] },
        correlationId: { type: ['string', 'null'] },
      },
    });
    expect(
      spec.paths['/v1/sessions/{sessionId}/wait']?.get.responses['200'].content[
        'application/json'
      ].schema,
    ).toEqual({ $ref: '#/components/schemas/SessionWaitEventResponse' });
    expect(
      spec.components.schemas.SendSessionMessageRequest.properties
        .response_schema,
    ).toMatchObject({
      type: 'object',
      description: expect.stringContaining('structured output'),
    });
    expect(
      spec.components.schemas.SendSessionMessageRequest.properties,
    ).toMatchObject({
      effort: { enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
      thinking: { oneOf: expect.any(Array) },
      max_output_tokens: { type: 'integer', minimum: 1 },
    });
    expect(
      spec.paths['/v1/sessions/{sessionId}/wait']?.get.parameters,
    ).toContainEqual(
      expect.objectContaining({
        name: 'timeoutMs',
        schema: { type: 'integer', minimum: 1000, maximum: 300000 },
      }),
    );
    expect(spec.components.schemas.HealthResponse).toMatchObject({
      required: ['status', 'processRole', 'transport', 'features'],
      properties: {
        processRole: {
          type: 'string',
          enum: ['all', 'control', 'live-worker', 'job-worker'],
        },
      },
    });
    expect(spec.components.schemas.MemoryDreamingTriggerRequest).toMatchObject({
      additionalProperties: false,
      properties: {
        subjectType: {
          enum: ['user', 'group', 'channel', 'common'],
        },
        phase: { enum: ['light', 'rem', 'deep', 'all'] },
        dryRun: { type: 'boolean' },
        timeoutMs: { type: 'number', minimum: 0 },
        deadlineAtMs: { type: 'number', minimum: 0 },
      },
    });
    expect(spec.paths['/v1/memory']?.get.parameters).toContainEqual(
      expect.objectContaining({
        name: 'includeCommon',
        schema: { type: 'boolean', default: true },
      }),
    );
    expect(
      spec.paths['/v1/jobs']?.post.responses['201'].content['application/json']
        .schema,
    ).toEqual({ $ref: '#/components/schemas/JobCreateResponse' });
    expect(spec.components.schemas.JobCreateRequest).toMatchObject({
      required: ['name', 'prompt', 'executionContext'],
    });
    expect(spec.components.schemas.Job.properties.setup).toMatchObject({
      required: expect.arrayContaining(['deliveryNotice']),
      properties: {
        deliveryNotice: {
          oneOf: [
            expect.objectContaining({
              required: ['outcome', 'attempt', 'text'],
              properties: expect.objectContaining({
                outcome: {
                  type: 'string',
                  enum: [
                    'delivered',
                    'ambiguous',
                    'exhausted',
                    'cancelled',
                    'expired',
                  ],
                },
              }),
            }),
            { type: 'null' },
          ],
        },
      },
    });
    expect(spec.components.schemas.Model).toMatchObject({
      properties: expect.objectContaining({
        responseFamily: { type: 'string' },
        executionRoutes: expect.objectContaining({ type: 'array' }),
        credentialProfileRef: { type: 'string' },
        modelRoute: expect.objectContaining({
          type: 'object',
          properties: expect.objectContaining({
            id: expect.objectContaining({
              type: 'string',
              enum: expect.arrayContaining([
                'anthropic',
                'openrouter',
                'openai',
              ]),
            }),
            label: { type: 'string' },
            metadata: expect.objectContaining({
              type: 'object',
              required: ['providerModelId'],
              additionalProperties: false,
            }),
          }),
        }),
        capabilities: expect.objectContaining({ type: 'object' }),
        supportedWorkloads: expect.any(Object),
        cacheMode: { type: 'string' },
        cacheTokenFields: expect.any(Object),
        cacheSupport: expect.objectContaining({ type: 'object' }),
      }),
    });
    expect(
      spec.paths['/v1/models/defaults']?.patch.requestBody.content[
        'application/json'
      ].schema,
    ).toEqual({ $ref: '#/components/schemas/ModelDefaultsPatchRequest' });
    expect(
      spec.paths['/v1/credentials/models/{providerId}']?.patch.requestBody
        .content['application/json'].schema,
    ).toEqual({ $ref: '#/components/schemas/ModelCredentialPatchRequest' });
    expect(
      spec.paths['/v1/credentials/models']?.get['x-gantry-required-scopes'],
    ).toEqual(['credentials:read']);
    expect(
      spec.paths['/v1/credentials/models/{providerId}']?.put.parameters,
    ).toEqual([
      expect.objectContaining({
        name: 'providerId',
        in: 'path',
        required: true,
      }),
    ]);
    expect(
      spec.paths['/v1/credentials/models/{providerId}']?.patch.parameters,
    ).toEqual([
      expect.objectContaining({
        name: 'providerId',
        in: 'path',
        required: true,
      }),
    ]);
    expect(
      spec.paths['/v1/credentials/models/{providerId}']?.delete,
    ).toMatchObject({
      operationId: 'disableModelCredential',
      'x-gantry-required-scopes': ['credentials:admin'],
      parameters: [
        expect.objectContaining({
          name: 'providerId',
          in: 'path',
          required: true,
        }),
      ],
    });
    expect(
      spec.components.schemas.ModelCredentialStatus.properties,
    ).toMatchObject({
      authMode: { type: ['string', 'null'], example: 'api_key' },
      credentialModes: expect.objectContaining({ type: 'array' }),
    });
    expect(
      spec.components.schemas.ModelCredentialStatus.properties.credentialModes
        .items.properties.fields.items.properties.multiline,
    ).toEqual({ type: 'boolean' });
    expect(
      spec.components.schemas.ModelCredentialWriteRequest.properties,
    ).toHaveProperty('authMode');
    expect(
      spec.components.schemas.ModelCredentialPatchRequest.properties,
    ).not.toHaveProperty('authMode');
    expect(
      spec.components.schemas.ModelDefaultsPatchRequest.properties,
    ).not.toHaveProperty('providerPreset');
    expect(
      spec.components.schemas.ModelDefaultsPatchRequest.properties.memory,
    ).toMatchObject({
      oneOf: [
        { type: 'string', enum: ['reset', 'provider-managed'] },
        { type: 'null' },
      ],
    });
    expect(spec.paths['/v1/models/preview']?.post).toMatchObject({
      'x-gantry-required-scopes': ['sessions:read', 'jobs:read'],
    });
    const harnessEnum = ['auto', 'anthropic_sdk', 'deepagents'];
    expect(spec.components.schemas.Agent.required).toContain('agentHarness');
    expect(spec.components.schemas.Agent.properties.agentHarness).toMatchObject(
      {
        type: 'string',
        enum: harnessEnum,
      },
    );
    expect(
      spec.components.schemas.AgentUpdateRequest.properties.agentHarness,
    ).toMatchObject({ type: 'string', enum: harnessEnum });
    expect(
      spec.components.schemas.ModelPreviewRequest.properties.target.enum,
    ).toContain('agent');
    expect(
      spec.components.schemas.ModelPreviewResponse.properties,
    ).toMatchObject({
      agentHarness: { type: 'string', enum: harnessEnum },
      credentialProfile: { type: 'string' },
      executionProviderId: { type: 'string' },
      incompatible: { type: 'string' },
    });
    expect(
      spec.paths['/v1/guided-actions/execute']?.post.description,
    ).toContain('resume_job execution also requires jobs:write');
    expect(
      spec.paths['/v1/capabilities']?.get.responses['200'].content[
        'application/json'
      ].schema,
    ).toEqual({ $ref: '#/components/schemas/CapabilityListResponse' });
    expect(
      spec.paths['/v1/capabilities/{capabilityId}']?.get.responses['200']
        .content['application/json'].schema,
    ).toEqual({ $ref: '#/components/schemas/CapabilityManifest' });
    expect(spec.components.schemas.AgentSources.properties.tools.items).toEqual(
      { $ref: '#/components/schemas/AgentToolSourceSelection' },
    );
    expect(
      spec.components.schemas.AgentSourceSelection.properties,
    ).toMatchObject({
      name: { type: 'string' },
      id: { type: 'string' },
    });
    expect(
      spec.components.schemas.AgentSourceSelection.properties,
    ).not.toHaveProperty('kind');
    expect(
      spec.components.schemas.AgentAdminSummaryResponse.properties,
    ).toEqual(
      expect.objectContaining({
        capabilities: { $ref: '#/components/schemas/AgentAccessResponse' },
      }),
    );
    expect(spec.components.schemas).not.toHaveProperty(
      'AgentCapabilitiesRequest',
    );
    expect(spec.components.schemas).not.toHaveProperty(
      'AgentCapabilitiesResponse',
    );
    expect(
      spec.components.schemas.JobCreateRequest.properties.accessRequirements
        .items.properties.target.oneOf[1].properties.implementation.properties,
    ).toMatchObject({
      executableVersion: { type: 'string' },
      executableHash: { type: 'string' },
    });
    expect(
      spec.paths['/v1/agents']?.post.requestBody.content['application/json']
        .schema,
    ).toEqual({ $ref: '#/components/schemas/AgentCreateRequest' });
    const createAgentRequest = spec.components.schemas.AgentCreateRequest;
    const updateAgentRequest = spec.components.schemas.AgentUpdateRequest;
    expect(createAgentRequest).toMatchObject({
      required: ['appId', 'name'],
      additionalProperties: false,
    });
    expect(Object.keys(createAgentRequest.properties).sort()).toEqual([
      'agentHarness',
      'appId',
      'name',
    ]);
    expect(updateAgentRequest).toMatchObject({
      additionalProperties: false,
    });
    expect(Object.keys(updateAgentRequest.properties).sort()).toEqual([
      'agentHarness',
      'name',
      'status',
    ]);
    expect(createAgentRequest.properties).not.toHaveProperty('agentEngine');
    expect(updateAgentRequest.properties).not.toHaveProperty('agentEngine');
    expect(spec.paths['/v1/agents/{agentId}/delegates']?.get).toMatchObject({
      operationId: 'getAgentDelegates',
      'x-gantry-required-scopes': ['agents:admin'],
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/AgentDelegatesResponse' },
            },
          },
        },
      },
    });
    expect(spec.paths['/v1/agents/{agentId}/delegates']?.put).toMatchObject({
      operationId: 'replaceAgentDelegates',
      'x-gantry-required-scopes': ['agents:admin'],
      requestBody: {
        content: {
          'application/json': {
            schema: {
              $ref: '#/components/schemas/ReplaceAgentDelegatesRequest',
            },
          },
        },
      },
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/SettingsRevisionResponse' },
            },
          },
        },
        '409': { $ref: '#/components/responses/Conflict' },
      },
    });
    expect(spec.components.schemas.ReplaceAgentDelegatesRequest).toMatchObject({
      required: ['delegates'],
      additionalProperties: false,
      properties: {
        delegates: {
          type: 'array',
          maxItems: 100,
          items: { type: 'string', minLength: 1, maxLength: 160 },
        },
        expectedRevision: { type: 'integer', minimum: 0 },
      },
    });
    expect(spec.components.schemas.AgentDelegatesResponse).toMatchObject({
      required: ['agentId', 'revision', 'delegates', 'resolved'],
      additionalProperties: false,
      properties: {
        resolved: {
          items: { $ref: '#/components/schemas/AgentDelegateResolved' },
        },
      },
    });
    expect(spec.components.schemas.AgentDelegateResolved).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining([
        'agentId',
        'toolName',
        'displayName',
        'persona',
      ]),
    });
    expect(
      spec.paths['/v1/provider-accounts']?.post.requestBody.content[
        'application/json'
      ].schema,
    ).toEqual({ $ref: '#/components/schemas/ProviderAccountRequest' });
    expect(
      spec.paths['/v1/provider-accounts/{providerAccountId}']?.patch.requestBody
        .content['application/json'].schema,
    ).toEqual({ $ref: '#/components/schemas/ProviderAccountUpdateRequest' });
    expect(
      spec.components.schemas.ProviderAccountUpdateRequest,
    ).not.toHaveProperty('required');
    expect(
      Object.keys(
        spec.components.schemas.ProviderAccountUpdateRequest.properties,
      ).sort(),
    ).toEqual([
      'config',
      'enabled',
      'externalRef',
      'label',
      'metadata',
      'runtimeSecretRefs',
      'status',
    ]);
    expect(spec.components.schemas.ProviderAccount.required).not.toContain(
      'enabled',
    );
    expect(
      spec.components.schemas.ProviderAccount.properties,
    ).not.toHaveProperty('enabled');
    expect(spec.paths['/v1/ingresses/{ingressId}/invoke']?.post.security).toBe(
      undefined,
    );
    expect(
      spec.components.schemas.ExternalIngressConversationMessageTarget
        .properties.kind.enum,
    ).toEqual(['conversation_message']);

    expect(spec.components.schemas.GuidedActionType.enum).toContain(
      'resume_job',
    );
    expect(spec.components.schemas.GuidedActionType.enum).toContain(
      'add_conversation_install',
    );
    expect(spec.components.schemas.GuidedActionType.enum).not.toContain(
      'fix_blocked_job',
    );
    expect(
      spec.components.schemas.GuidedActionRequest.properties,
    ).toHaveProperty('params');

    const operationIds = Object.values(spec.paths).flatMap((pathItem) =>
      Object.values(pathItem).map((operation) => operation.operationId),
    );
    expect(operationIds).toContain('listProviderAccounts');
    expect(operationIds).toContain('connectMcpServer');
    expect(new Set(operationIds).size).toBe(operationIds.length);
  });

  it('serves the OpenAPI JSON without requiring control API auth', async () => {
    const res = responseRecorder();

    const handled = await handleOpenApiRoutes(
      request('GET'),
      res,
      '/openapi.json',
    );

    expect(handled).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/json');
    const spec = JSON.parse(res.body);
    expect(spec.paths['/v1/jobs/{jobId}/trigger'].post.operationId).toBe(
      'triggerJob',
    );
  });

  it('returns gone for the removed capability-catalog route', async () => {
    const res = responseRecorder();

    const handled = await handleCapabilityCatalogRoutes(
      request('GET'),
      res,
      mockContext(),
      '/v1/capability-catalog',
    );

    expect(handled).toBe(true);
    expect(res.statusCode).toBe(410);
    expect(JSON.parse(res.body)).toMatchObject({
      error: {
        code: 'GONE',
      },
    });
  });

  it('serves Swagger UI for interactive API exploration', async () => {
    const res = responseRecorder();

    const handled = await handleOpenApiRoutes(request('GET'), res, '/docs');

    expect(handled).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('SwaggerUIBundle');
    expect(res.body).toContain('/openapi.json');
  });
});
