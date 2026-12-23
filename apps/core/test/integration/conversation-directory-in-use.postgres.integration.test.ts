import { once } from 'node:events';
import { createServer, type Server } from 'node:http';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { handleBrowserControlRoutes } from '@core/control/server/browser-route-dispatch.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import type { AppId } from '@core/domain/app/app.js';

import {
  seedConversationDirectory,
  type ConversationDirectoryFixture,
} from '../harness/conversation-directory-seed.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import { saveMessages } from '../harness/conversation-messages-seed.js';
import { seedPeopleRoles } from '../harness/people-roles-seed.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const APP_ID = 'default' as AppId;

type ListedConversation = {
  id: string;
  chatApp: { id: string; label: string } | null;
  workspace: string | null;
  employees: { name: string }[];
};

maybeDescribe('Conversation directory (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  let server: Server;
  let baseUrl: string;
  let directory: ConversationDirectoryFixture;

  beforeEach(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'conversation_in_use',
    });
    _setRuntimeStorageForTest(runtime.storageRuntime);
    const now = new Date().toISOString();
    const roles = await seedPeopleRoles(runtime, { appId: APP_ID });
    directory = await seedConversationDirectory(runtime, roles, {
      appId: APP_ID,
    });
    // Discovery saves channels with no AI employee and no messages.
    for (const [id, title] of [
      ['conversation:discovered:empty', 'random'],
      ['conversation:discovered:talked', 'talked'],
    ] as const)
      await runtime.repositories.conversations.saveConversation({
        id: id as never,
        appId: APP_ID,
        providerAccountId:
          'channel-providerAccount:people-roles:slack' as never,
        externalRef: { kind: 'conversation', value: id },
        kind: 'channel',
        title,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      } as never);
    await saveMessages(runtime, [
      {
        id: 'discovered-talked-1',
        conversationId: 'conversation:discovered:talked',
        direction: 'inbound',
        text: 'Hello',
        createdAt: now,
      },
    ]);
    const auth = new PostgresAuthenticationRepository(runtime.service.db);
    await auth.createBrowserSession({
      appId: APP_ID,
      userId: await auth.ensureLocalAdministrator(APP_ID, now),
      sessionHash: hashAuthToken('admin-session'),
      csrfHash: hashAuthToken('csrf'),
      idleExpiresAt: new Date(Date.now() + 300_000).toISOString(),
      absoluteExpiresAt: new Date(Date.now() + 300_000).toISOString(),
      now,
    });
    const settings = createDefaultRuntimeSettings();
    const ctx = { runtimeHome: runtime.artifactRoot } as ControlRouteContext;
    server = createServer((req, res) => {
      const url = new URL(req.url!, baseUrl);
      void handleBrowserControlRoutes({
        req,
        res,
        ctx,
        url,
        pathname: url.pathname,
        getSettings: () => settings,
      })
        .then((handled) => {
          if (!handled) {
            res.statusCode = 404;
            res.end();
          }
        })
        .catch((error: unknown) => {
          res.statusCode = 500;
          res.end(String(error));
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing test server address');
    baseUrl = `http://127.0.0.1:${address.port}`;
    settings.authentication.canonicalOrigin = baseUrl;
  }, 60_000);

  afterEach(async () => {
    try {
      if (server?.listening)
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
    } finally {
      if (runtime) await runtime.cleanup();
    }
  });

  it('lists only conversations with an installed AI employee or stored messages', async () => {
    const ids = async (query: string) => {
      const response = await fetch(`${baseUrl}/ui/api/conversations${query}`, {
        headers: { cookie: 'gantry_session=admin-session' },
      });
      expect(response.status, await response.clone().text()).toBe(200);
      const { conversations } = (await response.json()) as {
        conversations: { id: string }[];
      };
      return conversations.map((item) => item.id);
    };
    const inUse = await ids('?includeInactive=true&inUseOnly=true');
    expect(inUse).toContain(directory.supportEscalations.id);
    expect(inUse).toContain(directory.dealRoom.id);
    expect(inUse).toContain('conversation:discovered:talked');
    expect(inUse).not.toContain('conversation:discovered:empty');
    expect(inUse).not.toContain(directory.lenaOps.id);
    // Discovery lookups still see every saved channel.
    expect(await ids('?includeInactive=true')).toContain(
      'conversation:discovered:empty',
    );
  });
});
