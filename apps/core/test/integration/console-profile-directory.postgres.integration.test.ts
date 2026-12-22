import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { AgentProfileService } from '@core/application/agents/agent-profile-service.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { PersonIdentityService } from '@core/application/identity/person-identity-service.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { handleBrowserControlRoutes } from '@core/control/server/browser-route-dispatch.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import { seedPeopleRoles } from '../harness/people-roles-seed.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const APP_ID = 'default' as AppId;
const AGENT_ID = 'agent:profile-editor' as AgentId;
const ROOT = `/ui/api/agents/${encodeURIComponent(AGENT_ID)}/profile-files`;

maybeDescribe('Console profile editors and directory (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  let server: Server;
  let baseUrl: string;
  let headers: Record<string, string>;
  let profiles: AgentProfileService;
  let people: PersonIdentityService;

  beforeEach(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'console_profiles',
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
    await runtime.repositories.agents.saveAgent({
      id: AGENT_ID,
      appId: APP_ID,
      name: 'Profile editor',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
    profiles = new AgentProfileService({
      appId: APP_ID,
      fileArtifactStore: () => runtime.storageRuntime.fileArtifacts,
    });
    people = new PersonIdentityService(
      new PostgresPersonIdentityRepository(runtime.service.db),
    );
    const auth = new PostgresAuthenticationRepository(runtime.service.db);
    const admin = await auth.ensureLocalAdministrator(APP_ID, now);
    const viewer = await people.resolve({
      appId: APP_ID,
      provider: 'app',
      externalUserId: 'viewer',
      evidenceType: 'web_user',
      displayName: 'Viewer',
    });
    expect(viewer.personId).toBeTruthy();
    await auth.createDomainViewerGrant({
      appId: APP_ID,
      userId: viewer.personId!,
      now,
    });
    for (const [userId, token] of [
      [admin, 'admin-session'],
      [viewer.personId!, 'viewer-session'],
    ]) {
      await auth.createBrowserSession({
        appId: APP_ID,
        userId,
        sessionHash: hashAuthToken(token),
        csrfHash: hashAuthToken('csrf'),
        idleExpiresAt: new Date(Date.now() + 300_000).toISOString(),
        absoluteExpiresAt: new Date(Date.now() + 300_000).toISOString(),
        now,
      });
    }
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
    headers = {
      cookie: 'gantry_session=admin-session',
      origin: baseUrl,
      'x-csrf-token': 'csrf',
      'content-type': 'application/json',
    };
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

  function put(kind: string, body: unknown, requestHeaders = headers) {
    return fetch(`${baseUrl}${ROOT}/${kind}`, {
      method: 'PUT',
      headers: requestHeaders,
      body: JSON.stringify(body),
    });
  }

  it('Done when 4: saves persona and instructions independently and refuses stale edits', async () => {
    const initial = await fetch(`${baseUrl}${ROOT}`, { headers });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({
      files: [
        { kind: 'soul', version: 0 },
        { kind: 'agents', version: 0 },
      ],
    });
    for (const [kind, content, fileName] of [
      ['soul', 'Be clear and kind.', 'SOUL.md'],
      ['agents', 'Verify each result.', 'AGENTS.md'],
    ]) {
      const saved = await put(kind, { content, expectedVersion: 0 });
      expect(saved.status, await saved.clone().text()).toBe(200);
      expect(await saved.json()).toMatchObject({
        agentId: AGENT_ID,
        kind,
        path: fileName,
        content,
        version: 1,
      });
      const read = await fetch(`${baseUrl}${ROOT}/${kind}`, { headers });
      expect(read.status).toBe(200);
      expect(read.headers.get('cache-control')).toBe('no-store');
      expect(await read.json()).toMatchObject({ kind, content, version: 1 });
    }
    const newer = await put('soul', {
      content: 'New persona',
      expectedVersion: 1,
    });
    expect(newer.status).toBe(200);
    const stale = await put('soul', {
      content: 'Old edit',
      expectedVersion: 1,
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: { code: 'CONFLICT', message: 'This profile changed elsewhere' },
    });
    expect(
      await profiles.readProfileFile('profile-editor', 'soul'),
    ).toMatchObject({ content: 'New persona', version: 2 });
    expect(
      await profiles.readProfileFile('profile-editor', 'agents'),
    ).toMatchObject({ content: 'Verify each result.', version: 1 });
    const files = await runtime.storageRuntime.fileArtifacts.listFileArtifacts({
      appId: APP_ID,
      agentId: AGENT_ID,
    });
    expect(
      files
        .filter((file) => file.path.endsWith('SOUL.md'))
        .map((file) => file.version)
        .sort(),
    ).toEqual([1, 2]);
    const mirror = await fs.readFile(
      path.join(runtime.artifactRoot, 'agents', 'profile-editor', 'SOUL.md'),
      'utf8',
    );
    expect(mirror).toContain('New persona');
  });

  it('Done when 4: refuses missing and malformed versions before any profile write', async () => {
    for (const kind of ['soul', 'agents']) {
      for (const expectedVersion of [undefined, null, '0', -1, 0.5, {}, true]) {
        const response = await put(kind, {
          content: 'Do not save',
          expectedVersion,
        });
        expect(response.status, JSON.stringify({ kind, expectedVersion })).toBe(
          400,
        );
      }
    }
    const malformed = await fetch(`${baseUrl}${ROOT}/soul`, {
      method: 'PUT',
      headers,
      body: '{',
    });
    expect(malformed.status).toBe(400);
    expect(await profiles.listProfileFiles('profile-editor')).toMatchObject([
      { kind: 'soul', version: 0 },
      { kind: 'agents', version: 0 },
    ]);
    expect(
      await runtime.storageRuntime.fileArtifacts.listFileArtifacts({
        appId: APP_ID,
        agentId: AGENT_ID,
      }),
    ).toEqual([]);
  });

  it('Done when 4: refuses cross-site, non-admin, CSRF and bearer writes before mutation', async () => {
    for (const [overrides, status] of [
      [{ origin: 'https://other.example' }, 403],
      [{ cookie: 'gantry_session=viewer-session' }, 403],
      [{ cookie: '' }, 403],
      [{ 'x-csrf-token': 'wrong' }, 403],
      [{ authorization: 'Bearer unrelated' }, 401],
    ] as const) {
      const denied = await put(
        'soul',
        { content: 'Do not save', expectedVersion: 0 },
        { ...headers, ...overrides },
      );
      expect(denied.status).toBe(status);
    }
    expect(await profiles.listProfileFiles('profile-editor')).toMatchObject([
      { version: 0 },
      { version: 0 },
    ]);
    // A valid write proves that the denials came from trust checks, not an unusable endpoint.
    expect(
      (await put('soul', { content: 'Allowed', expectedVersion: 0 })).status,
    ).toBe(200);
  });

  it('Done when 4: keeps encoded profile routes inside the signed-in app', async () => {
    await runtime.repositories.agents.saveAgent({
      id: 'agent:other-app' as AgentId,
      appId: 'other-app' as AppId,
      name: 'Other',
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const foreign = '/ui/api/agents/agent%3Aother-app/profile-files/soul';
    for (const method of ['GET', 'PUT']) {
      const response = await fetch(`${baseUrl}${foreign}`, {
        method,
        headers,
        ...(method === 'PUT'
          ? {
              body: JSON.stringify({
                content: 'Do not save',
                expectedVersion: 0,
              }),
            }
          : {}),
      });
      expect(response.status).toBe(404);
    }
    expect(
      await runtime.storageRuntime.fileArtifacts.listFileArtifacts({
        appId: 'other-app',
        agentId: 'agent:other-app',
      }),
    ).toEqual([]);
    const invalid = await fetch(
      `${baseUrl}/ui/api/agents/%ZZ/profile-files/soul`,
      { headers },
    );
    expect(invalid.status).toBe(400);
  });

  it('lists only real people with their roles, employees, channels and last activity', async () => {
    const seeded = await seedPeopleRoles(runtime, { appId: APP_ID });
    const [donna, harvey] = seeded.employees;
    const response = await fetch(`${baseUrl}/ui/api/people`, { headers });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain('externalUserId');
    const body = JSON.parse(text) as {
      people: Array<{
        id: string;
        role: string;
        lastActiveAt: string | null;
        work: Array<Record<string, unknown>>;
        aliases: Array<{ provider: string; providerLabel: string }>;
      }>;
    };
    const listed = new Map(body.people.map((person) => [person.id, person]));
    for (const id of [...seeded.servicePersonIds, `local-console:${APP_ID}`])
      expect(listed.has(id), id).toBe(false);

    expect(listed.get(seeded.hosted.id)).toMatchObject({
      role: 'member',
      work: [],
      lastActiveAt: null,
      aliases: [{ provider: 'oidc', providerLabel: 'Console sign-in' }],
    });
    const channel = {
      provider: 'slack',
      providerLabel: 'Slack',
      workspaceName: seeded.workspaceName,
      channelName: seeded.channelName,
      channelKind: 'channel',
    };
    const direct = {
      ...channel,
      channelName: 'Direct message',
      channelKind: 'direct',
    };
    const approver = listed.get(seeded.approver.id)!;
    expect(approver).toMatchObject({
      role: 'approver',
      lastActiveAt: seeded.approverDirectAt,
      aliases: [{ provider: 'slack', providerLabel: 'Slack' }],
    });
    // Approver entries first, then the newest activity, then employee name.
    expect(approver.work).toEqual([
      {
        ...channel,
        agentId: donna.id,
        agentName: donna.name,
        role: 'approver',
        lastActiveAt: seeded.approverChannelAt,
      },
      {
        ...channel,
        agentId: harvey.id,
        agentName: harvey.name,
        role: 'approver',
        lastActiveAt: seeded.approverChannelAt,
      },
      {
        ...direct,
        agentId: donna.id,
        agentName: donna.name,
        role: 'member',
        lastActiveAt: seeded.approverDirectAt,
      },
    ]);
    const member = listed.get(seeded.member.id)!;
    expect(member.role).toBe('member');
    expect(member.work.map((work) => [work.agentId, work.role])).toEqual([
      [donna.id, 'member'],
      [harvey.id, 'member'],
    ]);
  });

  it('Done when 6: continues the real directory cursor until every recorded person is returned', async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 201; i += 1) {
      const person = await people.resolve({
        appId: APP_ID,
        provider: 'app',
        externalUserId: `person-${i}`,
        displayName: `Person ${i}`,
        evidenceType: 'web_user',
      });
      ids.add(person.personId!);
    }
    const foreign = await people.resolve({
      appId: 'other-app',
      provider: 'app',
      externalUserId: 'private',
      evidenceType: 'web_user',
    });
    const received = new Set<string>();
    let cursor: string | null = null;
    let pageCount = 0;
    do {
      const response = await fetch(
        `${baseUrl}/ui/api/people${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
        { headers: { cookie: 'gantry_session=viewer-session' } },
      );
      expect(response.status).toBe(200);
      const page = (await response.json()) as {
        people: Array<{ id: string; aliases: Array<Record<string, unknown>> }>;
        nextCursor: string | null;
      };
      for (const person of page.people) {
        expect(received.has(person.id)).toBe(false);
        received.add(person.id);
        for (const alias of person.aliases)
          expect(alias).not.toHaveProperty('externalUserId');
      }
      if (pageCount === 0) {
        expect(page.people).toHaveLength(200);
        expect(page.nextCursor).toEqual(expect.any(String));
      }
      cursor = page.nextCursor;
      pageCount += 1;
      expect(pageCount).toBeLessThanOrEqual(2);
    } while (cursor);
    expect([...ids].every((id) => received.has(id))).toBe(true);
    expect(received.has(foreign.personId!)).toBe(false);
    expect(pageCount).toBe(2);
    for (const query of [
      'cursor=invalid',
      'limit=0',
      'limit=201',
      'limit=1.5',
    ]) {
      expect(
        (await fetch(`${baseUrl}/ui/api/people?${query}`, { headers })).status,
      ).toBe(400);
    }
    const small = await fetch(`${baseUrl}/ui/api/people?limit=1`, { headers });
    expect(small.status).toBe(200);
    expect(await small.json()).toMatchObject({
      people: [expect.objectContaining({ id: expect.any(String) })],
      nextCursor: expect.any(String),
    });
    expect((await fetch(`${baseUrl}/ui/api/people`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/ui/api/people`, { method: 'POST', headers }))
        .status,
    ).toBe(405);
  }, 60_000);
});
