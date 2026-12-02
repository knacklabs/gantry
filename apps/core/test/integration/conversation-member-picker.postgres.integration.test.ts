import { once } from 'node:events';
import { createServer } from 'node:http';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
} from '@core/config/settings/runtime-settings.js';
import { handleBrowserChannelAccountRoutes } from '@core/control/server/routes/browser-channel-accounts.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import type { AppId } from '@core/domain/app/app.js';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

maybeDescribe('conversation member picker (Postgres)', () => {
  it('the agent-create member picker still lists selectable members', async () => {
    vi.stubEnv(
      'SECRET_ENCRYPTION_KEY',
      Buffer.alloc(32, 23).toString('base64'),
    );
    const runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'member_picker',
    });
    const appId = 'default' as AppId;
    const now = new Date().toISOString();
    const settings = createDefaultRuntimeSettings();
    ensureConfiguredAgent(settings, {
      agentId: 'picker_agent',
      agentFolder: 'picker_agent',
      agentName: 'Picker',
    });
    settings.providers.slack.enabled = true;
    settings.providerAccounts.picker_slack = {
      agentId: 'picker_agent',
      provider: 'slack',
      label: 'Picker Slack',
      runtimeSecretRefs: { bot_token: 'gantry-secret:PICKER_SLACK_TOKEN' },
    };
    let server: ReturnType<typeof createServer> | undefined;
    try {
      await new SettingsDesiredStateService({
        ops: runtime.ops,
        repositories: runtime.repositories,
        clock: { now: () => now },
      }).reconcile(settings);
      await runtime.repositories.capabilitySecrets.upsertSecret({
        appId,
        name: 'PICKER_SLACK_TOKEN',
        value: 'picker-test-token',
      });
      const conversationId = 'conversation:picker_slack:C123' as never;
      await runtime.repositories.conversations.saveConversation({
        id: conversationId,
        appId,
        providerAccountId: 'picker_slack' as never,
        externalRef: { kind: 'conversation', value: 'C123' },
        kind: 'channel',
        title: 'Picker room',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const authentication = new PostgresAuthenticationRepository(
        runtime.service.db,
      );
      const userId = await authentication.ensureLocalAdministrator(appId, now);
      const token = 'picker-browser-session';
      const expires = new Date(Date.now() + 60_000).toISOString();
      await authentication.createBrowserSession({
        appId,
        userId,
        sessionHash: hashAuthToken(token),
        csrfHash: hashAuthToken('picker-csrf'),
        idleExpiresAt: expires,
        absoluteExpiresAt: expires,
        now,
      });
      const otherAppId = 'app:other' as AppId;
      await runtime.repositories.apps.saveApp({
        id: otherAppId,
        slug: 'other',
        name: 'Other App',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      const otherUserId = await authentication.ensureLocalAdministrator(
        otherAppId,
        now,
      );
      await authentication.createBrowserSession({
        appId: otherAppId,
        userId: otherUserId,
        sessionHash: hashAuthToken('other-picker-session'),
        csrfHash: hashAuthToken('other-picker-csrf'),
        idleExpiresAt: expires,
        absoluteExpiresAt: expires,
        now,
      });
      server = createServer((req, res) => {
        const url = new URL(req.url!, settings.authentication.canonicalOrigin);
        void handleBrowserChannelAccountRoutes(
          req,
          res,
          {} as ControlRouteContext,
          url.pathname,
          settings,
        ).catch(() => {
          res.statusCode = 500;
          res.end();
        });
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing test server address');
      const baseUrl = `http://127.0.0.1:${address.port}`;
      settings.authentication.canonicalOrigin = baseUrl;
      const upstream = vi.fn((url: URL) =>
        Response.json(
          url.searchParams.get('cursor')
            ? { ok: true, members: ['U_SECOND'] }
            : {
                ok: true,
                members: ['U_FIRST'],
                response_metadata: { next_cursor: 'page-2' },
              },
        ),
      );
      const actualFetch = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const url = new URL(String(input));
          return url.hostname === 'slack.com'
            ? Promise.resolve(upstream(url))
            : actualFetch(input, init);
        },
      );
      const path = `/ui/api/conversations/${encodeURIComponent(conversationId)}/members?limit=1`;
      const headers = { cookie: `gantry_session=${token}` };
      const first = await fetch(`${baseUrl}${path}`, { headers });
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({
        members: ['U_FIRST'],
        nextCursor: 'page-2',
      });
      expect(
        upstream.mock.calls.map(([url]) => ({
          limit: url.searchParams.get('limit'),
          cursor: url.searchParams.get('cursor'),
        })),
      ).toEqual([{ limit: '1', cursor: null }]);
      const second = await fetch(`${baseUrl}${path}&cursor=page-2`, {
        headers,
      });
      expect(second.status).toBe(200);
      expect(await second.json()).toEqual({
        members: ['U_SECOND'],
        nextCursor: null,
      });
      expect(upstream).toHaveBeenCalledTimes(2);
      expect(upstream.mock.calls[1]![0].searchParams.get('limit')).toBe('1');
      expect(upstream.mock.calls[1]![0].searchParams.get('cursor')).toBe(
        'page-2',
      );
      expect((await fetch(`${baseUrl}${path}`)).status).toBe(401);
      expect(
        (
          await fetch(`${baseUrl}${path.replace('limit=1', 'limit=0')}`, {
            headers,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(`${baseUrl}${path}`, {
            headers: { cookie: 'gantry_session=other-picker-session' },
          })
        ).status,
      ).toBe(404);
      expect(upstream).toHaveBeenCalledTimes(2);
    } finally {
      if (server)
        await new Promise<void>((resolve, reject) =>
          server!.close((error) => (error ? reject(error) : resolve())),
        );
      await runtime.cleanup();
    }
  }, 60_000);
});
