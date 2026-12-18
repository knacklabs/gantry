import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { inspect } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hashAuthToken } from '@core/shared/auth-tokens.js';
import { listModelCatalogEntries } from '@core/shared/model-catalog.js';
import { resolveOnboardingModelChoice } from '@core/application/onboarding/model-choice.js';
import { stableSha256Json } from '@core/shared/stable-hash.js';
import { onboardingRequestHash } from '@core/application/onboarding/operations.js';
import { ApplicationError } from '@core/application/common/application-error.js';
import { OnboardingAssignmentService } from '@core/application/onboarding/assignment-service.js';
import { OnboardingSetupService } from '@core/application/onboarding/setup-service.js';
import { logger } from '@core/infrastructure/logging/logger.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
} from '@core/config/settings/runtime-settings.js';
import { settingsToRevisionDocument } from '@core/config/settings/settings-revision-document.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import { handleBrowserOnboardingRoutes } from '@core/control/server/routes/browser-onboarding.js';

const people = vi.hoisted(() => ({ getPerson: vi.fn() }));
const auth = vi.hoisted(() => ({ getActiveSession: vi.fn() }));
const setupRepository = vi.hoisted(() => ({ getByAppId: vi.fn() }));
const verificationRepository = vi.hoisted(() => ({ latest: vi.fn() }));
const setupStore = vi.hoisted(() => ({ create: vi.fn() }));
const operationRepository = vi.hoisted(() => ({ get: vi.fn() }));
const storage = vi.hoisted(() => ({
  service: { db: {} },
  runtimeEvents: { publish: vi.fn() },
  repositories: {
    agents: { getAgent: vi.fn() },
    agentConfigs: { getConfigVersion: vi.fn() },
    providerAccounts: {
      getProviderAccount: vi.fn(),
      getConversationInstall: vi.fn(),
      listConversationInstalls: vi.fn(async () => []),
    },
    conversations: {
      getConversation: vi.fn(),
      getConversationByExternalRef: vi.fn(),
      listConversationApprovers: vi.fn(),
    },
    settingsRevisions: { getLatestSettingsRevision: vi.fn() },
    modelCredentials: {
      getModelCredential: vi.fn(),
      listModelCredentials: vi.fn(),
      upsertModelCredential: vi.fn(),
    },
  },
}));
const assignmentStore = vi.hoisted(() => ({ save: vi.fn() }));
const membership = vi.hoisted(() => ({
  listConversationMemberIds: vi.fn(),
  describeMembers: vi.fn(),
}));
vi.mock(
  '@core/channels/conversation-membership-validation.js',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    RuntimeSecretConversationMembershipValidator: class {
      listConversationMemberIds = membership.listConversationMemberIds;
      describeMembers = membership.describeMembers;
    },
  }),
);

const checkMembership = vi.hoisted(() => vi.fn());
vi.mock(
  '@core/channels/control-provider-catalog.js',
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import('@core/channels/control-provider-catalog.js')
      >();
    return {
      ...original,
      RuntimeSecretConversationDiscovery: class {
        checkMembership = checkMembership;
      },
    };
  },
);

const preflight = vi.hoisted(() => vi.fn());

vi.mock(
  '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js',
  () => ({
    PostgresPersonIdentityRepository: class {
      getPerson = people.getPerson;
    },
  }),
);
vi.mock('@core/adapters/storage/postgres/runtime-store.js', () => ({
  getRuntimeStorage: () => storage,
  resolveRuntimePersonIdentity: vi.fn(),
}));
vi.mock(
  '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js',
  () => ({
    PostgresAuthenticationRepository: class {
      getActiveSession = auth.getActiveSession;
    },
  }),
);
vi.mock(
  '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js',
  () => ({
    PostgresOnboardingSetupRepository: class {
      getByAppId = setupRepository.getByAppId;
    },
  }),
);
vi.mock(
  '@core/adapters/storage/postgres/repositories/onboarding/verification-repository.postgres.js',
  () => ({
    PostgresOnboardingVerificationRepository: class {
      latest = verificationRepository.latest;
    },
  }),
);
vi.mock(
  '@core/adapters/storage/postgres/repositories/onboarding/operation-repository.postgres.js',
  () => ({
    PostgresOnboardingOperationRepository: class {
      get = operationRepository.get;
    },
  }),
);

const ORIGIN = 'https://console.example';
const routes = [
  ['GET', 'status'],
  ['GET', 'models'],
  ['POST', 'setup'],
  ['POST', 'model/check'],
  ['POST', 'slack/connect'],
  ['GET', 'slack/channels'],
  ['POST', 'slack/channels/join'],
  ['POST', 'assignment'],
  ['GET', 'members'],
  ['GET', 'people'],
  ['POST', 'challenge'],
  ['GET', 'verification'],
  ['POST', 'verification/project'],
] as const;
const mutations = routes.filter(([method]) => method === 'POST');
const workspace = vi.hoisted(() => ({
  connect: vi.fn(),
  discover: vi.fn(),
  join: vi.fn(),
}));

function session() {
  return {
    appId: 'app:one',
    userId: 'user:administrator',
    role: 'administrator',
    csrfHash: hashAuthToken('synchronizer-token'),
    reauthenticatedAt: new Date().toISOString(),
  };
}

