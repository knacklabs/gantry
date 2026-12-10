import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PostgresOnboardingWorkspaceStore } from '@core/adapters/storage/postgres/repositories/onboarding/workspace-store.postgres.js';
import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { PostgresOnboardingSetupStore } from '@core/adapters/storage/postgres/repositories/onboarding/setup-store.postgres.js';
import { PostgresSettingsRevisionRepository } from '@core/adapters/storage/postgres/repositories/settings-revision-repository.postgres.js';
import { createRepositoryRuntimeSecretProvider } from '@core/adapters/credentials/repository-runtime-secret-provider.js';
import { OnboardingWorkspaceService } from '@core/application/onboarding/workspace-service.js';
import { OnboardingSetupService } from '@core/application/onboarding/setup-service.js';
import { RuntimeSecretConversationDiscovery } from '@core/channels/control-provider-catalog.js';
import { SlackSetupDiscoveryClient } from '@core/channels/slack/setup-discovery.js';
import { editOnboardingWorkspaceSettings } from '@core/config/settings/onboarding-workspace-settings.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import { parseRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { CURRENT_SETTINGS_READER_VERSION } from '@core/config/settings/settings-import-service.js';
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

const APP = 'default' as never;
const CHANNEL = 'C12345678';
const BOT = 'xoxb-onboarding-test-secret';
const APP_TOKEN = 'xapp-onboarding-test-secret';

// Storage owns durable retries/projection; W6 owns the browser flow and B6 the Slack protocol matrix.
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
    let privateChannel: boolean;
    let joinError: string | undefined;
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
      label: 'Workspace',
    });
    const query = (sql: string, values: unknown[] = []) =>
      runtime.service.pool.query(sql, values);
    const latest = async () => {
      const revision = await revisions.getLatestSettingsRevision(APP);
      if (!revision) throw new Error('Missing settings revision');
      return settingsFromRevisionDocument(revision.settingsDocument);
    };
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
      providerError = undefined;
      appError = undefined;
      joinError = undefined;
      calls = [];
      nextCursor = 'next-page';
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string | URL | Request) => {
          const endpoint = new URL(String(url));
          if (endpoint.origin !== 'https://slack.com')
            throw new Error('Unexpected provider host');
          calls.push(endpoint);
          if (endpoint.pathname === '/api/auth.test')
            return Response.json({
              ok: true,
              user_id: 'UBOT12345',
              team_id: 'T12345678',
              bot_id: 'BBOT12345',
            });
          if (endpoint.pathname === '/api/apps.connections.open')
            return Response.json(
              appError
                ? { ok: false, error: appError }
                : { ok: true, url: 'wss://example.invalid/socket' },
            );
          if (endpoint.pathname === '/api/conversations.list')
            return Response.json(
              providerError
                ? { ok: false, error: providerError }
                : {
                    ok: true,
                    channels: empty
                      ? []
                      : [{ id: CHANNEL, name: 'general', is_member: false }],
                    response_metadata: { next_cursor: nextCursor },
                  },
            );
          if (endpoint.pathname === '/api/conversations.info')
            return Response.json({
              ok: true,
              channel: {
                id: CHANNEL,
                name: 'general',
                is_member: false,
                is_private: privateChannel,
              },
            });
          if (endpoint.pathname === '/api/conversations.join')
            return Response.json(
              joinError
                ? { ok: false, error: joinError }
                : {
                    ok: true,
                    channel: { id: CHANNEL, name: 'general', is_member: true },
                  },
            );
          throw new Error(`Unexpected provider endpoint: ${endpoint.pathname}`);
        }),
      );
      service = workspace();
    }, 60_000);

    afterEach(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await runtime?.cleanup();
    });

    it('commits checked workspace, employee service identity, encrypted credentials and projected settings together', async () => {
      const result = await service.connect(context('connect'), input());
      const saved = await setups.getByAppId(APP);
      expect(saved).toMatchObject({
        providerAccountId: result.providerAccountId,
        workspaceVersion: result.setupVersion,
      });
      expect(saved?.workspaceChoiceFingerprint).toBeTruthy();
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
      const callCount = calls.length;
      expect(await workspace().connect(context('connect'), request)).toEqual(
        first,
      );
      expect(calls).toHaveLength(callCount);
      expect(
        await runtime.repositories.providerAccounts.listProviderAccounts(APP),
      ).toHaveLength(1);
      const revision = await revisions.getLatestSettingsRevision(APP);
      const unchanged = await service.connect(
        context('same-choice'),
        input(first.setupVersion),
      );
      expect(unchanged.providerAccountId).toBe(first.providerAccountId);
      expect(unchanged.setupVersion).toBe(first.setupVersion);
      expect(await revisions.getLatestSettingsRevision(APP)).toEqual(revision);
      await expect(
        service.connect(context('connect'), {
          ...request,
          botToken: 'xoxb-different-secret',
        }),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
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

    it('persists one bounded discovery page and refuses foreign accounts', async () => {
      const connected = await service.connect(context('connect'), input());
      calls = [];
      const page = await service.discover({
        appId: APP,
        providerAccountId: connected.providerAccountId!,
        cursor: 'requested-page',
        limit: 2,
      });
      expect(page.items).toEqual([expect.objectContaining({ joined: false })]);
      expect(page.nextCursor).toBe('next-page');
      const upstream = calls.filter(
        (url) => url.pathname === '/api/conversations.list',
      );
      expect(upstream).toHaveLength(1);
      expect(upstream[0]!.searchParams.get('cursor')).toBe('requested-page');
      expect(upstream[0]!.searchParams.get('limit')).toBe('2');
      empty = true;
      expect(
        await service.discover({
          appId: APP,
          providerAccountId: connected.providerAccountId!,
          cursor: 'filtered-page',
          limit: 2,
        }),
      ).toEqual({ items: [], nextCursor: 'next-page' });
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
      const second = await service.connect(context('reconnect'), {
        ...input(assigned.version),
        botToken: 'xoxb-replacement-secret',
      });
      expect(second.providerAccountId).not.toBe(first.providerAccountId);
      expect(await setups.getByAppId(APP)).toMatchObject({
        providerAccountId: second.providerAccountId,
        workspaceVersion: second.setupVersion,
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

    it('keeps failed and private joins retryable and replays a successful public join once', async () => {
      const connected = await service.connect(context('connect'), input());
      const request = {
        setupId: setup.id,
        expectedVersion: connected.setupVersion!,
        providerAccountId: connected.providerAccountId!,
        externalConversationId: CHANNEL,
      };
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
      expect(await setups.getByAppId(APP)).toMatchObject({
        assignmentVersion: null,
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
      await query(
        'UPDATE conversations SET id = $1 WHERE provider_account_id = $2',
        ['visible-channel-record', connected.providerAccountId],
      );
      const first = await service.join(context('join'), request);
      const afterJoin = calls.length;
      expect(await workspace().join(context('join'), request)).toEqual(first);
      expect(calls).toHaveLength(afterJoin);
      expect(first.conversationId).toBe('visible-channel-record');
      expect(
        (
          await query(
            "SELECT * FROM onboarding_operations WHERE idempotency_key = 'join'",
          )
        ).rows,
      ).toHaveLength(1);
    });
  },
);
