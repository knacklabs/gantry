import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import * as s from '@core/adapters/storage/postgres/schema/schema.js';
import { removeEmployeeStoredData } from '@core/app/bootstrap/agent-deletion-wiring.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { PersonIdentityService } from '@core/application/identity/person-identity-service.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { handleBrowserControlRoutes } from '@core/control/server/browser-route-dispatch.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import type { AppId } from '@core/domain/app/app.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Test audit: the HTTP/real-Postgres owner proves archive views, app isolation,
// pre-mutation browser authorization, and exact byte cleanup after commit.
// A missing dispatcher, wrong app, missing guard, or cleanup before commit fails.
// New; closest employee-archive.postgres.integration.test.ts proves repository
// transactions, not HTTP/auth/projection/bytes. console-profile-directory proves
// the browser boundary for profiles only. No new production seam is needed.
// This suite requires a disposable Postgres database for its storage contracts.
const suite = hasPostgresIntegrationDatabase ? describe : describe.skip;
const ROOT = '/ui/api/archives';
const NOW = '2026-12-15T00:00:00.000Z';
const CONVERSATION = 'conversation:room/notes';
const archivePath = (id: string) => `${ROOT}/${encodeURIComponent(id)}`;
const conversationPath = (id: string) =>
  `${archivePath(id)}/conversations/${encodeURIComponent(CONVERSATION)}`;
const ref = (id: string) =>
  `provider-attachments/${id.replaceAll(':', '-')}-report%20one.txt`;

