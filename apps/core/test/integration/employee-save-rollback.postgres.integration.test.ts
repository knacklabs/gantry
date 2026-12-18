// Fix: a-failed-settings-validation-can-leave-a
// Test audit: HTTP saves must preserve employee, config history, file and revision
// on validation failure. Regressions: saving rows before validation, or writing
// a model in a separate settings import. New; closest console-agent-reads proves
// reads only. Real Postgres, settings imports and auth; no new production seam.
import fs from 'node:fs';
import {
  usersPostgres,
  agentConfigVersionsPostgres,
} from '@core/adapters/storage/postgres/schema/schema.js';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '@core/channels/register-builtins.js';
import {
  _setRuntimeStorageForTest,
  tryAcquireRuntimeAdvisoryLease,
} from '@core/adapters/storage/postgres/runtime-store.js';
import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { createControlAgentSettingsPort } from '@core/app/bootstrap/fleet-boot.js';
import {
  createDefaultRuntimeSettings,
  loadRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { settingsFilePath } from '@core/config/settings/runtime-home.js';
import { syncRuntimeSettingsFromProjection } from '@core/config/settings/restart-sync.js';
import { handleBrowserAgentRoutes } from '@core/control/server/routes/browser-agents.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// reason: Postgres cases run in the database CI lane.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Employee saves preserve previous state',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let server: Server;
    let origin: string;
    const appId = 'default' as AppId;
    const home = process.env.GANTRY_HOME!;
    let settings = createDefaultRuntimeSettings();
    const leases = { tryAcquire: tryAcquireRuntimeAdvisoryLease };
    const request = (method: string, path: string, body: unknown) =>
      fetch(`${origin}${path}`, {
        method,
        headers: {
          cookie: 'gantry_session=save-proof',
          origin,
          'x-csrf-token': 'csrf',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    beforeEach(async () => {
      settings = createDefaultRuntimeSettings();
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'employee_save',
      });
      _setRuntimeStorageForTest(runtime.storageRuntime);
      fs.writeFileSync(
        `${home}/.env`,
        `GANTRY_DATABASE_URL=${process.env.GANTRY_TEST_DATABASE_URL}\nSECRET_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}\n`,
      );
      const auth = new PostgresAuthenticationRepository(runtime.service.db);
      const now = new Date().toISOString();
      const userId = await auth.ensureLocalAdministrator(appId, now);
      await auth.createBrowserSession({
        appId,
        userId,
        sessionHash: hashAuthToken('save-proof'),
        csrfHash: hashAuthToken('csrf'),
        idleExpiresAt: new Date(Date.now() + 120_000).toISOString(),
        absoluteExpiresAt: new Date(Date.now() + 120_000).toISOString(),
        now,
      });
      const ctx = {
        runtimeHome: home,
        agentSettings: createControlAgentSettingsPort(leases),
        getActiveModelCredentialProviderIds: async () => ['anthropic'],
        getSelectedAgentHarness: () => 'auto',
        syncSettingsFromProjection: (appId, overrides) =>
          syncRuntimeSettingsFromProjection({
            runtimeHome: home,
            ops: runtime.ops,
            repositories: runtime.repositories,
            appId,
            settingsRevisions: runtime.repositories.settingsRevisions,
            pool: runtime.service.pool,
            leases,
            overrides,
          }),
      } as ControlRouteContext;
      server = createServer((req, res) => {
        const url = new URL(req.url!, origin);
        void handleBrowserAgentRoutes(
          req,
          res,
          ctx,
          url.pathname,
          url,
          settings,
        ).catch((err: unknown) => {
          res.statusCode = 500;
          res.end(String(err));
        });
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing server address');
      origin = `http://127.0.0.1:${address.port}`;
      settings.authentication.canonicalOrigin = origin;
      saveRuntimeSettings(home, settings);
    }, 60_000);
    afterEach(async () => {
      if (server)
        await new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve())),
        );
      await runtime?.cleanup();
    });

    it.each(['creation', 'editing'])(
      'failed %s leaves employee, history and settings unchanged; retries save successfully',
      async (operation) => {
        const created = await request('POST', '/ui/api/agents', {
          name: `Original ${operation}`,
        });
        expect(created.status, await created.clone().text()).toBe(201);
        const { agent } = (await created.json()) as { agent: { id: AgentId } };
        const original = await runtime.repositories.agents.getAgent(agent.id);
        const versions =
          await runtime.repositories.agentConfigs.listConfigVersions({
            appId,
            agentId: agent.id,
          });
        // A valid parsed document with an invalid model exercises the real validator.
        const validFile = fs.readFileSync(settingsFilePath(home), 'utf8');
        settings = loadRuntimeSettings(home);
        settings.agent.defaultModel = 'unknown-model-for-save';
        saveRuntimeSettings(home, settings);
        const beforeFile = fs.readFileSync(settingsFilePath(home), 'utf8');
        const beforeRevision =
          await runtime.repositories.settingsRevisions.getLatestSettingsRevision(
            appId,
          );
        const beforeIdentities = await runtime.service.db
          .select()
          .from(usersPostgres)
          .orderBy(usersPostgres.id);
        const beforeConfigs = await runtime.service.db
          .select()
          .from(agentConfigVersionsPostgres)
          .orderBy(agentConfigVersionsPostgres.id);
        const beforeAgents =
          await runtime.repositories.agents.listAgents(appId);
        const method = operation === 'creation' ? 'POST' : 'PATCH';
        const path =
          operation === 'creation'
            ? '/ui/api/agents'
            : `/ui/api/agents/${encodeURIComponent(agent.id)}`;
        const body = {
          name: `Changed ${operation}`,
          roleId: 'built-in:developer',
          modelAlias: operation === 'creation' ? null : 'sonnet',
        };
        {
          const response = await request(method, path, body);
          expect(response.status).toBe(400);
          expect(await response.json()).toMatchObject({
            error: {
              message: expect.stringContaining('unknown-model-for-save'),
            },
          });
          expect(await runtime.repositories.agents.listAgents(appId)).toEqual(
            beforeAgents,
          );
          expect(
            await runtime.service.db
              .select()
              .from(usersPostgres)
              .orderBy(usersPostgres.id),
          ).toEqual(beforeIdentities);
          expect(
            await runtime.service.db
              .select()
              .from(agentConfigVersionsPostgres)
              .orderBy(agentConfigVersionsPostgres.id),
          ).toEqual(beforeConfigs);
          expect(await runtime.repositories.agents.getAgent(agent.id)).toEqual(
            original,
          );
          expect(
            await runtime.repositories.agentConfigs.listConfigVersions({
              appId,
              agentId: agent.id,
            }),
          ).toEqual(versions);
          expect(fs.readFileSync(settingsFilePath(home), 'utf8')).toBe(
            beforeFile,
          );
          expect(
            await runtime.repositories.settingsRevisions.getLatestSettingsRevision(
              appId,
            ),
          ).toEqual(beforeRevision);
        }
        fs.writeFileSync(settingsFilePath(home), validFile);
        const retry = await request(method, path, body);
        expect(retry.status, await retry.clone().text()).toBe(
          operation === 'creation' ? 201 : 200,
        );
        expect(await retry.json()).toMatchObject({
          agent: { name: body.name, modelAlias: body.modelAlias },
        });
      },
    );

    it('duplicate names return a conflict message for creation and editing', async () => {
      const taken = await request('POST', '/ui/api/agents', { name: 'Taken' });
      expect(taken.status, await taken.clone().text()).toBe(201);
      const create = await request('POST', '/ui/api/agents', {
        name: 'Another',
      });
      expect(create.status, await create.clone().text()).toBe(201);
      const { agent } = (await create.json()) as { agent: { id: AgentId } };
      for (const [method, path] of [
        ['POST', '/ui/api/agents'],
        ['PATCH', `/ui/api/agents/${encodeURIComponent(agent.id)}`],
      ]) {
        const response = await request(method, path, { name: ' taken ' });
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          error: {
            code: 'CONFLICT',
            message: 'An agent with this name already exists.',
          },
        });
      }
    });
  },
);
