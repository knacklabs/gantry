import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  handleBrowserChannelAccountRoutes,
  isBrowserChannelAccountsPath,
} from '@core/control/server/routes/browser-channel-accounts.js';

const repoRoot = path.resolve(
  new URL('../../../../../..', import.meta.url).pathname,
);
const source = fs.readFileSync(
  path.join(
    repoRoot,
    'apps/core/src/control/server/routes/browser-channel-accounts.ts',
  ),
  'utf8',
);

it('exposes session-bound channel account reads and guarded write-only creation', () => {
  expect(isBrowserChannelAccountsPath('/ui/api/channel-providers')).toBe(true);
  expect(isBrowserChannelAccountsPath('/ui/api/channel-accounts')).toBe(true);
  expect(isBrowserChannelAccountsPath('/ui/api/conversations')).toBe(true);
  expect(
    isBrowserChannelAccountsPath(
      '/ui/api/conversations/conversation%3Aslack%3AC123/approvers/verify',
    ),
  ).toBe(true);
  expect(
    isBrowserChannelAccountsPath(
      '/ui/api/conversations/conversation%3Aslack%3AC123/members',
    ),
  ).toBe(true);
  expect(
    isBrowserChannelAccountsPath(
      '/ui/api/agents/agent%3Aone/conversation-installs',
    ),
  ).toBe(true);
  expect(isBrowserChannelAccountsPath('/ui/api/channel-accounts/one')).toBe(
    false,
  );
  expect(source).toContain('activeSession(req, settings.authentication.mode)');
  expect(source).toContain("'providers:read'");
  expect(source).toContain("'conversations:read'");
  expect(source).toContain("'agents:admin'");
  expect(source).toContain("'providers:admin'");
  expect(source).toContain('requireBrowserMutationSession');
  expect(source).toContain('isCanonicalBrowserOrigin');
  expect(source).toContain('isRecentlyReauthenticated');
  expect(source).toContain('new CapabilitySecretService');
  expect(source).toContain('gantryRuntimeSecretRef(name)');
  expect(source).toContain(
    'credentialKeys: Object.keys(account.runtimeSecretRefs)',
  );
  expect(source).not.toContain('runtimeSecretRefs: account.runtimeSecretRefs');
  expect(source).not.toContain('authorizeControlRequest(');
});

const discoveryMocks = vi.hoisted(() => ({
  session: vi.fn(async () => ({
    appId: 'app',
    userId: 'admin',
    role: 'administrator',
  })),
  account: {
    id: 'account/one',
    appId: 'app',
    providerId: 'slack',
    status: 'active',
    runtimeSecretRefs: { bot_token: 'env:SLACK_BOT_TOKEN' },
  },
  agent: { id: 'agent:mara', appId: 'app', name: 'Mara Support' },
  save: vi.fn(),
}));
vi.mock('@core/control/server/routes/browser-auth.js', () => ({
  requireBrowserMutationSession: discoveryMocks.session,
  activeSession: discoveryMocks.session,
}));
vi.mock('@core/adapters/storage/postgres/runtime-store.js', () => ({
  getRuntimeStorage: () => ({
    repositories: {
      agents: { getAgent: vi.fn(async () => discoveryMocks.agent) },
      providerAccounts: {
        getProviderAccount: vi.fn(async () => discoveryMocks.account),
      },
      conversations: {
        listConversations: vi.fn(async () => [
          {
            id: 'conversation',
            providerAccountId: 'account/one',
            kind: 'channel',
            title: 'general',
            status: 'active',
            createdAt: '2026-12-09T00:00:00.000Z',
            updatedAt: '2026-12-09T00:00:00.000Z',
          },
        ]),
        getConversationByExternalRef: vi.fn(async () => null),
        saveConversation: discoveryMocks.save,
      },
    },
  }),
}));
vi.mock(
  '@core/adapters/credentials/repository-runtime-secret-provider.js',
  () => ({
    createRepositoryRuntimeSecretProvider: () => ({
      getOptionalSecret: () => 'xoxb-test',
    }),
  }),
);
afterEach(() => {
  vi.unstubAllGlobals();
  discoveryMocks.save.mockClear();
});

