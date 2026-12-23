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

// Slack's list: three pages, and only the third holds a "project" match.
const slackPages: Record<string, unknown> = {
  first: {
    channels: [
      { id: 'C00000001', name: 'general', is_member: true },
      { id: 'C00000002', name: 'random', is_member: true },
    ],
    response_metadata: { next_cursor: 'second' },
  },
  second: {
    channels: [{ id: 'C00000003', name: 'support', is_member: true }],
    response_metadata: { next_cursor: 'third' },
  },
  third: {
    channels: [
      {
        id: 'G00000004',
        name: 'project-alpha',
        is_member: false,
        is_private: true,
      },
      { id: 'C00000005', name: 'project-beta', is_member: true },
    ],
    response_metadata: { next_cursor: '' },
  },
};

async function start() {
  vi.stubEnv('SECRET_ENCRYPTION_KEY', Buffer.alloc(32, 29).toString('base64'));
  const runtime = await createPostgresIntegrationRuntime({
    schemaPrefix: 'conversation_search',
  });
  const appId = 'default' as AppId;
  const now = new Date().toISOString();
  const settings = createDefaultRuntimeSettings();
  ensureConfiguredAgent(settings, {
    agentId: 'search_agent',
    agentFolder: 'search_agent',
    agentName: 'Searcher',
  });
  settings.providers.slack.enabled = true;
  settings.providerAccounts.search_slack = {
    agentId: 'search_agent',
    provider: 'slack',
    label: 'Search Slack',
    runtimeSecretRefs: { bot_token: 'gantry-secret:SEARCH_SLACK_TOKEN' },
  };
  await new SettingsDesiredStateService({
    ops: runtime.ops,
    repositories: runtime.repositories,
    clock: { now: () => now },
  }).reconcile(settings);
  await runtime.repositories.capabilitySecrets.upsertSecret({
    appId,
    name: 'SEARCH_SLACK_TOKEN',
    value: 'xoxb-search-test',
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
    sessionHash: hashAuthToken('search-session'),
    csrfHash: hashAuthToken('search-csrf'),
    idleExpiresAt: expires,
    absoluteExpiresAt: expires,
    now,
  });
  const server = createServer((req, res) => {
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
  const slackCalls: (string | null)[] = [];
  const actualFetch = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname !== 'slack.com') return actualFetch(input, init);
      const cursor = url.searchParams.get('cursor');
      slackCalls.push(cursor);
      return Promise.resolve(
        Response.json({
          ok: true,
          ...(slackPages[cursor ?? 'first'] as object),
        }),
      );
    },
  );
  const search = (body: unknown) =>
    fetch(
      `${baseUrl}/ui/api/channel-accounts/search_slack/discover-conversations`,
      {
        method: 'POST',
        headers: {
          cookie: 'gantry_session=search-session',
          origin: baseUrl,
          'x-csrf-token': 'search-csrf',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    );
  async function stop() {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await runtime.cleanup();
  }
  return { runtime, appId, search, slackCalls, stop };
}

maybeDescribe('browser conversation search (Postgres)', () => {
  it('finds matching conversations across Slack pages, saves them and returns privacy and membership', async () => {
    const f = await start();
    try {
      const response = await f.search({ query: '  #Project', limit: 2 });
      expect(response.status).toBe(200);
      const page = await response.json();
      expect(page.nextCursor).toBeNull();
      expect(
        page.conversations.map(
          (item: { title: string; joined: boolean; isPrivate: boolean }) => [
            item.title,
            item.joined,
            item.isPrivate,
          ],
        ),
      ).toEqual([
        ['project-alpha', false, true],
        ['project-beta', true, false],
      ]);
      // The scan read all three Slack pages to reach the two matches.
      expect(f.slackCalls).toEqual([null, 'second', 'third']);
      const saved =
        await f.runtime.repositories.conversations.getConversationByExternalRef(
          {
            appId: f.appId,
            providerId: 'slack' as never,
            providerAccountId: 'search_slack' as never,
            externalConversationId: 'G00000004',
          },
        );
      expect(saved).toMatchObject({
        id: page.conversations[0].id,
        title: 'project-alpha',
      });
    } finally {
      await f.stop();
    }
  }, 60_000);

  it('returns an empty page when a search matches nothing', async () => {
    const f = await start();
    try {
      const response = await f.search({ query: 'zzz', limit: 20 });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        conversations: [],
        nextCursor: null,
      });
      expect(f.slackCalls).toEqual([null, 'second', 'third']);
    } finally {
      await f.stop();
    }
  }, 60_000);

  it('refuses a search longer than 80 characters before calling Slack', async () => {
    const f = await start();
    try {
      const response = await f.search({ query: 'a'.repeat(81), limit: 20 });
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_REQUEST');
      expect(f.slackCalls).toEqual([]);
    } finally {
      await f.stop();
    }
  }, 60_000);
});