async function invoke(
  method: string,
  path: string,
  input: {
    mode?: 'local' | 'hosted';
    headers?: Record<string, string | string[] | undefined>;
    body?: unknown;
  } = {},
) {
  const mode = input.mode ?? 'hosted';
  const req = Readable.from([
    JSON.stringify(input.body ?? {}),
  ]) as IncomingMessage;
  req.method = method;
  req.url = `/ui/api/onboarding/${path}`;
  req.headers = {
    cookie: `${mode === 'local' ? 'gantry_session' : '__Host-gantry-session'}=session-token`,
    origin: ORIGIN,
    'x-csrf-token': 'synchronizer-token',
    'idempotency-key': 'browser-request-one',
    ...input.headers,
  };
  let body = '';
  const headers = new Map<string, unknown>();
  const res = {
    statusCode: 0,
    setHeader(name: string, value: unknown) {
      headers.set(name.toLowerCase(), value);
    },
    end(chunk?: unknown) {
      body += chunk === undefined ? '' : String(chunk);
    },
  } as unknown as ServerResponse;
  const handled = await handleBrowserOnboardingRoutes(
    req,
    res,
    {
      preflightModelProvider: preflight,
      createOnboardingWorkspaceService: () => workspace,
      saveOnboardingAssignment: (
        context: Parameters<OnboardingAssignmentService['save']>[0],
        choices: Parameters<OnboardingAssignmentService['save']>[1],
      ) =>
        new OnboardingAssignmentService(assignmentStore).save(context, choices),
      createOnboardingSetup: (
        context: Parameters<OnboardingSetupService['create']>[0],
        choices: Parameters<OnboardingSetupService['create']>[1],
      ) => new OnboardingSetupService(setupStore).create(context, choices),
    } as unknown as ControlRouteContext,
    `/ui/api/onboarding/${path.split('?')[0]}`,
    {
      authentication: { mode, canonicalOrigin: ORIGIN },
    },
  );
  expect(handled).toBe(true);
  expect(headers.get('cache-control')).toBe('no-store');
  return { status: res.statusCode, body: JSON.parse(body) };
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => {});
  }
  auth.getActiveSession.mockResolvedValue(session());
  setupRepository.getByAppId.mockResolvedValue(null);
  verificationRepository.latest.mockResolvedValue(null);
  storage.repositories.modelCredentials.getModelCredential.mockResolvedValue(
    null,
  );
  storage.repositories.modelCredentials.listModelCredentials.mockResolvedValue(
    [],
  );
  storage.repositories.modelCredentials.upsertModelCredential.mockImplementation(
    async (input) => {
      const { payload: _payload, ...metadata } = input;
      return {
        ...metadata,
        id: 'credential:one',
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      };
    },
  );
});

afterEach(() => vi.restoreAllMocks());

function expectLogsToExclude(value: string) {
  const calls = (['debug', 'info', 'warn', 'error', 'fatal'] as const).map(
    (level) => vi.mocked(logger[level]).mock.calls,
  );
  expect(inspect(calls, { depth: null })).not.toContain(value);
}

describe.each(routes)('%s onboarding/%s', (method, path) => {
  it('rejects Bearer credentials even alongside a valid browser session', async () => {
    const result = await invoke(method, path, {
      headers: { authorization: 'Bearer private-control-token' },
    });
    expect(result.status).toBe(403);
    expect(JSON.stringify(result.body)).not.toContain('private-control-token');
  });

  it('requires a browser session', async () => {
    const result = await invoke(method, path, {
      headers: { cookie: undefined },
    });
    expect([401, 403]).toContain(result.status);
  });

  it.each(['viewer', 'operator'])(
    'rejects the %s role before executing the route',
    async (role) => {
      auth.getActiveSession.mockResolvedValue({ ...session(), role });
      expect((await invoke(method, path)).status).toBe(403);
    },
  );
});

describe.each(mutations)('%s onboarding/%s mutation', (method, path) => {
  it.each([undefined, 'https://other.example', 'null'])(
    'requires the canonical Origin (%s)',
    async (origin) => {
      expect((await invoke(method, path, { headers: { origin } })).status).toBe(
        403,
      );
    },
  );

  it.each([
    { csrf: undefined },
    { csrf: 'wrong-token' },
    { csrf: ['synchronizer-token'] },
  ])(
    'requires the session synchronizer CSRF token ($csrf)',
    async ({ csrf }) => {
      expect(
        (await invoke(method, path, { headers: { 'x-csrf-token': csrf } }))
          .status,
      ).toBe(403);
    },
  );

  it.each(['local', 'hosted'] as const)(
    'requires recent reauthentication in %s mode',
    async (mode) => {
      auth.getActiveSession.mockResolvedValue({
        ...session(),
        reauthenticatedAt: '2000-01-01T00:00:00.000Z',
      });
      const result = await invoke(method, path, { mode });
      expect(result.status).toBe(403);
      expect(JSON.stringify(result.body)).toContain(
        'REAUTHENTICATION_REQUIRED',
      );
    },
  );
});

// These cases own HTTP validation; Postgres tests own workspace persistence.
it.each([
  [
    'slack/connect',
    {
      expectedVersion: 1,
      appToken: 'xapp-test',
      botToken: 'xoxb-test',
      extra: true,
    },
  ],
  [
    'slack/channels/join',
    {
      expectedVersion: 0,
      providerAccountId: 'account',
      externalConversationId: 'C12345678',
    },
  ],
] as const)(
  'rejects invalid workspace mutation fields at %s',
  async (path, body) => {
    expect((await invoke('POST', path, { body })).status).toBe(400);
    expect(workspace.connect).not.toHaveBeenCalled();
    expect(workspace.join).not.toHaveBeenCalled();
  },
);

