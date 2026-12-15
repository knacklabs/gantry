import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';

import '@core/channels/register-builtins.js';
import * as stores from '@core/adapters/storage/postgres/runtime-store.js';
import * as s from '@core/adapters/storage/postgres/schema/schema.js';
import { LocalBrowserProfileArtifactStore } from '@core/adapters/artifacts/browser-profiles/local-browser-profile-artifact-store.js';
import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { PostgresEmployeeArchiveRepository } from '@core/adapters/storage/postgres/repositories/employee-archive-repository.postgres.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { createControlAgentSettingsPort } from '@core/app/bootstrap/fleet-boot.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
  loadRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { settingsToRevisionDocument } from '@core/config/settings/settings-revision-document.js';
import { handleBrowserAgentRoutes } from '@core/control/server/routes/browser-agents.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import {
  createProfile,
  getProfile,
  updateProfileMetadata,
} from '@core/runtime/browser-profiles.js';
import { resolveWorkspaceFolderPath } from '@core/platform/workspace-folder.js';
import { resolveConversationBrowserProfile } from '@core/shared/browser-profile-scope.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Test audit: new HTTP/Postgres owner proves transport refusals and post-commit
// physical cleanup. Closest: agent-deletion proves transaction data rules but
// cannot see bytes, settings.yaml, route reloads or HTTP status. Missing cleanup,
// a broad folder removal, or mapping a refusal to 400 are credible regressions.
// The real settings port is used; only an external storage failure is injected.
// These tests require disposable Postgres for the real transaction boundary.
const suite = hasPostgresIntegrationDatabase ? describe : describe.skip;
const appId = 'default' as AppId;
const agentId = 'agent:sales' as AgentId;
const now = new Date().toISOString();