suite('Archives browser API (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  let server: Server;
  let baseUrl: string;
  let headers: Record<string, string>;
  let settings: ReturnType<typeof createDefaultRuntimeSettings>;
  let cleanupCalls: number;
  const bytePath = (id: string) => path.join(runtime.artifactRoot, ref(id));

  beforeEach(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'browser_archives',
    });
    _setRuntimeStorageForTest(runtime.storageRuntime);
    const now = new Date().toISOString();
    await runtime.repositories.apps.saveApp({
      id: 'other-app' as AppId,
      slug: 'other-app',
      name: 'Other app',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
    const auth = new PostgresAuthenticationRepository(runtime.service.db);
    const admin = await auth.ensureLocalAdministrator('default', now);
    const people = new PersonIdentityService(
      new PostgresPersonIdentityRepository(runtime.service.db),
    );
    const viewer = await people.resolve({
      appId: 'default',
      provider: 'app',
      externalUserId: 'viewer',
      evidenceType: 'web_user',
    });
    await auth.createDomainViewerGrant({
      appId: 'default',
      userId: viewer.personId!,
      now,
    });
    for (const [userId, token, recent] of [
      [admin, 'admin', true],
      [admin, 'stale', false],
      [viewer.personId!, 'viewer', true],
    ] as const) {
      await auth.createBrowserSession({
        appId: 'default',
        userId,
        sessionHash: hashAuthToken(token),
        csrfHash: hashAuthToken('csrf'),
        idleExpiresAt: new Date(Date.now() + 300_000).toISOString(),
        absoluteExpiresAt: new Date(Date.now() + 300_000).toISOString(),
        ...(recent ? { reauthenticatedAt: now } : {}),
        now,
      });
    }
    // One initial fixture represents already-deleted employees. Archive creation
    // belongs to the employee-deletion API; A1 owns its storage proof.
    for (const [id, appId, deletedAt] of [
      ['archive:new', 'default', NOW],
      ['archive:old', 'default', '2026-12-14T00:00:00.000Z'],
      ['archive:foreign', 'other-app', NOW],
    ]) {
      await runtime.service.db.insert(s.employeeArchivesPostgres).values({
        id,
        appId,
        formerAgentId: `agent:${id}`,
        name: `Employee ${id}`,
        deletedAt,
        deletedBy: admin,
        kindsKept: ['conversations', 'memory'],
      });
      await runtime.service.db
        .insert(s.employeeArchiveMessagesPostgres)
        .values({
          id: `message:${id}`,
          appId,
          archiveId: id,
          conversationId: CONVERSATION,
          conversationLabel: 'Report room',
          direction: 'inbound',
          senderDisplayName: 'Alice',
          sentAt: NOW,
          text: 'Quarterly report',
          originalMessageId: `original:${id}`,
          attachments: [
            {
              name: 'Report one.txt',
              type: 'text/plain',
              storageRef: ref(id),
              workspaceFolder: 'sales',
            },
            ...(id === 'archive:old'
              ? [
                  {
                    name: 'Unavailable.txt',
                    type: 'text/plain',
                    storageRef: 'invalid-ref',
                    workspaceFolder: 'sales',
                  },
                ]
              : []),
          ],
        });
      await runtime.service.db.insert(s.memoryItemsPostgres).values({
        id: `memory:${id}`,
        appId,
        agentId: id,
        kind: 'fact',
        key: 'report-day',
        valueJson: 'Monday',
        status: 'archived',
        subjectType: 'common',
        subjectId: 'common',
        createdAt: NOW,
        updatedAt: NOW,
      });
      await fs.mkdir(path.dirname(bytePath(id)), { recursive: true });
      await fs.writeFile(bytePath(id), `Kept ${id}`);
    }
    await runtime.service.db.insert(s.employeeArchivesPostgres).values({
      id: 'archive:empty',
      appId: 'default',
      formerAgentId: 'agent:empty',
      name: 'Empty employee',
      deletedAt: '2026-12-13T00:00:00.000Z',
      deletedBy: admin,
      kindsKept: ['memory'],
    });
    await fs.writeFile(bytePath('unrelated'), 'Keep these bytes');
    cleanupCalls = 0;
    const ctx = {
      agentSettings: {
        removeStoredData: async (refs) => {
          cleanupCalls += 1;
          // A separate pool query sees committed state before external cleanup starts.
          const messages = await runtime.service.db
            .select()
            .from(s.employeeArchiveMessagesPostgres);
          for (const attachment of refs.attachmentRefs ?? []) {
            expect(
              messages
                .flatMap((message) => message.attachments)
                .map((item) => item.storageRef),
            ).not.toContain(attachment.storageRef);
          }
          return removeEmployeeStoredData(
            refs,
            runtime.storageRuntime,
            () => {
              throw new Error('No browser profiles in archives');
            },
            runtime.artifactRoot,
          );
        },
      },
    } as Pick<ControlRouteContext, 'agentSettings'> as ControlRouteContext;
    settings = createDefaultRuntimeSettings();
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
      throw new Error('Missing server address');
    baseUrl = `http://127.0.0.1:${address.port}`;
    settings.authentication.canonicalOrigin = baseUrl;
    headers = {
      cookie: 'gantry_session=admin',
      origin: baseUrl,
      'x-csrf-token': 'csrf',
    };
  }, 60_000);

  afterEach(async () => {
    try {
      if (server?.listening)
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      expect(server?.listening).toBe(false);
    } finally {
      _setRuntimeStorageForTest(null);
      await runtime?.cleanup();
    }
  });

  async function request(
    pathname: string,
    method = 'GET',
    overrides: Record<string, string> = {},
  ) {
    return fetch(`${baseUrl}${pathname}`, {
      method,
      headers: { ...headers, ...overrides },
    });
  }
  async function json(pathname: string) {
    const response = await request(pathname);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return response.json();
  }
  async function erase(pathname: string, cleanupFailed: string[] = []) {
    const response = await request(pathname, 'DELETE');
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toEqual({ deleted: true, cleanupFailed });
  }

  it('Done when 4: Archives lists and shows kept data and permanently deletes one kind or all', async () => {
    expect(await json(ROOT)).toMatchObject({
      archives: [
        {
          id: 'archive:new',
          name: 'Employee archive:new',
          deletedAt: NOW,
          kindsKept: ['conversations', 'memory'],
          counts: { conversations: 1, messages: 1, memory: 1 },
        },
        { id: 'archive:old', deletedAt: '2026-12-14T00:00:00.000Z' },
        {
          id: 'archive:empty',
          kindsKept: ['memory'],
          counts: { conversations: 0, messages: 0, memory: 0 },
        },
      ],
    });
    expect(await json(archivePath('archive:new'))).toMatchObject({
      archive: {
        conversations: [
          {
            conversationId: CONVERSATION,
            label: 'Report room',
            messageCount: 1,
          },
        ],
        memory: [{ kind: 'fact', key: 'report-day', value: 'Monday' }],
      },
    });
    expect(await json(conversationPath('archive:new'))).toEqual({
      messages: [
        {
          id: 'message:archive:new',
          senderDisplayName: 'Alice',
          direction: 'inbound',
          sentAt: NOW,
          text: 'Quarterly report',
          attachments: [{ name: 'Report one.txt', type: 'text/plain' }],
        },
      ],
    });
    expect(await json(archivePath('archive:empty'))).toMatchObject({
      archive: { conversations: [], memory: [] },
    });
    await erase(`${archivePath('archive:new')}/kinds/memory`);
    expect(await json(archivePath('archive:new'))).toMatchObject({
      archive: { kindsKept: ['conversations'], memory: [] },
    });
    expect(await fs.readFile(bytePath('archive:new'), 'utf8')).toBe(
      'Kept archive:new',
    );
    await erase(`${archivePath('archive:new')}/kinds/conversations`);
    expect((await request(archivePath('archive:new'))).status).toBe(404);
    expect((await request(conversationPath('archive:new'))).status).toBe(404);
    await expect(fs.stat(bytePath('archive:new'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    // A cleanup failure reports its exact ref after the data deletion is saved.
    await erase(`${archivePath('archive:old')}/kinds/conversations`, [
      'Attachment invalid-ref',
    ]);
    expect(await json(archivePath('archive:old'))).toMatchObject({
      archive: {
        kindsKept: ['memory'],
        conversations: [],
        memory: [{ value: 'Monday' }],
      },
    });
    expect((await request(conversationPath('archive:old'))).status).toBe(404);
    await expect(fs.stat(bytePath('archive:old'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await erase(archivePath('archive:old'));
    await erase(archivePath('archive:empty'));
    expect(await json(ROOT)).toEqual({ archives: [] });
    expect(
      await runtime.service.db
        .select({ appId: s.memoryItemsPostgres.appId })
        .from(s.memoryItemsPostgres),
    ).toEqual([{ appId: 'other-app' }]);
    expect(await fs.readFile(bytePath('unrelated'), 'utf8')).toBe(
      'Keep these bytes',
    );
    expect(await fs.readFile(bytePath('archive:foreign'), 'utf8')).toBe(
      'Kept archive:foreign',
    );
  });

  it('Done when 4: refuses unauthorized, cross-app and invalid archive requests before deletion', async () => {
    for (const target of [
      ROOT,
      archivePath('archive:new'),
      conversationPath('archive:new'),
    ]) {
      for (const [override, status] of [
        [{ cookie: '' }, 401],
        [{ cookie: 'gantry_session=viewer' }, 403],
        [{ authorization: 'Bearer unrelated' }, 401],
        [{ origin: 'https://other.example' }, 403],
        [{ 'sec-fetch-site': 'cross-site' }, 403],
      ] as const) {
        expect((await request(target, 'GET', override)).status).toBe(status);
      }
    }
    for (const target of [
      archivePath('archive:new'),
      `${archivePath('archive:new')}/kinds/memory`,
      `${archivePath('archive:new')}/kinds/conversations`,
    ]) {
      for (const [override, status] of [
        [{ cookie: '' }, 403],
        [{ cookie: 'gantry_session=viewer' }, 403],
        [{ 'x-csrf-token': 'wrong' }, 403],
        [{ origin: 'https://other.example' }, 403],
        [{ authorization: 'Bearer unrelated' }, 401],
      ] as const) {
        expect((await request(target, 'DELETE', override)).status).toBe(status);
      }
    }
    for (const id of ['archive:foreign', 'archive:missing']) {
      for (const [target, method] of [
        [archivePath(id), 'GET'],
        [conversationPath(id), 'GET'],
        [archivePath(id), 'DELETE'],
        [`${archivePath(id)}/kinds/memory`, 'DELETE'],
        [`${archivePath(id)}/kinds/conversations`, 'DELETE'],
      ]) {
        expect((await request(target, method)).status).toBe(404);
      }
    }
    expect(
      (await request(`${archivePath('archive:new')}/conversations/missing`))
        .status,
    ).toBe(404);
    for (const target of [
      `${ROOT}/%ZZ`,
      `${archivePath('archive:new')}/kinds/files`,
    ]) {
      expect((await request(target, 'DELETE')).status).toBe(400);
    }
    expect((await request(archivePath('archive:new'), 'POST')).status).toBe(
      405,
    );
    settings.authentication.mode = 'hosted';
    const stale = await request(archivePath('archive:new'), 'DELETE', {
      cookie: '__Host-gantry-session=stale',
    });
    expect(stale.status).toBe(401);
    expect(await stale.json()).toMatchObject({
      error: { code: 'REAUTHENTICATION_REQUIRED' },
    });
    expect(cleanupCalls).toBe(0);
    headers.cookie = '__Host-gantry-session=admin';
    expect(await json(ROOT)).toMatchObject({
      archives: [{ counts: { messages: 1, memory: 1 } }, {}, {}],
    });
    expect(await fs.readFile(bytePath('archive:new'), 'utf8')).toBe(
      'Kept archive:new',
    );
    await erase(archivePath('archive:new'));
    expect((await request(archivePath('archive:new'))).status).toBe(404);
    await expect(fs.stat(bytePath('archive:new'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(cleanupCalls).toBe(1);
    expect(await fs.readFile(bytePath('archive:foreign'), 'utf8')).toBe(
      'Kept archive:foreign',
    );
  });
});