it('decodes one bounded channel query without losing the opaque cursor', async () => {
  workspace.discover.mockResolvedValue({
    items: [
      {
        externalId: 'G12345678',
        title: 'Private team',
        kind: 'channel',
        joined: true,
        isPrivate: true,
      },
    ],
    nextCursor: 'next',
  });
  const result = await invoke(
    'GET',
    'slack/channels?providerAccountId=account%3Aone&cursor=page%2B%2F%3D&limit=2&query=%23eng',
  );
  expect(result.status).toBe(200);
  expect(workspace.discover).toHaveBeenCalledWith({
    appId: 'app:one',
    providerAccountId: 'account:one',
    cursor: 'page+/=',
    query: '#eng',
    limit: 2,
  });
  expect(result.body).toEqual({
    items: [
      {
        id: 'G12345678',
        name: 'Private team',
        kind: 'channel',
        joined: true,
        isPrivate: true,
      },
    ],
    nextCursor: 'next',
  });
  const repeated = await invoke(
    'GET',
    'slack/channels?providerAccountId=account&query=eng&query=ops',
  );
  expect(repeated.status).toBe(400);
});

it.each([
  ['SLACK_WRONG_TOKEN_TYPE', 'bot token'],
  ['SLACK_MISSING_SCOPE', 'channels:join'],
  ['SLACK_TOKEN_REVOKED', 'Reconnect Slack'],
  ['SLACK_UNKNOWN_WORKSPACE', 'Install the Slack app'],
  ['CONVERSATION_DISCOVERY_EMPTY', 'Invite the bot'],
])(
  'returns actionable %s guidance without exposing provider exception text',
  async (code, guidance) => {
    workspace.discover.mockRejectedValue(
      new ApplicationError(code, 'xoxb-secret-provider-error'),
    );
    const result = await invoke(
      'GET',
      'slack/channels?providerAccountId=account',
    );
    expect(result.status).toBe(400);
    expect(result.body.error.code).toBe(code);
    expect(result.body.error.message).toContain(guidance);
    expect(JSON.stringify(result.body)).not.toContain('xoxb-secret');
  },
);

it.each([
  [
    'slack/connect',
    'connect',
    {
      expectedVersion: 1,
      appToken: 'xapp-test',
      botToken: 'xoxb-test',
    },
  ],
  [
    'slack/channels/join',
    'join',
    {
      expectedVersion: 1,
      providerAccountId: 'workspace',
      externalConversationId: 'C12345678',
    },
  ],
] as const)(
  'scopes %s to the session app and saved setup',
  async (path, method, body) => {
    setupRepository.getByAppId.mockResolvedValue({
      id: 'saved-setup',
      appId: 'app:one',
    });
    workspace[method].mockResolvedValue({
      setupId: 'saved-setup',
      setupVersion: 2,
    });
    expect((await invoke('POST', path, { body })).status).toBe(200);
    expect(workspace[method]).toHaveBeenCalledWith(
      {
        appId: 'app:one',
        actorId: 'user:administrator',
        idempotencyKey: 'browser-request-one',
      },
      { ...body, setupId: 'saved-setup' },
    );
    workspace[method].mockClear();
    setupRepository.getByAppId.mockResolvedValue({
      id: 'foreign-setup',
      appId: 'app:other',
    });
    expect((await invoke('POST', path, { body })).status).toBe(404);
    expect(workspace[method]).not.toHaveBeenCalled();
  },
);

it('returns an empty setup without requiring a recent reauthentication for the status read', async () => {
  auth.getActiveSession.mockResolvedValue({
    ...session(),
    reauthenticatedAt: '2000-01-01T00:00:00.000Z',
  });
  const result = await invoke('GET', 'status');
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    setup: null,
    agent: null,
    verification: null,
    step: 'identity',
  });
});

it('provides a credential-free Create manifest URL for the saved employee before connecting a workspace', async () => {
  const employeeName = 'North America Customer Support Lead for Onboarding';
  savedStatusFixture(employeeName);
  const saved = await setupRepository.getByAppId('app:one');
  setupRepository.getByAppId.mockResolvedValue({
    ...saved,
    providerAccountId: null,
    workspaceChoiceFingerprint: null,
    workspaceVersion: null,
  });
  const network = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Status must not call Slack'));
  const result = await invoke('GET', 'status');
  expect(result.status).toBe(200);
  const url = new URL(result.body.slackCreateManifestUrl);
  expect(url.origin).toBe('https://api.slack.com');
  expect(url.pathname).toBe('/apps');
  expect(url.searchParams.get('new_app')).toBe('1');
  const manifest = JSON.parse(url.searchParams.get('manifest_json')!);
  expect(manifest.display_information.name).toBe(
    'North America Customer Support Lead',
  );
  expect(manifest.features.bot_user.display_name).toBe(employeeName);
  expect(manifest.features.agent_view.agent_description).toEqual(
    expect.any(String),
  );
  expect(manifest.oauth_config.scopes.bot).toContain('assistant:write');
  expect(manifest.features.app_home).toMatchObject({
    messages_tab_enabled: true,
    messages_tab_read_only_enabled: false,
  });
  expect(manifest.settings).toMatchObject({
    socket_mode_enabled: true,
    interactivity: { is_enabled: true },
    event_subscriptions: {
      bot_events: expect.arrayContaining([
        'app_mention',
        'message.channels',
        'message.groups',
        'message.im',
        'message.mpim',
        'member_joined_channel',
      ]),
    },
  });
  expect(manifest.oauth_config.scopes.bot).toEqual(
    expect.arrayContaining([
      'channels:join',
      'chat:write',
      'im:history',
      'groups:read',
    ]),
  );
  expect(JSON.stringify(manifest)).not.toMatch(/xoxb-|xapp-|private-value/);
  expect(network).not.toHaveBeenCalled();
});

