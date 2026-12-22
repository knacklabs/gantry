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
  saveMessages,
  seedSenderMessages,
} from '../harness/conversation-messages-seed.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import {
  seedPeopleRoles,
  type PeopleRolesFixture,
} from '../harness/people-roles-seed.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const APP_ID = 'default' as AppId;

type ListedMessage = {
  id: string;
  sender: string;
  senderKind: 'agent' | 'person';
  isApprover: boolean;
  agentName: string | null;
  text: string;
  workingNotes: string | null;
  workingSteps: { label: string; status: string }[];
};

maybeDescribe('Conversation messages for the browser (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  let server: Server;
  let baseUrl: string;
  let roles: PeopleRolesFixture;

  beforeEach(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'conversation_messages',
    });
    _setRuntimeStorageForTest(runtime.storageRuntime);
    const now = new Date().toISOString();
    roles = await seedPeopleRoles(runtime, { appId: APP_ID });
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

  function read(conversationId: string, query = '') {
    return fetch(
      `${baseUrl}/ui/api/conversations/${encodeURIComponent(conversationId)}/messages${query}`,
      { headers: { cookie: 'gantry_session=admin-session' } },
    );
  }

  async function readMessages(conversationId: string, query = '') {
    const response = await read(conversationId, query);
    const text = await response.text();
    expect(response.status, text).toBe(200);
    expect(text).not.toContain('senderUserId');
    return JSON.parse(text) as { messages: ListedMessage[]; hasMore: boolean };
  }

  it('labels each message as the AI employee, a person or an approver', async () => {
    await seedSenderMessages(runtime, roles);

    const channel = await readMessages(roles.channelId);
    expect(channel.messages).toMatchObject([
      {
        sender: 'Avery Approverly',
        senderKind: 'person',
        isApprover: true,
        agentName: null,
      },
      {
        sender: 'Morgan Memberly',
        senderKind: 'person',
        isApprover: false,
        agentName: null,
      },
      // Two employees work in the channel, so no name is known.
      { senderKind: 'agent', isApprover: false, agentName: null },
    ]);

    const direct = await readMessages(roles.directId);
    expect(direct.messages).toMatchObject([
      // Donna is installed twice in the direct chat and is still one employee.
      { senderKind: 'agent', isApprover: false, agentName: 'Donna Rolecheck' },
      // A one-to-one chat has no approver rows; its participants can approve.
      { senderKind: 'person', isApprover: true, agentName: null },
    ]);
  });

  it("returns an AI employee reply's working notes and steps, and empty values for messages without them", async () => {
    const at = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000).toISOString();
    await saveMessages(runtime, [
      {
        id: 'notes-reply',
        conversationId: roles.directId,
        direction: 'outbound',
        senderUserId: 'gantry',
        senderDisplayName: 'Gantry',
        text: 'I cannot do that yet, I have let the team know.',
        createdAt: at(3),
        workingNotes: 'Checked the tool list first.',
        workingSteps: [{ label: 'Request access', status: 'refused' }],
      },
      {
        id: 'plain-reply',
        conversationId: roles.directId,
        direction: 'outbound',
        senderUserId: 'gantry',
        senderDisplayName: 'Gantry',
        text: 'Here is the summary.',
        createdAt: at(2),
      },
      {
        id: 'person-message',
        conversationId: roles.directId,
        direction: 'inbound',
        senderUserId: 'U_ROLES_APPROVER',
        senderDisplayName: roles.approver.name,
        text: 'Thanks.',
        createdAt: at(1),
      },
    ]);

    const direct = await readMessages(roles.directId);
    expect(direct.messages).toMatchObject([
      {
        text: 'I cannot do that yet, I have let the team know.',
        workingNotes: 'Checked the tool list first.',
        workingSteps: [{ label: 'Request access', status: 'refused' }],
      },
      { text: 'Here is the summary.', workingNotes: null, workingSteps: [] },
      { text: 'Thanks.', workingNotes: null, workingSteps: [] },
    ]);
  });

  it('returns only messages inside the date range and says when the range holds more than it returns', async () => {
    const day = Date.parse('2026-03-10T00:00:00.000Z');
    const at = (minutes: number) => new Date(day + minutes * 60_000);
    await saveMessages(
      runtime,
      [
        ...[3 * 1440, 2 * 1440, 1440 + 30].map((minutes, index) => ({
          id: `before-${index}`,
          conversationId: roles.channelId,
          text: `Before ${index}`,
          createdAt: at(-minutes).toISOString(),
        })),
        ...Array.from({ length: 52 }, (_, index) => ({
          id: `inside-${String(index).padStart(2, '0')}`,
          conversationId: roles.channelId,
          text: `Inside ${String(index).padStart(2, '0')}`,
          createdAt: at(10 + index * 20).toISOString(),
        })),
      ].map((message) => ({
        ...message,
        direction: 'inbound' as const,
        senderUserId: 'U_ROLES_MEMBER',
        senderDisplayName: roles.member.name,
      })),
    );
    const texts = (page: { messages: ListedMessage[] }) =>
      page.messages.map((message) => message.text);
    const insideTexts = (from: number, to: number) =>
      Array.from(
        { length: to - from },
        (_, index) => `Inside ${String(from + index).padStart(2, '0')}`,
      );

    const wholeDay = await readMessages(
      roles.channelId,
      `?from=${at(0).toISOString()}&to=${at(1440).toISOString()}`,
    );
    expect(texts(wholeDay)).toEqual(insideTexts(2, 52));
    expect(wholeDay.hasMore).toBe(true);

    // The 12th inside message is at minute 230: later ones fit in one page.
    const afterNoon = await readMessages(
      roles.channelId,
      `?from=${encodeURIComponent(at(10 + 12 * 20).toISOString())}`,
    );
    expect(texts(afterNoon)).toEqual(insideTexts(12, 52));
    expect(afterNoon.hasMore).toBe(false);

    const beforeDay = await readMessages(
      roles.channelId,
      `?to=${at(0).toISOString()}`,
    );
    expect(texts(beforeDay)).toEqual(['Before 0', 'Before 1', 'Before 2']);
    expect(beforeDay.hasMore).toBe(false);

    const everything = await readMessages(roles.channelId);
    expect(texts(everything)).toEqual(insideTexts(2, 52));
    expect(everything.hasMore).toBe(true);

    const same = at(0).toISOString();
    for (const query of [
      '?from=not-a-date',
      '?to=2026-13-45',
      `?from=${same}&to=${same}`,
      `?from=${at(60).toISOString()}&to=${same}`,
    ]) {
      const refused = await read(roles.channelId, query);
      expect(refused.status, query).toBe(400);
      expect(await refused.json()).toMatchObject({
        error: {
          code: 'INVALID_REQUEST',
          message: 'Use ISO date-times, with from before to.',
        },
      });
    }
  });
});
