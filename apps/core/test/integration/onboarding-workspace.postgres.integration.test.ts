import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeRuntimeStorage } from '@core/adapters/storage/postgres/runtime-store.js';
import { PostgresOnboardingWorkspaceStore } from '@core/adapters/storage/postgres/repositories/onboarding/workspace-store.postgres.js';
import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { PostgresOnboardingSetupStore } from '@core/adapters/storage/postgres/repositories/onboarding/setup-store.postgres.js';
import { PostgresSettingsRevisionRepository } from '@core/adapters/storage/postgres/repositories/settings-revision-repository.postgres.js';
import { createRepositoryRuntimeSecretProvider } from '@core/adapters/credentials/repository-runtime-secret-provider.js';
import { OnboardingWorkspaceService } from '@core/application/onboarding/workspace-service.js';
import { OnboardingSetupService } from '@core/application/onboarding/setup-service.js';
import { RuntimeSecretConversationDiscovery } from '@core/channels/control-provider-catalog.js';
import { SlackSetupDiscoveryClient } from '@core/channels/slack/setup-discovery.js';
import { SLACK_REQUIRED_BOT_SCOPES } from '@core/cli/slack-install-scopes.js';
import { editOnboardingWorkspaceSettings } from '@core/config/settings/onboarding-workspace-settings.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import { parseRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { CURRENT_SETTINGS_READER_VERSION } from '@core/config/settings/settings-import-service.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import {
  settingsFromRevisionDocument,
  settingsToRevisionDocument,
} from '@core/config/settings/settings-revision-document.js';
import type { OnboardingSetup } from '@core/domain/onboarding/types.js';
import {
  getOptionalRuntimeSecret,
  normalizeRuntimeSecretRefString,
} from '@core/domain/ports/runtime-secret-provider.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import { openOnboardingBrowserApi } from '../harness/onboarding-browser-api.js';

const APP = 'default' as never;
const CHANNEL = 'C12345678';
const SECOND_CHANNEL = 'C87654321';
const BOT = 'xoxb-onboarding-test-secret';
const APP_TOKEN = 'xapp-onboarding-test-secret';