it('does not expose a thrown storage error or its secret in status responses', async () => {
  setupRepository.getByAppId.mockRejectedValue(
    new Error('raw-upstream-body private-secret-value'),
  );
  const result = await invoke('GET', 'status');
  expect(result.status).toBe(500);
  expect(JSON.stringify(result.body)).not.toContain('raw-upstream-body');
  expect(JSON.stringify(result.body)).not.toContain('private-secret-value');
  expectLogsToExclude('raw-upstream-body');
  expectLogsToExclude('private-secret-value');
});

function savedStatusFixture(employeeName = 'First employee') {
  const settings = createDefaultRuntimeSettings();
  ensureConfiguredAgent(settings, {
    agentId: 'one',
    agentName: employeeName,
  });
  settings.agents.one!.agentHarness = 'auto';
  const checkedChoice = resolveOnboardingModelChoice({
    providerId: 'anthropic',
    authMode: 'api_key',
    modelAlias: 'sonnet',
    agentHarness: 'auto',
  });
  storage.repositories.modelCredentials.getModelCredential.mockResolvedValue({
    appId: 'app:one',
    providerId: 'anthropic',
    authMode: 'api_key',
    status: 'active',
    fingerprint: 'healthy-credential',
  });
  people.getPerson.mockResolvedValue({
    appId: 'app:one',
    personId: 'person:approver',
    status: 'active',
  });
  storage.repositories.conversations.listConversationApprovers.mockResolvedValue(
    [
      {
        appId: 'app:one',
        conversationId: 'conversation:one',
        personId: 'person:approver',
      },
    ],
  );
  setupRepository.getByAppId.mockResolvedValue({
    id: 'setup:one',
    appId: 'app:one',
    agentId: 'agent:one',
    version: 3,
    modelChoiceFingerprint: checkedChoice.fingerprint,
    modelValidationFingerprint: stableSha256Json({
      choice: checkedChoice.fingerprint,
      credential: 'healthy-credential',
    }),
    modelValidationVersion: 1,
    workspaceChoiceFingerprint: 'workspace-choice',
    workspaceVersion: 2,
    providerAccountId: 'account:one',
    assignmentChoiceFingerprint: 'assignment-choice',
    assignmentVersion: 3,
    conversationId: 'conversation:one',
    installationId: 'installation:one',
    installationCreatedByOnboarding: true,
    approverPersonId: 'person:approver',
    completedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    apiKey: 'setup-private-value',
  });
  storage.repositories.agents.getAgent.mockResolvedValue({
    id: 'agent:one',
    appId: 'app:one',
    name: employeeName,
    currentConfigVersionId: 'config:one',
    status: 'active',
    apiKey: 'agent-private-value',
  });
  storage.repositories.agentConfigs.getConfigVersion.mockResolvedValue({
    id: 'config:one',
    appId: 'app:one',
    agentId: 'agent:one',
    modelAliasSnapshot: 'sonnet',
    roleSnapshot: { displayName: 'Support', prompt: 'Help customers.' },
  });
  storage.repositories.settingsRevisions.getLatestSettingsRevision.mockResolvedValue(
    {
      settingsDocument: settingsToRevisionDocument(settings),
    },
  );
  storage.repositories.providerAccounts.getProviderAccount.mockResolvedValue({
    id: 'account:one',
    appId: 'app:one',
    agentId: 'agent:one',
    providerId: 'slack',
    status: 'active',
    label: 'Workspace',
    runtimeSecretRefs: { botToken: 'account-private-value' },
  });
  storage.repositories.conversations.getConversation.mockResolvedValue({
    id: 'conversation:one',
    appId: 'app:one',
    providerAccountId: 'account:one',
    kind: 'channel',
    externalRef: { kind: 'conversation', value: 'CSTATUS' },
    status: 'active',
  });
  storage.repositories.providerAccounts.getConversationInstall.mockResolvedValue(
    {
      id: 'installation:one',
      status: 'active',
      providerAccountId: 'account:one',
      appId: 'app:one',
      agentId: 'agent:one',
      conversationId: 'conversation:one',
    },
  );
  verificationRepository.latest.mockResolvedValue({
    id: 'verification:one',
    setupId: 'setup:one',
    status: 'pending',
    projectionStatus: 'pending',
    setupVersion: 3,
    agentId: 'agent:one',
    providerAccountId: 'account:one',
    conversationId: 'conversation:one',
    expiresAt: '2026-12-03T00:00:00.000Z',
    challengeHash: 'challenge-private-value',
    inboundMessageId: 'private-inbound-message',
  });
}