async function browserDiscovery(
  body: unknown,
  method = 'POST',
  pathname = method === 'GET'
    ? '/ui/api/conversations'
    : '/ui/api/channel-accounts/account%2Fone/discover-conversations',
) {
  const req = Readable.from([
    Buffer.from(JSON.stringify(body)),
  ]) as IncomingMessage;
  req.method = method;
  req.headers = {};
  let payload = '';
  const res = {
    statusCode: 0,
    end: (value: string) => {
      payload = value;
    },
    setHeader: vi.fn(),
  } as unknown as ServerResponse;
  await handleBrowserChannelAccountRoutes(req, res, {} as never, pathname, {
    authentication: { mode: 'local', canonicalOrigin: 'http://localhost' },
  });
  return { status: res.statusCode, body: payload ? JSON.parse(payload) : null };
}

it('passes an explicit browser page through to Slack and returns joined markers and the cursor', async () => {
  const fetch = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          ok: true,
          channels: [{ id: 'C12345678', name: 'general', is_member: false }],
          response_metadata: { next_cursor: 'more' },
        }),
      ),
  );
  vi.stubGlobal('fetch', fetch);
  const result = await browserDiscovery({ cursor: 'page/one', limit: 2 });
  expect(result).toMatchObject({
    status: 200,
    body: {
      nextCursor: 'more',
      conversations: [
        { providerAccountId: 'account/one', joined: false, title: 'general' },
      ],
    },
  });
  expect(fetch).toHaveBeenCalledOnce();
  expect(
    new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get('cursor'),
  ).toBe('page/one');
});

it('rejects invalid browser pages before Slack and preserves typed empty and scope errors', async () => {
  const fetch = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true, channels: [] })),
  );
  vi.stubGlobal('fetch', fetch);
  expect(await browserDiscovery({ limit: 0 })).toMatchObject({
    status: 400,
    body: { error: { code: 'INVALID_REQUEST' } },
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(await browserDiscovery({})).toMatchObject({
    status: 400,
    body: { error: { code: 'CONVERSATION_DISCOVERY_EMPTY' } },
  });
  fetch.mockImplementationOnce(
    async () =>
      new Response(JSON.stringify({ ok: false, error: 'missing_scope' })),
  );
  expect(await browserDiscovery({})).toMatchObject({
    status: 400,
    body: { error: { code: 'SLACK_MISSING_SCOPE' } },
  });
  expect(discoveryMocks.save).not.toHaveBeenCalled();
});

it('does not discover before browser authorization or for another app account', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  discoveryMocks.session.mockResolvedValueOnce(null as never);
  await browserDiscovery({});
  expect(fetch).not.toHaveBeenCalled();
  discoveryMocks.account.appId = 'other';
  try {
    expect(await browserDiscovery({})).toMatchObject({
      status: 403,
      body: { error: { code: 'FORBIDDEN' } },
    });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    discoveryMocks.account.appId = 'app';
  }
});

it('keeps the existing browser conversation listing shape', async () => {
  expect(await browserDiscovery({}, 'GET')).toEqual({
    status: 200,
    body: {
      conversations: [
        {
          id: 'conversation',
          providerAccountId: 'account/one',
          kind: 'channel',
          title: 'general',
          status: 'active',
          createdAt: '2026-12-09T00:00:00.000Z',
          updatedAt: '2026-12-09T00:00:00.000Z',
        },
      ],
    },
  });
});

it('refuses the channel app link for viewers, another app employee and providers without one', async () => {
  const manifestPath =
    '/ui/api/agents/agent%3Amara/channel-app-manifests/slack';
  discoveryMocks.session.mockResolvedValueOnce({
    appId: 'app',
    userId: 'viewer',
    role: 'viewer',
  });
  expect(await browserDiscovery(null, 'GET', manifestPath)).toMatchObject({
    status: 403,
    body: { error: { code: 'FORBIDDEN' } },
  });
  discoveryMocks.agent.appId = 'other';
  try {
    expect(await browserDiscovery(null, 'GET', manifestPath)).toMatchObject({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'Agent not found.' } },
    });
  } finally {
    discoveryMocks.agent.appId = 'app';
  }
  expect(
    await browserDiscovery(
      null,
      'GET',
      '/ui/api/agents/agent%3Amara/channel-app-manifests/telegram',
    ),
  ).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } });
});