// This suite proves workspace persistence, same-version joins, and the authenticated Join response.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding workspace persistence',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let service: OnboardingWorkspaceService;
    let setups: PostgresOnboardingSetupRepository;
    let revisions: PostgresSettingsRevisionRepository;
    let setup: OnboardingSetup;
    let empty: boolean;
    let providerError: string | undefined;
    let appError: string | undefined;
    let identityError: string | undefined;
    let slackTeamName: string | undefined;
    let botScopes: string[];
    let discoveryPages:
      | Array<{ names: string[]; nextCursor: string }>
      | undefined;
    let privateChannel: boolean;
    let joined: boolean;
    let channelKind: 'channel' | 'direct' | 'group';
    let authorizationHeaders: string[];
    let joinError: string | undefined;
    let membershipRateLimit: string | undefined;
    let calls: URL[];
    let nextCursor: string;
    const context = (idempotencyKey: string) => ({
      appId: APP,
      actorId: 'administrator',
      idempotencyKey,
    });
    const input = (expectedVersion = setup.version) => ({
      setupId: setup.id,
      expectedVersion,
      botToken: BOT,
      appToken: APP_TOKEN,
    });
    const query = (sql: string, values: unknown[] = []) =>
      runtime.service.pool.query(sql, values);
    const latest = async () => {
      const revision = await revisions.getLatestSettingsRevision(APP);
      if (!revision) throw new Error('Missing settings revision');
      return settingsFromRevisionDocument(revision.settingsDocument);
    };
    const durableWorkspace = async () => ({
      setup: await setups.getByAppId(APP),
      revision: await revisions.getLatestSettingsRevision(APP),
      accounts:
        await runtime.repositories.providerAccounts.listProviderAccounts(APP),
      secrets: (await query('SELECT * FROM capability_secrets')).rows,
      receipts: (await query('SELECT * FROM onboarding_operations')).rows,
      conversations: (await query('SELECT * FROM conversations')).rows,
    });
    const workspace = () =>
      new OnboardingWorkspaceService(
        new PostgresOnboardingWorkspaceStore(
          runtime.service.db,
          (appId, secrets) =>
            new RuntimeSecretConversationDiscovery(
              createRepositoryRuntimeSecretProvider({
                appId,
                repository: secrets,
              }),
            ),
          (credentials) =>
            new SlackSetupDiscoveryClient().identify(credentials),
          editOnboardingWorkspaceSettings,
          'slack' as never,
        ),
      );

    beforeEach(async () => {
      vi.stubEnv(
        'SECRET_ENCRYPTION_KEY',
        Buffer.alloc(32, 7).toString('base64'),
      );
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'onboarding_workspace',
      });
      await query(
        "INSERT INTO apps (id, slug, name) VALUES ($1, $1, 'Workspace app') ON CONFLICT DO NOTHING",
        [APP],
      );
      setups = new PostgresOnboardingSetupRepository(runtime.service.db);
      revisions = new PostgresSettingsRevisionRepository(runtime.service.db);
      await new OnboardingSetupService(
        new PostgresOnboardingSetupStore(
          runtime.service.db,
          settingsToRevisionDocument(parseRuntimeSettings('')),
          CURRENT_SETTINGS_READER_VERSION,
        ),
      ).create(
        {
          ...context('create'),
          validatedModel: {
            modelChoiceFingerprint: 'checked-model-choice',
            modelValidationFingerprint: 'checked-model',
          },
        },
        {
          name: 'Alex',
          jobTitle: 'Developer',
          rolePrompt: 'Help the team.',
          modelAlias: 'sonnet',
          agentHarness: 'auto',
        },
      );
      const saved = await setups.getByAppId(APP);
      if (!saved) throw new Error('Missing setup');
      setup = saved;
      empty = false;
      privateChannel = false;
      joined = false;
      channelKind = 'channel';
      authorizationHeaders = [];
      providerError = undefined;
      appError = undefined;
      identityError = undefined;
      slackTeamName = 'Acme Support';
      botScopes = [...SLACK_REQUIRED_BOT_SCOPES];
      discoveryPages = undefined;
      joinError = undefined;
      membershipRateLimit = undefined;
      calls = [];
      nextCursor = 'next-page';
      let channelNumber = 10000000;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
          const endpoint = new URL(String(url));
          if (endpoint.origin !== 'https://slack.com')
            throw new Error('Unexpected provider host');
          calls.push(endpoint);
          authorizationHeaders.push(
            new Headers(init?.headers).get('authorization') ?? '',
          );
          if (endpoint.pathname === '/api/auth.test')
            return Response.json(
              identityError
                ? { ok: false, error: identityError }
                : {
                    ok: true,
                    user_id: 'UBOT12345',
                    team_id: 'T12345678',
                    team: slackTeamName,
                    bot_id: 'BBOT12345',
                  },
              { headers: { 'x-oauth-scopes': botScopes.join(',') } },
            );
          if (endpoint.pathname === '/api/apps.connections.open')
            return Response.json(
              appError
                ? { ok: false, error: appError }
                : { ok: true, url: 'wss://example.invalid/socket' },
            );
          if (endpoint.pathname === '/api/conversations.list') {
            const page = discoveryPages?.shift();
            return Response.json(
              providerError
                ? { ok: false, error: providerError }
                : {
                    ok: true,
                    channels: (page?.names ?? (empty ? [] : ['general'])).map(
                      (name) => ({
                        id: page ? 'C' + String(channelNumber++) : CHANNEL,
                        name,
                        is_member: joined,
                        is_im: channelKind === 'direct',
                        is_mpim: channelKind === 'group',
                      }),
                    ),
                    response_metadata: {
                      next_cursor: page?.nextCursor ?? nextCursor,
                    },
                  },
            );
          }
          if (endpoint.pathname === '/api/conversations.info') {
            if (membershipRateLimit)
              return Response.json(
                { ok: false, error: 'ratelimited' },
                {
                  status: 429,
                  headers: { 'Retry-After': membershipRateLimit },
                },
              );
            return Response.json({
              ok: true,
              channel: {
                id: endpoint.searchParams.get('channel') ?? CHANNEL,
                name: 'general',
                is_member: false,
                is_private: privateChannel,
              },
            });
          }
          if (endpoint.pathname === '/api/conversations.join') {
            const { channel } = JSON.parse(String(init?.body)) as {
              channel: string;
            };
            return Response.json(
              joinError
                ? { ok: false, error: joinError }
                : {
                    ok: true,
                    channel: {
                      id: channel,
                      name: 'general',
                      is_member: true,
                    },
                  },
            );
          }
          throw new Error(`Unexpected provider endpoint: ${endpoint.pathname}`);
        }),
      );
      service = workspace();
    }, 60_000);

    afterEach(async () => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      try {
        await runtime?.cleanup();
      } finally {
        await closeRuntimeStorage().catch(() => undefined);
      }
    });

    it('validates an unjoined workspace and commits its credentials and settings', async () => {
      const result = await service.connect(context('connect'), input());
      const saved = await setups.getByAppId(APP);
      expect(saved).toMatchObject({
        providerAccountId: result.providerAccountId,
        workspaceVersion: result.setupVersion,
        workspaceChoiceFingerprint: expect.any(String),
      });
      expect(result.setupVersion).toBeGreaterThan(setup.version);
      expect(
        calls.filter((url) => url.pathname === '/api/conversations.list'),
      ).toHaveLength(1);
      expect(
        (
          await query(
            "SELECT id FROM conversations WHERE provider_account_id = $1 AND status = 'active'",
            [result.providerAccountId],
          )
        ).rows,
      ).toEqual([]);
      const account =
        await runtime.repositories.providerAccounts.getProviderAccount(
          result.providerAccountId as never,
        );
      expect(account).toMatchObject({
        agentId: setup.agentId,
        providerId: 'slack',
        status: 'active',
        externalIdentityRef: { value: 'UBOT12345' },
      });
      const aliases = await query(
        `SELECT u.kind, u.agent_id, a.external_user_id, a.verification_status FROM user_aliases a JOIN users u ON u.id = a.user_id WHERE a.provider_account_id = $1 AND a.retired_at IS NULL`,
        [result.providerAccountId],
      );
      expect(aliases.rows).toEqual([
        expect.objectContaining({
          kind: 'service',
          agent_id: setup.agentId,
          external_user_id: 'UBOT12345',
          verification_status: 'verified',
        }),
      ]);
      const settings = await latest();
      expect(
        settings.providerAccounts[result.providerAccountId!],
      ).toMatchObject({
        agentId: setup.agentId.slice('agent:'.length),
        provider: 'slack',
      });
      expect(
        (
          await new SettingsDesiredStateService({
            appId: APP,
            ops: runtime.ops,
            repositories: runtime.repositories,
            clock: { now: () => new Date().toISOString() },
          }).reconcile(settings)
        ).invalidReferences,
      ).toEqual([]);
      const secrets = createRepositoryRuntimeSecretProvider({
        appId: APP,
        repository: runtime.repositories.capabilitySecrets,
      });
      expect(
        await getOptionalRuntimeSecret(secrets, {
          ref: normalizeRuntimeSecretRefString(
            account!.runtimeSecretRefs.bot_token!,
          ),
        }),
      ).toBe(BOT);
      expect(
        await getOptionalRuntimeSecret(secrets, {
          ref: normalizeRuntimeSecretRefString(
            account!.runtimeSecretRefs.app_token!,
          ),
        }),
      ).toBe(APP_TOKEN);
      const receipts = await query('SELECT * FROM onboarding_operations');
      const durable = JSON.stringify({
        receipts: receipts.rows,
        settings,
        account,
        setup: saved,
      });
      expect(durable).not.toContain(BOT);
      expect(durable).not.toContain(APP_TOKEN);
    });

    it('serializes concurrent connect retries and replays them after service reconstruction', async () => {
      const request = input();
      const [first, concurrent] = await Promise.all([
        service.connect(context('connect'), request),
        service.connect(context('connect'), request),
      ]);
      expect(concurrent).toEqual(first);
      // Browser identifiers must not disclose a deterministic digest of raw credentials.
      expect(first.providerAccountId).not.toMatch(/[a-f0-9]{64}/i);
      const callCount = calls.length;
      expect(await workspace().connect(context('connect'), request)).toEqual(
        first,
      );
      expect(calls).toHaveLength(callCount);
      const expectAccount = async (label: string) => {
        expect(
          await runtime.repositories.providerAccounts.listProviderAccounts(APP),
        ).toMatchObject([{ id: first.providerAccountId, label }]);
      };
      await expectAccount('Acme Support');
      const revision = await revisions.getLatestSettingsRevision(APP);
      const unchanged = await service.connect(
        context('same-choice'),
        input(first.setupVersion),
      );
      expect(unchanged.providerAccountId).toBe(first.providerAccountId);
      expect(unchanged.setupVersion).toBe(first.setupVersion);
      expect(await revisions.getLatestSettingsRevision(APP)).toEqual(revision);

      slackTeamName = undefined;
      const fallback = await service.connect(
        context('missing-team-name'),
        input(first.setupVersion),
      );
      expect(fallback.providerAccountId).toBe(first.providerAccountId);
      await expectAccount('Slack workspace');

      slackTeamName = 'Acme Support East';
      const refreshed = await service.connect(
        context('refresh-team-name'),
        input(fallback.setupVersion),
      );
      expect(refreshed.providerAccountId).toBe(first.providerAccountId);
      await expectAccount('Acme Support East');
      await expect(
        service.connect(context('connect'), {
          ...request,
          botToken: 'xoxb-different-secret',
        }),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    });

    it.each(['env', 'aws-sm'] as const)(
      'connects named %s credential references without ingesting resolved values',
      async (source) => {
        const refs =
          source === 'env'
            ? {
                appToken: 'env:ONBOARDING_SLACK_APP_TOKEN',
                botToken: 'env:ONBOARDING_SLACK_BOT_TOKEN',
              }
            : {
                appToken: 'aws-sm:onboarding/slack/app',
                botToken: 'aws-sm:onboarding/slack/bot',
              };
        vi.stubEnv('ONBOARDING_SLACK_APP_TOKEN', APP_TOKEN);
        vi.stubEnv('ONBOARDING_SLACK_BOT_TOKEN', BOT);
        if (source === 'aws-sm') {
          vi.spyOn(SecretsManagerClient.prototype, 'send').mockImplementation(
            async (command) => {
              const secretId = (command.input as { SecretId?: string })
                .SecretId;
              if (secretId === 'onboarding/slack/app')
                return { SecretString: APP_TOKEN };
              if (secretId === 'onboarding/slack/bot')
                return { SecretString: BOT };
              throw new Error('Unexpected AWS secret');
            },
          );
        }
        const request = { ...input(), ...refs };
        const connected = await service.connect(
          context('reference-connect'),
          request,
        );
        const account =
          await runtime.repositories.providerAccounts.getProviderAccount(
            connected.providerAccountId as never,
          );
        expect(account?.runtimeSecretRefs).toEqual({
          app_token: refs.appToken,
          bot_token: refs.botToken,
        });
        expect((await query('SELECT * FROM capability_secrets')).rows).toEqual(
          [],
        );
        expect(authorizationHeaders).toContain(`Bearer ${APP_TOKEN}`);
        expect(authorizationHeaders).toContain(`Bearer ${BOT}`);
        expect(
          authorizationHeaders.some(
            (value) =>
              value.includes(refs.appToken) || value.includes(refs.botToken),
          ),
        ).toBe(false);
        const callCount = calls.length;
        expect(
          await workspace().connect(context('reference-connect'), request),
        ).toEqual(connected);
        expect(calls).toHaveLength(callCount);
        expect(
          await service.connect(context('reference-unchanged'), {
            ...request,
            expectedVersion: connected.setupVersion!,
          }),
        ).toEqual(connected);
        expect((await query('SELECT * FROM capability_secrets')).rows).toEqual(
          [],
        );
        expect(
          JSON.stringify(
            (await query('SELECT * FROM onboarding_operations')).rows,
          ),
        ).not.toContain(BOT);
      },
    );

    it('leaves unavailable AWS references retryable without leaking provider failures or storing values', async () => {
      vi.spyOn(SecretsManagerClient.prototype, 'send').mockRejectedValue(
        Object.assign(new Error(`AWS cannot read ${APP_TOKEN}`), {
          name: 'AccessDeniedException',
        }),
      );
      const request = {
        ...input(),
        appToken: 'aws-sm:onboarding/slack/app',
        botToken: 'aws-sm:onboarding/slack/bot',
      };
      let failure: unknown;
      try {
        await service.connect(context('unavailable-aws'), request);
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({
        code: 'INVALID_REQUEST',
        message: expect.stringMatching(/secret|reference|credential/i),
      });
      expect(String(failure)).not.toContain(APP_TOKEN);
      expect(calls).toEqual([]);
      expect(await setups.getByAppId(APP)).toEqual(setup);
      expect((await query('SELECT * FROM capability_secrets')).rows).toEqual(
        [],
      );
      expect(
        await runtime.repositories.providerAccounts.listProviderAccounts(APP),
      ).toEqual([]);
    });

    it.each([
      [
        'env:ONBOARDING_SLACK_APP_TOKEN',
        'env:ONBOARDING_SLACK_BOT_TOKEN',
        undefined,
      ],
      ['env:OTHER_APP_TOKEN', 'env:ONBOARDING_SLACK_BOT_TOKEN', APP_TOKEN],
      ['env:ONBOARDING_SLACK_BOT_TOKEN', 'env:ONBOARDING_SLACK_APP_TOKEN', BOT],
      ['env:invalid name', 'env:ONBOARDING_SLACK_BOT_TOKEN', APP_TOKEN],
    ])(
      'rejects unavailable or wrong-target references before provider calls: %s',
      async (appToken, botToken, appValue) => {
        vi.stubEnv('ONBOARDING_SLACK_APP_TOKEN', appValue ?? '');
        vi.stubEnv('ONBOARDING_SLACK_BOT_TOKEN', BOT);
        vi.stubEnv('OTHER_APP_TOKEN', APP_TOKEN);
        const before = await revisions.getLatestSettingsRevision(APP);
        await expect(
          service.connect(context('bad-reference'), {
            ...input(),
            appToken: appToken!,
            botToken: botToken!,
          }),
        ).rejects.toMatchObject({
          code: 'INVALID_REQUEST',
          message: expect.stringMatching(/secret|reference|credential/i),
        });
        expect(calls).toEqual([]);
        expect(await setups.getByAppId(APP)).toEqual(setup);
        expect(await revisions.getLatestSettingsRevision(APP)).toEqual(before);
        expect(
          await runtime.repositories.providerAccounts.listProviderAccounts(APP),
        ).toEqual([]);
        expect((await query('SELECT * FROM capability_secrets')).rows).toEqual(
          [],
        );
        expect(
          (
            await query(
              'SELECT * FROM onboarding_operations WHERE idempotency_key = $1',
              ['bad-reference'],
            )
          ).rows,
        ).toEqual([]);
      },
    );

    it.each(['channel', 'direct', 'group'] as const)(
      'materializes a joined %s and preserves its canonical ID through explicit join receipts',
      async (kind) => {
        joined = kind === 'channel';
        channelKind = kind;
        const connected = await service.connect(context('connect'), input());
        const persisted = (
          await query(
            'SELECT id, status FROM conversations WHERE provider_account_id = $1',
            [connected.providerAccountId],
          )
        ).rows;
        expect(persisted).toHaveLength(1);
        expect(persisted[0].status).toBe('active');
        if (kind !== 'channel') return;
        // A conversation may already have a canonical ID from another supported ingestion path.
        await query(
          'UPDATE conversations SET id = $1 WHERE provider_account_id = $2',
          ['canonical-workspace-channel', connected.providerAccountId],
        );
        // Read-only discovery reports membership without changing canonical eligibility.
        joined = false;
        await service.discover({
          appId: APP,
          providerAccountId: connected.providerAccountId!,
        });
        expect(
          (
            await query('SELECT status FROM conversations WHERE id = $1', [
              'canonical-workspace-channel',
            ])
          ).rows,
        ).toEqual([{ status: 'active' }]);
        const request = {
          setupId: setup.id,
          expectedVersion: connected.setupVersion!,
          providerAccountId: connected.providerAccountId!,
          externalConversationId: CHANNEL,
        };
        joinError = 'missing_scope';
        await expect(
          service.join(context('canonical-join'), request),
        ).rejects.toMatchObject({ code: 'SLACK_MISSING_SCOPE' });
        expect(
          (
            await query('SELECT status FROM conversations WHERE id = $1', [
              'canonical-workspace-channel',
            ])
          ).rows,
        ).toEqual([{ status: 'active' }]);
        joinError = undefined;
        const receipt = await service.join(context('canonical-join'), request);
        expect(receipt.conversationId).toBe('canonical-workspace-channel');
        expect(
          await workspace().join(context('canonical-join'), request),
        ).toEqual(receipt);
        expect(
          (
            await query(
              'SELECT id FROM conversations WHERE provider_account_id = $1',
              [connected.providerAccountId],
            )
          ).rows,
        ).toEqual([{ id: 'canonical-workspace-channel' }]);
      },
    );

    it.each([
      ['app', 'missing_scope', 'SLACK_MISSING_SCOPE'],
      ['app', 'token_revoked', 'SLACK_TOKEN_REVOKED'],
      ['bot', 'missing_scope', 'SLACK_MISSING_SCOPE'],
      ['bot', 'token_revoked', 'SLACK_TOKEN_REVOKED'],
      ['bot', 'not_allowed_token_type', 'SLACK_WRONG_TOKEN_TYPE'],
      ['bot', 'team_not_found', 'SLACK_UNKNOWN_WORKSPACE'],
      ['discovery', 'missing_scope', 'SLACK_MISSING_SCOPE'],
    ])(
      'keeps %s HTTP %s Connect failures atomic and permits the same request key after correction',
      async (target, error, code) => {
        const before = await durableWorkspace();
        if (target === 'app') appError = error;
        else if (target === 'bot') identityError = error;
        else providerError = error;
        const request = input();
        await expect(
          service.connect(context('provider-retry'), request),
        ).rejects.toMatchObject({
          code,
          message: expect.stringMatching(
            /token|permission|install|reconnect|scope/i,
          ),
        });
        expect(await durableWorkspace()).toEqual(before);
        expect(
          calls.some(
            (url) =>
              url.pathname ===
              (target === 'app'
                ? '/api/apps.connections.open'
                : target === 'bot'
                  ? '/api/auth.test'
                  : '/api/conversations.list'),
          ),
        ).toBe(true);
        appError = undefined;
        identityError = undefined;
        providerError = undefined;
        const connected = await service.connect(
          context('provider-retry'),
          request,
        );
        expect(connected.providerAccountId).toBeTruthy();
        const callCount = calls.length;
        expect(
          await workspace().connect(context('provider-retry'), request),
        ).toEqual(connected);
        expect(calls).toHaveLength(callCount);
      },
    );

    it.each(['chat:write', 'app_mentions:read'])(
      'rejects granted bot scopes lacking %s before Connect persists and permits correction',
      async (missingScope) => {
        botScopes = botScopes.filter((scope) => scope !== missingScope);
        const before = await durableWorkspace();
        const request = input();
        await expect(
          service.connect(context('scope-retry'), request),
        ).rejects.toMatchObject({
          code: 'SLACK_MISSING_SCOPE',
          message: expect.stringMatching(/permission|scope|reinstall/i),
        });
        expect(await durableWorkspace()).toEqual(before);
        expect(calls.some((url) => url.pathname === '/api/auth.test')).toBe(
          true,
        );
        botScopes = [...SLACK_REQUIRED_BOT_SCOPES];
        // Required scopes suffice: the optional channels:join scope is absent.
        const connected = await service.connect(
          context('scope-retry'),
          request,
        );
        expect(connected.providerAccountId).toBeTruthy();
      },
    );

    it('continues past empty Slack pages during Connect and fills the channel batch', async () => {
      discoveryPages = [
        { names: [], nextCursor: 'usable-page' },
        { names: ['general'], nextCursor: '' },
      ];
      const connected = await service.connect(
        context('filtered-connect'),
        input(),
      );
      const connectPages = calls.filter(
        (url) => url.pathname === '/api/conversations.list',
      );
      expect(connectPages).toHaveLength(2);
      expect(connectPages[1]!.searchParams.get('cursor')).toBe('usable-page');
      calls = [];
      // Slack can filter most or all of a page before the batch is full.
      const teams = Array.from({ length: 30 }, (_, i) => 'team-' + i);
      discoveryPages = [
        { names: ['general'], nextCursor: 'second' },
        { names: [], nextCursor: 'third' },
        { names: teams, nextCursor: 'fourth' },
      ];
      const batch = await service.discover({
        appId: APP,
        providerAccountId: connected.providerAccountId!,
        limit: 20,
      });
      expect(batch.items.map((item) => item.title)).toEqual([
        'general',
        ...teams,
      ]);
      expect(batch.nextCursor).toBe('fourth');
      const requests = calls.filter(
        (url) => url.pathname === '/api/conversations.list',
      );
      expect(requests.map((url) => url.searchParams.get('cursor'))).toEqual([
        null,
        'second',
        'third',
      ]);
      for (const url of requests)
        expect(url.searchParams.get('limit')).toBe('200');
    });

    it.each([
      {
        outcome:
          'finds a match on the second page and stops at the requested limit',
        pages: [
          { names: ['general'], nextCursor: 'page-2' },
          { names: ['project-7'], nextCursor: 'page-3' },
        ],
        cursors: [null, 'page-2'],
        items: [expect.objectContaining({ title: 'project-7' })],
        nextCursor: 'page-3',
      },
      {
        outcome: 'returns no matches when the workspace is exhausted',
        pages: [{ names: ['general'], nextCursor: '' }],
        cursors: [null],
        items: [],
        nextCursor: null,
      },
      {
        outcome: 'stops when Slack repeats the starting cursor',
        pages: [{ names: ['general'], nextCursor: 'start' }],
        cursors: ['start'],
        items: [],
        nextCursor: null,
      },
    ])(
      'Slack channel search $outcome',
      async ({ pages, cursors, items, nextCursor }) => {
        const connected = await service.connect(context('connect'), input());
        calls = [];
        discoveryPages = pages;
        const result = await service.discover({
          appId: APP,
          providerAccountId: connected.providerAccountId!,
          cursor: cursors[0] ?? undefined,
          query: 'project',
          limit: 1,
        });
        expect(result).toEqual({ items, nextCursor });
        const requests = calls.filter(
          (url) => url.pathname === '/api/conversations.list',
        );
        expect(requests.map((url) => url.searchParams.get('cursor'))).toEqual(
          cursors,
        );
        for (const url of requests)
          expect(url.searchParams.get('limit')).toBe('200');
      },
    );

    it('resumes after five pages and keeps every match on the last page', async () => {
      const connected = await service.connect(context('connect'), input());
      const request = {
        appId: APP,
        providerAccountId: connected.providerAccountId!,
        query: 'project',
        limit: 1,
      };
      calls = [];
      discoveryPages = [
        ...Array.from({ length: 5 }, (_, index) => ({
          names: ['team-' + index],
          nextCursor: 'page-' + (index + 2),
        })),
        { names: ['project-7', 'general', 'project-8'], nextCursor: 'page-7' },
      ];
      const first = await service.discover(request);
      expect(first).toEqual({ items: [], nextCursor: 'page-6' });
      const cursors = () =>
        calls
          .filter((url) => url.pathname === '/api/conversations.list')
          .map((url) => url.searchParams.get('cursor'));
      expect(cursors()).toEqual([null, 'page-2', 'page-3', 'page-4', 'page-5']);
      calls = [];
      const resumed = await service.discover({
        ...request,
        cursor: first.nextCursor!,
      });
      expect(resumed.items.map((item) => item.title)).toEqual([
        'project-7',
        'project-8',
      ]);
      expect(resumed.nextCursor).toBe('page-7');
      expect(cursors()).toEqual(['page-6']);
    });

    it.each(['exhausted', 'repeated', 'unending'])(
      'leaves %s empty discovery incomplete with bounded provider calls',
      async (scenario) => {
        const before = await durableWorkspace();
        empty = true;
        nextCursor = scenario === 'exhausted' ? '' : 'same-page';
        if (scenario === 'unending')
          discoveryPages = Array.from({ length: 5 }, (_, index) => ({
            names: [],
            nextCursor: `page-${index + 1}`,
          }));
        await expect(
          service.connect(context('empty-pages'), input()),
        ).rejects.toMatchObject({ code: 'CONVERSATION_DISCOVERY_EMPTY' });
        expect(await durableWorkspace()).toEqual(before);
        const pages = calls.filter(
          (url) => url.pathname === '/api/conversations.list',
        );
        expect(pages.length).toBeLessThanOrEqual(5);
        expect(pages.length).toBeGreaterThanOrEqual(
          scenario === 'exhausted' ? 1 : 2,
        );
      },
    );

    it('keeps discovery read-only when membership appears or disappears', async () => {
      const connected = await service.connect(context('connect'), input());
      joined = true;
      const beforeJoined = await durableWorkspace();
      expect(
        (
          await service.discover({
            appId: APP,
            providerAccountId: connected.providerAccountId!,
          })
        ).items[0]?.joined,
      ).toBe(true);
      expect(await durableWorkspace()).toEqual(beforeJoined);
      const request = {
        setupId: setup.id,
        expectedVersion: connected.setupVersion!,
        providerAccountId: connected.providerAccountId!,
        externalConversationId: CHANNEL,
      };
      await service.join(context('join'), request);
      joined = false;
      const beforeUnjoined = await durableWorkspace();
      expect(
        (
          await service.discover({
            appId: APP,
            providerAccountId: connected.providerAccountId!,
          })
        ).items[0]?.joined,
      ).toBe(false);
      expect(await durableWorkspace()).toEqual(beforeUnjoined);
    });

    it('rolls back workspace choices, account, secret and settings when discovery or receipt fails', async () => {
      const before = await revisions.getLatestSettingsRevision(APP);
      empty = true;
      nextCursor = '';
      await expect(
        service.connect(context('empty'), input()),
      ).rejects.toMatchObject({ code: 'CONVERSATION_DISCOVERY_EMPTY' });
      empty = false;
      nextCursor = 'next-page';
      await query(
        "ALTER TABLE onboarding_operations ADD CONSTRAINT reject_workspace_receipt CHECK (idempotency_key <> 'reject-connect')",
      );
      await expect(
        service.connect(context('reject-connect'), input()),
      ).rejects.toThrow();
      expect(await setups.getByAppId(APP)).toEqual(setup);
      expect(await revisions.getLatestSettingsRevision(APP)).toEqual(before);
      expect(
        await runtime.repositories.providerAccounts.listProviderAccounts(APP),
      ).toEqual([]);
      expect((await query('SELECT * FROM capability_secrets')).rows).toEqual(
        [],
      );
    });

    it('rejects stale and cross-app requests before provider effects or durable changes', async () => {
      const before = await revisions.getLatestSettingsRevision(APP);
      await expect(
        service.connect(context('stale'), input(setup.version + 1)),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      await expect(
        service.connect({ ...context('foreign'), appId: 'other-app' }, input()),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(calls).toEqual([]);
      expect(await setups.getByAppId(APP)).toEqual(setup);
      expect(await revisions.getLatestSettingsRevision(APP)).toEqual(before);
    });

    it('keeps unjoined public channels ineligible and refuses foreign accounts', async () => {
      const connected = await service.connect(context('connect'), input());
      calls = [];
      const page = await service.discover({
        appId: APP,
        providerAccountId: connected.providerAccountId!,
        cursor: 'requested-page',
        limit: 1,
      });
      expect(page.items).toEqual([expect.objectContaining({ joined: false })]);
      expect(page.nextCursor).toBe('next-page');
      expect(
        (
          await query(
            "SELECT * FROM conversations WHERE provider_account_id = $1 AND status = 'active'",
            [connected.providerAccountId],
          )
        ).rows,
      ).toEqual([]);
      const upstream = calls.filter(
        (url) => url.pathname === '/api/conversations.list',
      );
      expect(upstream).toHaveLength(1);
      expect(upstream[0]!.searchParams.get('cursor')).toBe('requested-page');
      expect(upstream[0]!.searchParams.get('limit')).toBe('200');
      discoveryPages = Array.from({ length: 5 }, (_, i) => ({
        names: [],
        nextCursor: 'more-' + i,
      }));
      expect(
        await service.discover({
          appId: APP,
          providerAccountId: connected.providerAccountId!,
          cursor: 'filtered-page',
          limit: 2,
        }),
      ).toEqual({ items: [], nextCursor: 'more-4' });
      await expect(
        service.discover({
          appId: 'other-app',
          providerAccountId: connected.providerAccountId!,
          limit: 2,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(async () =>
        service.discover({
          appId: APP,
          providerAccountId: connected.providerAccountId!,
          limit: 101,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
      await expect(async () =>
        service.discover({
          appId: APP,
          providerAccountId: connected.providerAccountId!,
          cursor: 'x'.repeat(2001),
          limit: 2,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
      await query(
        "INSERT INTO agents (id, app_id, name) VALUES ('agent:another-employee', $1, 'Another employee')",
        [APP],
      );
      await query(
        "UPDATE provider_accounts SET agent_id = 'agent:another-employee' WHERE id = $1",
        [connected.providerAccountId],
      );
      const callCount = calls.length;
      await expect(
        service.discover({
          appId: APP,
          providerAccountId: connected.providerAccountId!,
          limit: 2,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        service.join(context('other-employee'), {
          setupId: setup.id,
          expectedVersion: connected.setupVersion!,
          providerAccountId: connected.providerAccountId!,
          externalConversationId: CHANNEL,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(calls).toHaveLength(callCount);
    });

    it('reconnecting invalidates dependent progress and disables only the previous workspace', async () => {
      joined = true;
      const first = await service.connect(context('connect'), input());
      const saved = (await setups.getByAppId(APP))!;
      const selectedConversation = (
        await query(
          'SELECT id FROM conversations WHERE provider_account_id = $1',
          [first.providerAccountId],
        )
      ).rows[0].id as string;
      const assigned = await setups.updateChoices({
        appId: APP,
        setupId: setup.id,
        expectedVersion: saved.version,
        choices: {
          ...saved,
          conversationId: selectedConversation,
          assignmentChoiceFingerprint: 'saved-assignment-choice',
          assignmentVersion: saved.version,
        },
        now: new Date().toISOString(),
      });
      if (!assigned) throw new Error('Assignment choices were not saved');
      joined = false;
      // An incomplete first page does not revoke an already validated account.
      const unchanged = await service.connect(
        context('same-workspace'),
        input(assigned.version),
      );
      expect(unchanged.setupVersion).toBe(assigned.version);
      expect(await setups.getByAppId(APP)).toEqual(assigned);
      const second = await service.connect(context('reconnect'), {
        ...input(assigned.version),
        botToken: 'xoxb-replacement-secret',
      });
      expect(second.providerAccountId).not.toBe(first.providerAccountId);
      expect(await setups.getByAppId(APP)).toMatchObject({
        providerAccountId: second.providerAccountId,
        workspaceVersion: second.setupVersion,
        workspaceChoiceFingerprint: expect.any(String),
        assignmentChoiceFingerprint: null,
        assignmentVersion: null,
        conversationId: null,
        installationId: null,
        approverPersonId: null,
      });
      expect(
        await runtime.repositories.providerAccounts.getProviderAccount(
          first.providerAccountId as never,
        ),
      ).toMatchObject({ status: 'disabled' });
      expect(
        (await latest()).providerAccounts[first.providerAccountId!]!.status,
      ).toBe('disabled');
      const callCount = calls.length;
      await expect(
        service.join(context('previous-workspace'), {
          setupId: setup.id,
          expectedVersion: second.setupVersion!,
          providerAccountId: first.providerAccountId!,
          externalConversationId: CHANNEL,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(calls).toHaveLength(callCount);
    });

    it('retries failed joins and joins channels with the same setup version', async () => {
      const connected = await service.connect(context('connect'), input());
      expect(
        (
          await query(
            "SELECT * FROM conversations WHERE provider_account_id = $1 AND status = 'active'",
            [connected.providerAccountId],
          )
        ).rows,
      ).toEqual([]);
      const connectedSetup = await setups.getByAppId(APP);
      if (!connectedSetup) throw new Error('Missing connected setup');
      const assigned = await setups.updateChoices({
        appId: APP,
        setupId: setup.id,
        expectedVersion: connectedSetup.version,
        choices: {
          ...connectedSetup,
          assignmentChoiceFingerprint: 'saved-assignment-choice',
          assignmentVersion: connectedSetup.version + 1,
        },
        now: new Date().toISOString(),
      });
      if (!assigned) throw new Error('Assignment choices were not saved');
      const request = {
        setupId: setup.id,
        expectedVersion: assigned.version,
        providerAccountId: connected.providerAccountId!,
        externalConversationId: CHANNEL,
      };
      const beforeConfirmation = await durableWorkspace();
      const beforeJoinCalls = calls.filter(
        (url) => url.pathname === '/api/conversations.join',
      ).length;
      await expect(
        service.join(context('confirm-unjoined'), {
          ...request,
          confirmOnly: true,
        }),
      ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
      expect(await durableWorkspace()).toEqual(beforeConfirmation);
      expect(
        calls.filter((url) => url.pathname === '/api/conversations.join'),
      ).toHaveLength(beforeJoinCalls);
      joinError = 'missing_scope';
      await expect(
        service.join(context('join'), request),
      ).rejects.toMatchObject({ code: 'SLACK_MISSING_SCOPE' });
      expect(
        (
          await query(
            "SELECT * FROM onboarding_operations WHERE idempotency_key = 'join'",
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await query(
            "SELECT * FROM conversations WHERE provider_account_id = $1 AND status = 'active'",
            [connected.providerAccountId],
          )
        ).rows,
      ).toEqual([]);
      expect(await setups.getByAppId(APP)).toMatchObject({
        assignmentChoiceFingerprint: 'saved-assignment-choice',
        assignmentVersion: assigned.assignmentVersion,
        conversationId: null,
      });
      privateChannel = true;
      const joins = calls.filter(
        (url) => url.pathname === '/api/conversations.join',
      ).length;
      await expect(
        service.join(context('private'), request),
      ).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
        message: expect.stringMatching(/invite/i),
      });
      expect(
        calls.filter((url) => url.pathname === '/api/conversations.join'),
      ).toHaveLength(joins);
      privateChannel = false;
      joinError = undefined;
      const first = await service.join(context('join'), request);
      expect(first.setupVersion).toBe(assigned.version);
      const afterFirstJoin = await setups.getByAppId(APP);
      expect(afterFirstJoin).toMatchObject({
        version: assigned.version,
        assignmentChoiceFingerprint: 'saved-assignment-choice',
        assignmentVersion: assigned.assignmentVersion,
        conversationId: assigned.conversationId,
        installationId: assigned.installationId,
        approverPersonId: assigned.approverPersonId,
      });
      const afterJoin = calls.length;
      expect(await workspace().join(context('join'), request)).toEqual(first);
      expect(calls).toHaveLength(afterJoin);
      const secondRequest = {
        ...request,
        externalConversationId: SECOND_CHANNEL,
      };
      const second = await service.join(context('join-second'), secondRequest);
      expect(second.setupVersion).toBe(assigned.version);
      expect(await setups.getByAppId(APP)).toMatchObject({
        version: assigned.version,
        assignmentChoiceFingerprint: 'saved-assignment-choice',
        assignmentVersion: assigned.assignmentVersion,
        conversationId: assigned.conversationId,
        installationId: assigned.installationId,
        approverPersonId: assigned.approverPersonId,
      });
      expect(
        (
          await query(
            'SELECT id, status FROM conversations WHERE provider_account_id = $1 ORDER BY id',
            [connected.providerAccountId],
          )
        ).rows,
      ).toEqual([
        { id: first.conversationId, status: 'active' },
        { id: second.conversationId, status: 'active' },
      ]);
      expect(
        (
          await query(
            "SELECT * FROM onboarding_operations WHERE idempotency_key = 'join'",
          )
        ).rows,
      ).toHaveLength(1);
    });

    it('returns Slack membership Retry-After from the authenticated Join route', async () => {
      const connected = await service.connect(context('connect'), input());
      membershipRateLimit = '7';
      const api = await openOnboardingBrowserApi(
        runtime,
        {
          createOnboardingWorkspaceService: () => workspace(),
        } as ControlRouteContext,
        APP,
      );
      try {
        const response = await api.request(
          'POST',
          '/ui/api/onboarding/slack/channels/join',
          {
            expectedVersion: connected.setupVersion,
            providerAccountId: connected.providerAccountId,
            externalConversationId: CHANNEL,
          },
          'rate-limited-membership-check',
        );
        expect(response.status).toBe(429);
        expect(response.headers.get('retry-after')).toBe('7');
        expect(await response.json()).toMatchObject({
          error: {
            code: 'RATE_LIMITED',
            message: 'Slack is busy. Gantry will check again shortly.',
          },
        });
      } finally {
        await api.close();
      }
    });
  },
);