it('returns only safe setup and referenced record fields in status', async () => {
  savedStatusFixture();
  const result = await invoke('GET', 'status');
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    setup: { id: 'setup:one', version: 3, agentId: 'agent:one' },
    agent: { id: 'agent:one', name: 'First employee', modelAlias: 'sonnet' },
    verification: {
      id: 'verification:one',
      status: 'pending',
      projectionStatus: 'pending',
      expiresAt: '2026-12-03T00:00:00.000Z',
    },
  });
  for (const value of [
    'setup-private-value',
    'agent-private-value',
    'account-private-value',
    'challenge-private-value',
    'private-inbound-message',
  ]) {
    expect(JSON.stringify(result.body)).not.toContain(value);
  }
});

const model = listModelCatalogEntries().find(
  (entry) =>
    entry.modelRoute.id === 'openai' &&
    entry.supportedWorkloads.includes('chat'),
)!;
const modelChoice = {
  providerId: 'openai',
  authMode: 'api_key',
  modelAlias: model.recommendedAlias,
  agentHarness: 'auto',
};

it('offers provider credential fields while keeping aliases locked before a check', async () => {
  const result = await invoke('GET', 'models');
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    aliases: [],
    providers: expect.arrayContaining([
      expect.objectContaining({ id: 'openai', authModes: expect.any(Array) }),
    ]),
  });
});

it.each(['setup', 'model/check'])(
  'rejects unrecognised secret-bearing fields on %s',
  async (path) => {
    const result = await invoke('POST', path, {
      body: { ...modelChoice, unexpectedCredential: 'private-unknown-value' },
    });
    expect(result.status).toBe(400);
    expect(JSON.stringify(result.body)).not.toContain('private-unknown-value');
    expect(preflight).not.toHaveBeenCalled();
  },
);

it('unlocks checked aliases without returning typed credentials or recording them in audit metadata', async () => {
  preflight.mockResolvedValue({
    ok: true,
    status: 'pass',
    message: 'raw-provider-private-value',
  });
  const result = await invoke('POST', 'model/check', {
    body: {
      ...modelChoice,
      credentialPayload: { apiKey: 'typed-private-value' },
    },
  });
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    status: 'pass',
    aliases: expect.arrayContaining([model.recommendedAlias]),
  });
  expect(
    storage.repositories.modelCredentials.upsertModelCredential,
  ).toHaveBeenCalled();
  for (const value of ['typed-private-value', 'raw-provider-private-value']) {
    expect(JSON.stringify(result.body)).not.toContain(value);
    expect(
      JSON.stringify(storage.runtimeEvents.publish.mock.calls),
    ).not.toContain(value);
    expectLogsToExclude(value);
  }
});

it.each(['failure-result', 'thrown-error'])(
  'keeps aliases locked and hides the raw model check %s',
  async (failure) => {
    if (failure === 'thrown-error')
      preflight.mockRejectedValue(new Error('raw-upstream-private-value'));
    else
      preflight.mockResolvedValue({
        ok: false,
        status: 'fail',
        message: 'raw-upstream-private-value',
      });
    const result = await invoke('POST', 'model/check', {
      body: {
        ...modelChoice,
        credentialPayload: { apiKey: 'typed-private-value' },
      },
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ status: 'fail', aliases: [] });
    expect(
      storage.repositories.modelCredentials.upsertModelCredential,
    ).not.toHaveBeenCalled();
    expect(JSON.stringify(result.body)).not.toContain(
      'raw-upstream-private-value',
    );
    expect(JSON.stringify(result.body)).not.toContain('typed-private-value');
    expectLogsToExclude('raw-upstream-private-value');
    expectLogsToExclude('typed-private-value');
  },
);

const setupChoices = {
  ...modelChoice,
  name: 'First employee',
  jobTitle: 'Support',
  rolePrompt: 'Help customers.',
};
const setupReceipt = {
  setupId: 'setup:one',
  setupVersion: 1,
  agentId: 'agent:one',
};

it('does not create an employee setup before its current model configuration passes', async () => {
  const result = await invoke('POST', 'setup', { body: setupChoices });
  expect(result.status).toBe(409);
  expect(result.body.error.code).toBe('MODEL_CHECK_FAILED');
  expect(setupStore.create).not.toHaveBeenCalled();
});

it('saves a checked employee through the atomic setup store and returns its receipt', async () => {
  storage.repositories.modelCredentials.getModelCredential.mockResolvedValue({
    id: 'credential:one',
    appId: 'app:one',
    providerId: 'openai',
    authMode: 'api_key',
    status: 'active',
    fingerprint: 'healthy-credential',
    payload: { apiKey: 'stored-private-value' },
  });
  preflight.mockResolvedValue({
    ok: true,
    status: 'pass',
    message: 'Checked.',
  });
  setupStore.create.mockResolvedValue(setupReceipt);
  const result = await invoke('POST', 'setup', { body: setupChoices });
  expect(result.status).toBe(200);
  expect(result.body).toEqual(setupReceipt);
  expect(JSON.stringify(result.body)).not.toContain('stored-private-value');
});

it('replays a saved identical setup without checking the model or creating records again', async () => {
  setupRepository.getByAppId.mockResolvedValue({
    id: 'setup:one',
    appId: 'app:one',
  });
  operationRepository.get.mockResolvedValue({
    setupId: 'setup:one',
    idempotencyKey: 'browser-request-one',
    requestHash: onboardingRequestHash('setup.create', setupChoices),
    resultJson: setupReceipt,
    createdAt: '2026-12-01T00:00:00.000Z',
  });
  const result = await invoke('POST', 'setup', { body: setupChoices });
  expect(result.status).toBe(200);
  expect(result.body).toEqual(setupReceipt);
  expect(preflight).not.toHaveBeenCalled();
  expect(setupStore.create).not.toHaveBeenCalled();
});

