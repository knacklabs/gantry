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

type SlackCall = {
  method: string;
  limit: string | null;
  cursor: string | null;
};

const slackPeople = [
  {
    id: 'U_FIRST',
    real_name: 'Alex Morgan',
    profile: { image_72: 'https://avatars.example/alex.png' },
  },
  { id: 'U_SECOND', real_name: 'Robin Lee' },
  { id: 'UBOTSELF1' },
];

async function withPickerServer(
  run: (context: {
    baseUrl: string;
    headers: { cookie: string };
    conversationId: string;
    calls: SlackCall[];
    pool: { query: (text: string, values: unknown[]) => Promise<unknown> };
  }) => Promise<void>,
) {
  vi.stubEnv('SECRET_ENCRYPTION_KEY', Buffer.alloc(32, 23).toString('base64'));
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
    const conversationId = 'conversation:picker_slack:C123';
    await runtime.repositories.conversations.saveConversation({
      id: conversationId as never,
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
    const expires = new Date(Date.now() + 60_000).toISOString();
    await authentication.createBrowserSession({
      appId,
      userId,
      sessionHash: hashAuthToken('picker-browser-session'),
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
    await authentication.createBrowserSession({
      appId: otherAppId,
      userId: await authentication.ensureLocalAdministrator(otherAppId, now),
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
        {
          syncSettingsFromProjection: async () => {},
        } as unknown as ControlRouteContext,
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
    const calls: SlackCall[] = [];
    const actualFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.hostname !== 'slack.com') return actualFetch(input, init);
        const method = url.pathname.replace('/api/', '');
        calls.push({
          method,
          limit: url.searchParams.get('limit'),
          cursor: url.searchParams.get('cursor'),
        });
        if (method === 'auth.test')
          return Promise.resolve(
            Response.json({ ok: true, user_id: 'UBOTSELF1' }),
          );
        if (method === 'users.list')
          return Promise.resolve(
            Response.json({ ok: true, members: slackPeople }),
          );
        return Promise.resolve(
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
      },
    );
    await run({
      baseUrl,
      headers: { cookie: 'gantry_session=picker-browser-session' },
      conversationId,
      calls,
      pool: runtime.service.pool,
    });
  } finally {
    if (server)
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => (error ? reject(error) : resolve())),
      );
    await runtime.cleanup();
  }
}

const memberCalls = (calls: SlackCall[]) =>
  calls.filter((call) => call.method === 'conversations.members');

maybeDescribe('conversation member picker (Postgres)', () => {
  it("lists a conversation's members by name with the next page cursor", async () => {
    await withPickerServer(
      async ({ baseUrl, headers, conversationId, calls }) => {
        const path = `${baseUrl}/ui/api/conversations/${encodeURIComponent(conversationId)}/members?limit=1`;
        const first = await fetch(path, { headers });
        expect(first.status).toBe(200);
        expect(await first.json()).toEqual({
          members: [
            {
              externalUserId: 'U_FIRST',
              displayName: 'Alex Morgan',
              avatarUrl: 'https://avatars.example/alex.png',
            },
          ],
          namesStatus: 'shown',
          nextCursor: 'page-2',
        });
        const second = await fetch(`${path}&cursor=page-2`, { headers });
        expect(second.status).toBe(200);
        expect(await second.json()).toEqual({
          members: [{ externalUserId: 'U_SECOND', displayName: 'Robin Lee' }],
          namesStatus: 'shown',
          nextCursor: null,
        });
        expect(memberCalls(calls)).toEqual([
          { method: 'conversations.members', limit: '1', cursor: null },
          { method: 'conversations.members', limit: '1', cursor: 'page-2' },
        ]);
        expect((await fetch(path)).status).toBe(401);
        expect(
          (
            await fetch(
              `${baseUrl}/ui/api/conversations/${encodeURIComponent(conversationId)}/members?limit=1&other=1`,
              { headers },
            )
          ).status,
        ).toBe(400);
        expect(
          (
            await fetch(path, {
              headers: { cookie: 'gantry_session=other-picker-session' },
            })
          ).status,
        ).toBe(404);
      },
    );
  }, 60_000);

  it("names a conversation's saved approvers", async () => {
    await withPickerServer(
      async ({ baseUrl, headers, conversationId, calls, pool }) => {
        const path = `${baseUrl}/ui/api/conversations/${encodeURIComponent(conversationId)}/approvers`;
        expect(await (await fetch(path, { headers })).json()).toEqual({
          approvers: [],
          namesStatus: 'shown',
        });
        const saved = await fetch(path, {
          method: 'PUT',
          headers: {
            ...headers,
            origin: baseUrl,
            'x-csrf-token': 'picker-csrf',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ userIds: ['U_SECOND', 'U_FIRST'] }),
        });
        expect(saved.status).toBe(200);
        const named = await fetch(path, { headers });
        expect(named.status).toBe(200);
        expect(await named.json()).toEqual({
          approvers: [
            {
              externalUserId: 'U_FIRST',
              displayName: 'Alex Morgan',
              avatarUrl: 'https://avatars.example/alex.png',
            },
            { externalUserId: 'U_SECOND', displayName: 'Robin Lee' },
          ],
          namesStatus: 'shown',
        });

        // A viewer may not read named people or reload Slack's directory.
        await pool.query(
          "UPDATE console_access_grants SET role = 'viewer' WHERE app_id = $1",
          ['default'],
        );
        const slackCallsBefore = calls.length;
        for (const suffix of ['', '?refresh=1'])
          expect((await fetch(path + suffix, { headers })).status).toBe(403);
        expect(calls).toHaveLength(slackCallsBefore);
      },
    );
  }, 60_000);

  it('refuses a member page size outside 1 to 100 before calling Slack', async () => {
    await withPickerServer(
      async ({ baseUrl, headers, conversationId, calls }) => {
        const path = `${baseUrl}/ui/api/conversations/${encodeURIComponent(conversationId)}/members`;
        for (const limit of ['0', '101', '1.5', 'many'])
          expect(
            (await fetch(`${path}?limit=${limit}`, { headers })).status,
          ).toBe(400);
        expect(calls).toEqual([]);
        expect((await fetch(`${path}?limit=100`, { headers })).status).toBe(
          200,
        );
      },
    );
  }, 60_000);
});
