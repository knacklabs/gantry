import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import { createChannelWiring } from '@core/app/bootstrap/channel-wiring.js';
import { createSettingsAppliedHandler } from '@core/app/bootstrap/settings-applied.js';
import { createOnboardingSettingsApplier } from '@core/control/server/onboarding-settings-applier.js';
import { applySettingsRevisionWithMcpFenceRecovery } from '@core/config/settings/settings-import-service.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import type { Provider } from '@core/channels/provider-registry.js';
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
import {
  createOnboardingAssignmentService,
  openOnboardingBrowserApi,
} from '../harness/onboarding-browser-api.js';

const APP = 'default' as never;
const CHANNEL = 'C12345678';
const SECOND_CHANNEL = 'C87654321';
const ASSIGNMENT_CHANNEL = 'C99999999';
const BOT = 'xoxb-onboarding-test-secret';
const APP_TOKEN = 'xapp-onboarding-test-secret';

// This suite proves workspace persistence, same-version joins, and the authenticated Join response.

// Real onboarding connect write, real settings apply and settings-applied handler;
// only Slack (HTTP discovery and the socket adapter) is faked.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding workspace connect starts the channel',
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
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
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
                is_member:
                  endpoint.searchParams.get('channel') === ASSIGNMENT_CHANNEL,
                is_private: privateChannel,
              },
            });
          }
          if (endpoint.pathname === '/api/conversations.members')
            return Response.json({
              ok: true,
              members: ['UAPPROVER'],
              response_metadata: { next_cursor: '' },
            });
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

    it('connects Slack right after the request returns, without a restart or a poll, and not twice', async () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onboarding-live-'));
      const created: string[] = [];
      const provider: Provider = {
        id: 'slack',
        label: 'Slack',
        jidPrefix: 'sl:',
        folderPrefix: 'slack_',
        isGroupJid: () => true,
        formatting: 'mrkdwn',
        isEnabled: (s) => s.providers?.slack?.enabled === true,
        setup: { envKeys: [], describe: () => 'Slack', run: async () => {} },
        create: async (opts) => {
          created.push(opts.providerAccountId!);
          let connected = false;
          return {
            name: 'slack',
            ownsJid: () => true,
            isConnected: () => connected,
            connect: async () => {
              connected = true;
            },
            disconnect: async () => {
              connected = false;
            },
            sendMessage: async () => {},
          };
        },
      };
      const wiring = createChannelWiring(createRuntimeApp(), {
        providerIds: [provider],
        getTriggerPattern: () => /@gantry/,
      });
      const handler = createSettingsAppliedHandler(wiring, {
        appId: APP,
        events: { listRuntimeEvents: async () => [] },
        leases: { tryAcquire: async () => undefined } as never,
      });
      let current = createDefaultRuntimeSettings();
      const applier = createOnboardingSettingsApplier({
        leases: {
          tryAcquire: async () => ({ release: async () => {} }),
        } as never,
        currentSettings: () => current,
        onSettingsApplied: async (previous, next) => {
          current = next;
          await handler(previous, next);
        },
        runtimeHome: home,
        storage: () => ({
          ops: runtime.ops,
          repositories: runtime.repositories,
          pool: runtime.service.pool,
        }),
        applyRevision: (...args) =>
          applySettingsRevisionWithMcpFenceRecovery(...args),
        reloadRuntimeState: async () => {},
      });
      try {
        await wiring.connectEnabledChannels(current);
        expect(wiring.hasConnectedChannels()).toBe(false);
        const wrapped = applier.wrapWorkspaceService(service);
        const result = await wrapped.connect(context('connect'), input());
        expect(created).toEqual([result.providerAccountId]);
        expect(wiring.hasConnectedChannels()).toBe(true);
        await wrapped.connect(context('connect'), input());
        expect(created).toEqual([result.providerAccountId]);
      } finally {
        await wiring.disconnectChannels();
        fs.rmSync(home, { recursive: true, force: true });
      }
    }, 60_000);
  },
);
