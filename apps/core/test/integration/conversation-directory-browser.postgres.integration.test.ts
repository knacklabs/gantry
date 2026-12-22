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
      schemaPrefix: 'conversation_directory',
    });
    _setRuntimeStorageForTest(runtime.storageRuntime);
    const now = new Date().toISOString();
    const roles = await seedPeopleRoles(runtime, { appId: APP_ID });
    directory = await seedConversationDirectory(runtime, roles, {
      appId: APP_ID,
    });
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

  it('lists each conversation with its chat app, its workspace when known and its active AI employees once, counting routed chats', async () => {
    const response = await fetch(
      `${baseUrl}/ui/api/conversations?includeInactive=true`,
      { headers: { cookie: 'gantry_session=admin-session' } },
    );
    expect(response.status, await response.clone().text()).toBe(200);
    const { conversations } = (await response.json()) as {
      conversations: ListedConversation[];
    };
    const byId = new Map(conversations.map((item) => [item.id, item]));
    const names = (id: string) =>
      byId.get(id)?.employees.map((employee) => employee.name);

    expect(byId.get(directory.supportEscalations.id)).toMatchObject({
      chatApp: { id: 'slack', label: 'Slack' },
      workspace: 'KnackLabs Rolecheck',
    });
    expect(names(directory.supportEscalations.id)).toEqual([
      'Donna Rolecheck',
      'Harvey Rolecheck',
    ]);
    // Donna is installed twice in the direct chat and is listed once.
    expect(names(directory.directChat.id)).toEqual(['Donna Rolecheck']);
    // The route row counts; a disabled install and a deleted employee do not.
    expect(names(directory.dealRoom.id)).toEqual(['Harvey Rolecheck']);
    expect(byId.get(directory.lenaOps.id)).toMatchObject({
      chatApp: { id: 'telegram', label: 'Telegram' },
      workspace: null,
      employees: [],
    });
    expect(byId.get(directory.oldImports.id)).toMatchObject({
      chatApp: null,
      workspace: null,
      employees: [],
    });
  });
});