it('checks a new provider before the browser has any unlocked model alias', async () => {
  preflight.mockResolvedValue({ ok: true, status: 'pass' });
  const result = await invoke('POST', 'model/check', {
    body: {
      providerId: 'openai',
      authMode: 'api_key',
      agentHarness: 'auto',
      credentialPayload: { apiKey: 'private-candidate-value' },
    },
  });
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    status: 'pass',
    aliases: expect.arrayContaining([model.recommendedAlias]),
  });
});

it.each(['setup', 'agent', 'configuration'])(
  'rejects a status %s owned by another app before reading dependent records',
  async (foreignRecord) => {
    const setup = {
      id: 'setup:one',
      appId: 'app:one',
      agentId: 'agent:one',
      version: 1,
      providerAccountId: null,
      conversationId: null,
      modelValidationFingerprint: null,
    };
    const agent = {
      id: 'agent:one',
      appId: 'app:one',
      name: 'First employee',
      status: 'active',
      currentConfigVersionId: 'config:one',
    };
    const config = {
      id: 'config:one',
      appId: 'app:one',
      agentId: 'agent:one',
      modelAliasSnapshot: 'sonnet',
    };
    setupRepository.getByAppId.mockResolvedValue(setup);
    storage.repositories.agents.getAgent.mockResolvedValue(agent);
    storage.repositories.agentConfigs.getConfigVersion.mockResolvedValue(
      config,
    );
    storage.repositories.settingsRevisions.getLatestSettingsRevision.mockResolvedValue(
      { settingsDocument: { agents: { one: { agent_harness: 'auto' } } } },
    );
    expect((await invoke('GET', 'status')).status).toBe(200);
    storage.repositories.agents.getAgent.mockClear();
    storage.repositories.agentConfigs.getConfigVersion.mockClear();
    storage.repositories.settingsRevisions.getLatestSettingsRevision.mockClear();
    if (foreignRecord === 'setup')
      setupRepository.getByAppId.mockResolvedValue({
        ...setup,
        appId: 'app:other',
      });
    else if (foreignRecord === 'agent')
      storage.repositories.agents.getAgent.mockResolvedValue({
        ...agent,
        appId: 'app:other',
      });
    else
      storage.repositories.agentConfigs.getConfigVersion.mockResolvedValue({
        ...config,
        appId: 'app:other',
      });
    expect((await invoke('GET', 'status')).status).toBe(
      foreignRecord === 'setup' ? 404 : 409,
    );
    if (foreignRecord === 'setup')
      expect(storage.repositories.agents.getAgent).not.toHaveBeenCalled();
    if (foreignRecord === 'agent')
      expect(
        storage.repositories.agentConfigs.getConfigVersion,
      ).not.toHaveBeenCalled();
    expect(
      storage.repositories.settingsRevisions.getLatestSettingsRevision,
    ).not.toHaveBeenCalled();
  },
);

it('resumes assignment when its referenced approver is unavailable or no longer bound', async () => {
  savedStatusFixture();
  expect((await invoke('GET', 'status')).body.step).toBe('verification');
  people.getPerson.mockResolvedValue(null);
  expect((await invoke('GET', 'status')).body.step).toBe('assignment');
  people.getPerson.mockResolvedValue({
    appId: 'app:one',
    personId: 'person:approver',
    status: 'active',
  });
  storage.repositories.conversations.listConversationApprovers.mockResolvedValue(
    [],
  );
  expect((await invoke('GET', 'status')).body.step).toBe('assignment');
});

const assignmentChoices = {
  expectedVersion: 3,
  providerAccountId: 'account:one',
  channels: [
    {
      externalConversationId: 'C123',
      approverExternalUserId: 'U123',
      replyAllowedExternalUserIds: ['U456'],
    },
  ],
};
const memberPath =
  'members?providerAccountId=account%3Aone&externalConversationId=C123';