suite('console employee deletion', () => {
  let runtime: PostgresIntegrationRuntime | undefined;
  let server: Server | undefined;
  let home: string;
  const profileNames: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    if (server)
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => (error ? reject(error) : resolve())),
      );
    server = undefined;
    for (const name of profileNames.splice(0)) {
      const profile = getProfile(name);
      if (profile) await fs.rm(profile.dir, { recursive: true, force: true });
    }
    await fs.rm(resolveWorkspaceFolderPath('sales'), {
      recursive: true,
      force: true,
    });
    await runtime?.cleanup();
    runtime = undefined;
    if (home) await fs.rm(home, { recursive: true, force: true });
  });

  async function seed() {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'delete_http',
    });
    const r = runtime;
    stores._setRuntimeStorageForTest(r.storageRuntime);
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'gantry-delete-http-'));
    const settings = createDefaultRuntimeSettings();
    for (const folder of ['sales', 'sales-support', 'Sales'])
      ensureConfiguredAgent(settings, { agentId: folder, agentName: folder });
    settings.agents['sales-support'].delegates = ['sales'];
    settings.providers.slack.enabled = true;
    settings.providerAccounts.sales = {
      agentId: 'sales',
      provider: 'slack',
      label: 'Sales Slack',
      runtimeSecretRefs: {},
    };
    const desired = new SettingsDesiredStateService({
      ops: r.ops,
      repositories: r.repositories,
      clock: { now: () => now },
    });
    await desired.reconcile(settings);
    saveRuntimeSettings(home, settings);
    await r.repositories.settingsRevisions.appendSettingsRevision({
      appId,
      expectedRevision: 0,
      settingsDocument: settingsToRevisionDocument(settings),
      minReaderVersion: 1,
      createdBy: 'test',
      now,
    });
    const authentication = new PostgresAuthenticationRepository(r.service.db);
    const userId = await authentication.ensureLocalAdministrator(appId, now);
    const expires = new Date(Date.now() + 120_000).toISOString();
    await authentication.createBrowserSession({
      appId,
      userId,
      sessionHash: hashAuthToken('delete-owner'),
      csrfHash: hashAuthToken('csrf'),
      idleExpiresAt: expires,
      absoluteExpiresAt: expires,
      now,
    });
    const port = createControlAgentSettingsPort();
    let syncs = 0;
    const ctx = {
      runtimeHome: home,
      agentSettings: port,
      syncSettingsFromProjection: async () => {
        syncs++;
      },
    } as unknown as ControlRouteContext;
    server = createServer((req, res) => {
      const url = new URL(req.url!, settings.authentication.canonicalOrigin);
      void handleBrowserAgentRoutes(
        req,
        res,
        ctx,
        url.pathname,
        url,
        settings,
      ).catch((error) => {
        res.statusCode = 500;
        res.end(String(error));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing HTTP address');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    settings.authentication.canonicalOrigin = baseUrl;
    const request = (
      id: string,
      body: unknown = { keep: [] },
      headers: Record<string, string> = {},
    ) =>
      fetch(`${baseUrl}/ui/api/agents/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: {
          cookie: 'gantry_session=delete-owner',
          origin: baseUrl,
          'x-csrf-token': 'csrf',
          'content-type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(body),
      });
    const browserStore = new LocalBrowserProfileArtifactStore(
      path.join(r.artifactRoot, 'browser-store'),
    );
    vi.spyOn(stores, 'getRuntimeBrowserProfileArtifactStore').mockReturnValue(
      browserStore,
    );
    return {
      r,
      settings,
      desired,
      request,
      port,
      browserStore,
      syncs: () => syncs,
      baseUrl,
    };
  }

  async function seedBytes(f: Awaited<ReturnType<typeof seed>>) {
    const db = f.r.service.db;
    await db.insert(s.conversationsPostgres).values({
      id: 'room',
      appId,
      providerAccountId: 'sales',
      externalRefJson: JSON.stringify({ kind: 'conversation', value: 'C1' }),
      kind: 'channel',
      title: 'Sales',
    });
    await db.insert(s.messagesPostgres).values({
      id: 'message',
      appId,
      providerId: 'slack',
      providerAccountId: 'sales',
      conversationId: 'room',
      direction: 'inbound',
      trust: 'untrusted',
      createdAt: now,
    });
    await db.insert(s.messageAttachmentsPostgres).values({
      id: 'attachment',
      messageId: 'message',
      kind: 'file',
      storageRef: 'attachments/report.txt',
      fileName: 'report.txt',
      trust: 'untrusted',
    });
    const attachmentPath = path.join(
      resolveWorkspaceFolderPath('sales'),
      'attachments',
      'report.txt',
    );
    await fs.mkdir(path.dirname(attachmentPath), { recursive: true });
    await fs.writeFile(attachmentPath, 'Slack download');
    const file = await f.r.storageRuntime.fileArtifacts.writeFileArtifact({
      appId,
      agentId,
      virtualScope: 'workspace',
      virtualPath: 'report.txt',
      content: 'old file',
    });
    const laterPath = path.join(
      f.r.artifactRoot,
      'files',
      path.dirname(file.storageRef),
      'later-employee-file',
    );
    await fs.writeFile(laterPath, 'new employee file');
    const skill = await f.r.storageRuntime.skillArtifacts.putSkillArtifact({
      appId,
      skillId: 'private',
      skillName: 'Private',
      bundle: {
        assets: [{ path: 'SKILL.md', content: Buffer.from('# Private') }],
      },
    });
    await db
      .insert(s.skillCatalogPostgres)
      .values({ id: 'private', appId, agentId, name: 'Private', ...skill });
    const name = resolveConversationBrowserProfile({
      agentId: 'sales',
      workspaceKey: 'sales',
      conversationId: 'sl:C1',
      providerAccountId: 'sales',
    });
    const ownerName = resolveConversationBrowserProfile({
      agentId: 'sales',
      workspaceKey: 'sales',
      conversationId: 'old-owner',
      providerAccountId: null,
    });
    const otherName = resolveConversationBrowserProfile({
      agentId: 'sales-support',
      workspaceKey: 'sales-support',
      conversationId: 'room',
      providerAccountId: null,
    });
    // Case-collision prevents name fallback, so this unowned profile must be
    // traced through a job with no canonical conversation row.
    const jobName = resolveConversationBrowserProfile({
      agentId: 'sales',
      workspaceKey: 'sales',
      conversationId: 'sl:old-job',
      providerAccountId: null,
    });
    await db.insert(s.canonicalJobsPostgres).values({
      id: 'job',
      appId,
      agentId,
      createdByActorId: 'owner',
      createdBySource: 'console',
      name: 'Report',
      prompt: 'Report',
      scheduleJson: {},
      targetJson: {
        executionContext: {
          conversationJid: 'sl:old-job',
          workspaceKey: 'sales',
        },
      },
      createdAt: now,
      updatedAt: now,
    });
    const versions = [];
    for (const content of ['first login', 'second login'])
      versions.push(
        await f.browserStore.putBrowserProfile({
          profileName: name,
          files: [{ path: 'cookies', content: Buffer.from(content) }],
        }),
      );
    for (const n of [name, ownerName, otherName, jobName]) {
      createProfile(n);
      profileNames.push(n);
    }
    updateProfileMetadata(ownerName, { agent_folder: 'sales' });
    await db.insert(s.browserProfilesPostgres).values({
      profileName: name,
      appId,
      ...versions[1],
      snapshottedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    return {
      file,
      laterPath,
      skill,
      name,
      ownerName,
      otherName,
      jobName,
      versions,
      attachmentPath,
    };
  }

  it("deleting through the console removes the employee's files, saved logins and skill packages from storage and keeps a re-created employee's files", async () => {
    const f = await seed();
    const bytes = await seedBytes(f);
    const listener = await f.r.service.pool.connect();
    let response: Response;
    try {
      await listener.query('LISTEN gantry_settings_revisions');
      const [result, [notification]] = await Promise.all([
        f.request(agentId, { keep: ['memory'] }),
        once(listener, 'notification', { signal: AbortSignal.timeout(5000) }),
      ]);
      response = result;
      expect(JSON.parse(notification.payload)).toMatchObject({
        appId,
        revision: 2,
      });
    } finally {
      await listener.query('UNLISTEN gantry_settings_revisions');
      listener.release();
    }
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      deleted: {
        id: agentId,
        name: 'sales',
        archiveId: expect.stringMatching(/^archive:/),
      },
      cleanupFailed: [],
    });
    expect(await f.r.repositories.agents.getAgent(agentId)).toBeNull();
    expect(loadRuntimeSettings(home).agents.sales).toBeUndefined();
    expect(f.syncs()).toBe(1);
    expect(await fs.readFile(bytes.laterPath, 'utf8')).toBe(
      'new employee file',
    );
    await expect(
      fs.stat(path.join(f.r.artifactRoot, 'files', bytes.file.storageRef)),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      fs.stat(path.join(f.r.artifactRoot, 'apps', appId, 'skills', 'private')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    for (const version of bytes.versions)
      await expect(
        fs.stat(
          path.join(f.r.artifactRoot, 'browser-store', version.storageRef),
        ),
      ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(getProfile(bytes.name)).toBeNull();
    expect(getProfile(bytes.ownerName)).toBeNull();
    expect(getProfile(bytes.jobName)).toBeNull();
    expect(getProfile(bytes.otherName)).not.toBeNull();
    await expect(fs.stat(bytes.attachmentPath)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await f.port
      .removeStoredData({
        appId,
        fileRefs: [bytes.file.storageRef],
        browserProfiles: [bytes.name],
        skillIds: ['private'],
        attachmentRefs: [
          { storageRef: 'attachments/report.txt', workspaceFolder: 'sales' },
        ],
      })
      .then((result) => expect(result).toEqual([]));
  }, 60_000);

  it('refused deletions explain why and change nothing', async () => {
    const f = await seed();
    const db = f.r.service.db;
    const snapshot = async () => ({
      agents: await db.select().from(s.agentsPostgres),
      revisions: await db.select().from(s.settingsRevisionsPostgres),
      settings: await fs.readFile(path.join(home, 'settings.yaml'), 'utf8'),
    });
    await db
      .insert(s.appsPostgres)
      .values({ id: 'other', slug: 'other', name: 'Other' });
    await db
      .insert(s.agentsPostgres)
      .values({ id: 'agent:foreign', appId: 'other', name: 'Foreign' });
    const before = await snapshot();
    for (const [id, status, message] of [
      ['agent:main_agent', 409, 'The default AI employee cannot be deleted.'],
      ['agent:unknown', 404, 'Agent not found.'],
      ['agent:foreign', 404, 'Agent not found.'],
    ] as const) {
      const response = await f.request(id);
      expect(response.status).toBe(status);
      expect(await response.text()).toContain(message);
      expect(await snapshot()).toEqual(before);
    }
    for (const body of [{}, { keep: ['files'] }, { keep: [], extra: true }])
      expect((await f.request(agentId, body)).status).toBe(400);
    expect(
      (await f.request(agentId, { keep: [] }, { 'x-csrf-token': 'wrong' }))
        .status,
    ).toBe(403);
    await db.insert(s.conversationsPostgres).values({
      id: 'shared',
      appId,
      providerAccountId: 'sales',
      kind: 'channel',
    });
    await db.insert(s.conversationInstallsPostgres).values({
      id: 'shared-install',
      appId,
      agentId: 'agent:sales-support',
      conversationId: 'shared',
      providerAccountId: 'sales',
      displayName: 'Support',
      memorySubjectJson: '{}',
    });
    const shared = await snapshot();
    const ownershipRefusal = await f.request(agentId);
    expect(ownershipRefusal.status).toBe(409);
    expect(await ownershipRefusal.text()).toContain(
      'sales owns the channel connection for a conversation other employees still use. Remove them from that conversation first.',
    );
    expect(await snapshot()).toEqual(shared);
    await db
      .insert(s.llmProfilesPostgres)
      .values({ id: 'model', appId, purpose: 'chat', modelAlias: 'test' });
    await db.insert(s.agentConfigVersionsPostgres).values({
      id: 'config',
      appId,
      agentId,
      version: 1,
      promptProfileRef: 'default',
      llmProfileId: 'model',
    });
    await db.insert(s.agentRunsPostgres).values({
      id: 'busy',
      appId,
      agentId,
      configVersionId: 'config',
      llmProfileId: 'model',
      executionProviderId: 'anthropic:claude',
      cause: 'test',
      status: 'leased',
      createdAt: now,
    });
    const leased = await snapshot();
    const response = await f.request(agentId);
    expect(response.status).toBe(409);
    expect(await response.text()).toContain(
      'sales is working. Disable it and try again when its work stops.',
    );
    expect(await snapshot()).toEqual(leased);
    expect(f.syncs()).toBe(0);
  }, 60_000);

  it('a cleanup failure after the commit is reported and the employee stays deleted', async () => {
    const f = await seed();
    const bytes = await seedBytes(f);
    vi.spyOn(f.browserStore, 'deleteBrowserProfile').mockRejectedValue(
      new Error('storage unavailable'),
    );
    // A committed revision remains authoritative even if the file mirror fails.
    await fs.unlink(path.join(home, 'settings.yaml'));
    await fs.mkdir(path.join(home, 'settings.yaml'));
    const response = await f.request(agentId);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.cleanupFailed).toContain(`Saved browser login ${bytes.name}`);
    expect(result.cleanupFailed).toContain(
      'settings.yaml could not be written.',
    );
    expect(await f.r.repositories.agents.getAgent(agentId)).toBeNull();
    const revision =
      await f.r.repositories.settingsRevisions.getLatestSettingsRevision(appId);
    expect(
      f.port.decodeRevisionDocument(revision!.settingsDocument).agents.sales,
    ).toBeUndefined();
    expect(f.syncs()).toBe(1);
    expect(getProfile(bytes.name)).toBeNull();
    await expect(fs.stat(bytes.attachmentPath)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(
      fs.stat(path.join(f.r.artifactRoot, 'apps', appId, 'skills', 'private')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  }, 60_000);

  it('removes a kept Slack download when its archived conversation is permanently deleted', async () => {
    const f = await seed();
    const bytes = await seedBytes(f);
    const response = await f.request(agentId, { keep: ['conversations'] });
    expect(response.status).toBe(200);
    const { deleted } = await response.json();
    expect(await fs.readFile(bytes.attachmentPath, 'utf8')).toBe(
      'Slack download',
    );
    const archives = new PostgresEmployeeArchiveRepository(f.r.service.db);
    const result = await archives.delete(
      appId,
      deleted.archiveId,
      'conversations',
    );
    expect(result).not.toBeNull();
    expect(
      await f.port.removeStoredData({
        appId,
        attachmentRefs: result!.attachmentRefs,
      }),
    ).toEqual([]);
    await expect(fs.stat(bytes.attachmentPath)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  }, 60_000);
});