function assignmentFixture() {
  savedStatusFixture();
  checkMembership.mockResolvedValue({
    externalId: 'C123',
    kind: 'channel',
    joined: true,
  });
  storage.repositories.conversations.getConversationByExternalRef.mockResolvedValue(
    {
      id: 'conversation:one',
      appId: 'app:one',
      providerAccountId: 'account:one',
      status: 'active',
      kind: 'channel',
    },
  );
}
it('saves browser assignment choices through the assignment service with session ownership and fencing', async () => {
  assignmentFixture();
  assignmentStore.save.mockResolvedValue({ ...setupReceipt, setupVersion: 4 });
  const result = await invoke('POST', 'assignment', {
    body: assignmentChoices,
  });
  expect(result.status).toBe(200);
  expect(result.body.setupVersion).toBe(4);
  expect(assignmentStore.save).toHaveBeenCalledWith(
    expect.objectContaining({
      appId: 'app:one',
      actorId: 'user:administrator',
      idempotencyKey: 'browser-request-one',
      setupId: 'setup:one',
      expectedVersion: 3,
      channels: [
        {
          externalConversationId: 'C123',
          approverUserId: 'U123',
          replyUserIds: ['U456'],
        },
      ],
    }),
  );
});
it('forwards an omitted approver for resolution by the assignment service', async () => {
  assignmentFixture();
  assignmentStore.save.mockResolvedValue(setupReceipt);
  const choices = {
    ...assignmentChoices,
    channels: [
      {
        externalConversationId: 'C123',
        replyAllowedExternalUserIds: ['U456'],
      },
    ],
  };
  expect((await invoke('POST', 'assignment', { body: choices })).status).toBe(
    200,
  );
  expect(assignmentStore.save).toHaveBeenCalledWith(
    expect.objectContaining({
      channels: [
        {
          externalConversationId: 'C123',
          replyUserIds: ['U456'],
        },
      ],
    }),
  );
});
it.each([
  { expectedVersion: 0 },
  { expectedVersion: '3' },
  {
    channels: [
      {
        externalConversationId: 'C123',
        approverExternalUserId: 'U123',
        replyAllowedExternalUserIds: [false],
      },
    ],
  },
  {
    channels: [
      {
        externalConversationId: 'C123',
        approverExternalUserId: 'bad user',
        replyAllowedExternalUserIds: ['U456'],
      },
    ],
  },
  { unexpectedField: 'private-value' },
  {
    channels: [
      {
        externalConversationId: 'C123',
        approverExternalUserId: 'U123',
        replyAllowedExternalUserIds: ['U456'],
        unexpectedField: 'private-value',
      },
    ],
  },
])('rejects invalid assignment fields before saving: %j', async (invalid) => {
  assignmentFixture();
  expect(
    (
      await invoke('POST', 'assignment', {
        body: { ...assignmentChoices, ...invalid },
      })
    ).status,
  ).toBe(400);
  expect(assignmentStore.save).not.toHaveBeenCalled();
});
it('requires an assignment request key', async () => {
  assignmentFixture();
  expect(
    (
      await invoke('POST', 'assignment', {
        body: assignmentChoices,
        headers: { 'idempotency-key': undefined },
      })
    ).status,
  ).toBe(400);
  expect(assignmentStore.save).not.toHaveBeenCalled();
});
const peoplePath =
  'people?providerAccountId=account%3Aone&externalUserIds=U123,W456';
it.each(['assignment', 'members', 'people'])(
  'rejects a workspace outside the saved setup on %s',
  async (route) => {
    assignmentFixture();
    const result =
      route !== 'assignment'
        ? await invoke(
            'GET',
            (route === 'members' ? memberPath : peoplePath).replace(
              'account%3Aone',
              'account%3Aother',
            ),
          )
        : await invoke('POST', route, {
            body: { ...assignmentChoices, providerAccountId: 'account:other' },
          });
    expect(result.status).toBe(400);
    expect(assignmentStore.save).not.toHaveBeenCalled();
    expect(membership.listConversationMemberIds).not.toHaveBeenCalled();
    expect(membership.describeMembers).not.toHaveBeenCalled();
  },
);
const alex = {
  externalUserId: 'U123',
  displayName: 'Alex Morgan',
  handle: 'alex',
  avatarUrl: 'https://avatars.slack-edge.com/alex.png',
};

it('looks up saved people in the connected workspace without loading a channel', async () => {
  assignmentFixture();
  membership.describeMembers.mockResolvedValue({
    people: [alex],
    namesStatus: 'shown',
  });
  const result = await invoke('GET', peoplePath + '&refresh=1');
  expect(result.status).toBe(200);
  expect(result.body).toEqual({ people: [alex], namesStatus: 'shown' });
  expect(membership.describeMembers).toHaveBeenCalledWith({
    providerAccount: expect.objectContaining({
      id: 'account:one',
      appId: 'app:one',
    }),
    externalUserIds: ['U123', 'W456'],
    refresh: true,
  });
  expect(checkMembership).not.toHaveBeenCalled();
});

it.each([
  '',
  'U12,bad',
  Array.from({ length: 101 }, (_, i) => 'U1' + i).join(','),
  'U123&extra=1',
  'U123&externalUserIds=W456',
  'U123&refresh=0',
])('rejects invalid Slack people queries (%s)', async (value) => {
  assignmentFixture();
  const result = await invoke('GET', peoplePath.replace('U123,W456', value));
  expect(result.status).toBe(400);
  expect(result.body.error.code).toBe('INVALID_REQUEST');
  expect(membership.describeMembers).not.toHaveBeenCalled();
});

it('returns human names for only the requested member page and preserves its cursor', async () => {
  assignmentFixture();
  membership.listConversationMemberIds.mockResolvedValue({
    members: ['U123', 'U456'],
    nextCursor: 'next-page',
  });
  membership.describeMembers.mockResolvedValue({
    people: [alex],
    namesStatus: 'shown',
  });
  const result = await invoke(
    'GET',
    `${memberPath}&cursor=page-two&limit=2&refresh=1`,
  );
  expect(result.status).toBe(200);
  expect(result.body).toEqual({
    members: [alex],
    namesStatus: 'shown',
    nextCursor: 'next-page',
  });
  expect(membership.describeMembers).toHaveBeenCalledTimes(1);
  expect(membership.describeMembers).toHaveBeenCalledWith({
    providerAccount: expect.objectContaining({
      id: 'account:one',
      appId: 'app:one',
    }),
    externalUserIds: ['U123', 'U456'],
    refresh: true,
  });
  expect(membership.listConversationMemberIds).toHaveBeenCalledTimes(1);
  expect(membership.listConversationMemberIds).toHaveBeenCalledWith(
    expect.objectContaining({ cursor: 'page-two', limit: 2 }),
  );
});
it('lists members of a live joined selection before a canonical conversation exists', async () => {
  assignmentFixture();
  storage.repositories.conversations.getConversationByExternalRef.mockResolvedValue(
    null,
  );
  membership.listConversationMemberIds.mockResolvedValue({
    members: [],
    nextCursor: null,
  });
  expect((await invoke('GET', memberPath)).status).toBe(200);
  expect(checkMembership).toHaveBeenCalledWith(
    expect.objectContaining({ conversationId: 'C123' }),
  );
});
it('refuses member paging for an unjoined selection without joining it', async () => {
  assignmentFixture();
  checkMembership.mockResolvedValue({
    externalId: 'C123',
    kind: 'channel',
    joined: false,
  });
  expect((await invoke('GET', memberPath)).status).toBe(400);
  expect(membership.listConversationMemberIds).not.toHaveBeenCalled();
});
it.each([
  'limit=0',
  'limit=101',
  'limit=NaN',
  'limit=1.5',
  'limit=2&limit=3',
  'unknown=value',
])('rejects invalid member paging: %s', async (query) => {
  assignmentFixture();
  expect((await invoke('GET', `${memberPath}&${query}`)).status).toBe(400);
  expect(membership.listConversationMemberIds).not.toHaveBeenCalled();
});
it.each(['assignment', 'members'])(
  'rejects a conversation owned by another app on %s',
  async (route) => {
    assignmentFixture();
    storage.repositories.conversations.getConversationByExternalRef.mockResolvedValue(
      {
        id: 'conversation:foreign',
        appId: 'app:other',
        providerAccountId: 'account:one',
        status: 'active',
      },
    );
    const result =
      route === 'members'
        ? await invoke('GET', memberPath)
        : await invoke('POST', route, { body: assignmentChoices });
    expect(result.status).toBe(400);
    expect(assignmentStore.save).not.toHaveBeenCalled();
    expect(membership.listConversationMemberIds).not.toHaveBeenCalled();
  },
);
it.each(['CONFLICT', 'IDEMPOTENCY_CONFLICT'])(
  'preserves assignment conflict responses: %s',
  async (code) => {
    assignmentFixture();
    assignmentStore.save.mockRejectedValue(
      new ApplicationError(code, 'private-error-value'),
    );
    const result = await invoke('POST', 'assignment', {
      body: assignmentChoices,
    });
    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe(code);
    expect(JSON.stringify(result.body)).not.toContain('private-error-value');
  },
);
it('keeps provider failures and secrets out of member responses and logs', async () => {
  assignmentFixture();
  membership.listConversationMemberIds.mockRejectedValue(
    new Error('private-provider-value'),
  );
  const result = await invoke('GET', memberPath);
  expect(result.status).toBe(500);
  expect(JSON.stringify(result.body)).not.toContain('private-provider-value');
  expectLogsToExclude('private-provider-value');
});

it('reports rejected approver membership as a correctable assignment error', async () => {
  assignmentFixture();
  assignmentStore.save.mockRejectedValue(
    new ApplicationError('INVALID_CONTROL_ALLOWLIST', 'private-member-value'),
  );
  const result = await invoke('POST', 'assignment', {
    body: assignmentChoices,
  });
  expect(result.status).toBe(400);
  expect(result.body.error.code).toBe('INVALID_CONTROL_ALLOWLIST');
  expect(JSON.stringify(result.body)).not.toContain('private-member-value');
});
it('reports unsupported member discovery so manual approver entry can be offered', async () => {
  assignmentFixture();
  membership.listConversationMemberIds.mockResolvedValue(null);
  const result = await invoke('GET', memberPath);
  expect(result.status).toBe(501);
  expect(result.body.error.code).toBe('NOT_IMPLEMENTED');
});
it.each(['setup', 'account'])(
  'rejects missing %s records before assignment or member discovery',
  async (record) => {
    assignmentFixture();
    if (record === 'setup') setupRepository.getByAppId.mockResolvedValue(null);
    if (record === 'account')
      storage.repositories.providerAccounts.getProviderAccount.mockResolvedValue(
        null,
      );
    expect(
      (await invoke('POST', 'assignment', { body: assignmentChoices })).status,
    ).toBe(record === 'setup' ? 404 : 400);
    expect((await invoke('GET', memberPath)).status).toBe(
      record === 'setup' ? 404 : 400,
    );
    expect(assignmentStore.save).not.toHaveBeenCalled();
    expect(membership.listConversationMemberIds).not.toHaveBeenCalled();
  },
);
it.each([
  { appId: 'app:other' },
  { agentId: 'agent:other' },
  { providerId: 'teams' },
  { status: 'disabled' },
])(
  'rejects an ineligible workspace before assignment and discovery: %j',
  async (patch) => {
    assignmentFixture();
    storage.repositories.providerAccounts.getProviderAccount.mockResolvedValue({
      id: 'account:one',
      appId: 'app:one',
      agentId: 'agent:one',
      providerId: 'slack',
      status: 'active',
      ...patch,
    });
    expect(
      (await invoke('POST', 'assignment', { body: assignmentChoices })).status,
    ).toBe(400);
    expect((await invoke('GET', memberPath)).status).toBe(400);
    expect(assignmentStore.save).not.toHaveBeenCalled();
    expect(membership.listConversationMemberIds).not.toHaveBeenCalled();
  },
);
