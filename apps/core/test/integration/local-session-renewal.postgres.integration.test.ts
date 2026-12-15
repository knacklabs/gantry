import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import {
  createDefaultRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { browserSessionCookieName } from '@core/control/server/browser-auth-boundary.js';
import { startTestControlServer } from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

// Requires a disposable Postgres schema for the real session and access grant.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'recent sign-in for onboarding',
  () => {
    it.each(['local', 'hosted'] as const)(
      'limits renewal to recent local loopback sessions (%s)',
      async (mode) => {
        vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
        vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
        onTestFinished(() => {
          vi.useRealTimers();
          vi.unstubAllEnvs();
        });
        const runtime = await createPostgresIntegrationRuntime();
        onTestFinished(() => runtime.cleanup());
        _setRuntimeStorageForTest(runtime.storageRuntime);
        const server = await startTestControlServer({
          token: 'session-test',
          appId: 'default',
          scopes: ['memory:read'],
        });
        onTestFinished(() => server.close());
        const origin =
          mode === 'local' ? server.baseUrl : 'https://console.example.com';
        const settings = createDefaultRuntimeSettings();
        settings.authentication = {
          mode,
          canonicalOrigin: origin,
          ...(mode === 'hosted' && {
            activeOidc: {
              issuer: 'https://login.example.com',
              clientId: 'console',
              clientSecretRef: 'env:OIDC_SECRET',
              companyDomain: 'example.com',
              providerLabel: 'Example',
            },
          }),
        };
        saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
        vi.useFakeTimers({ toFake: ['Date'] });
        const now = new Date().toISOString();
        const expires = new Date(Date.now() + 120 * 60_000).toISOString();
        const repo = new PostgresAuthenticationRepository(runtime.service.db);
        await repo.createBrowserSession({
          appId: 'default',
          userId: await repo.ensureLocalAdministrator('default', now),
          sessionHash: hashAuthToken('session'),
          csrfHash: hashAuthToken('csrf'),
          idleExpiresAt: expires,
          absoluteExpiresAt: expires,
          reauthenticatedAt: now,
          now,
        });
        const headers = {
          origin,
          cookie: browserSessionCookieName(mode) + '=session',
          'x-csrf-token': 'csrf',
        };
        const renew = server.baseUrl + '/ui/api/auth/session/renew';
        const post = { method: 'POST', headers };
        const save = () =>
          fetch(server.baseUrl + '/ui/api/onboarding/model/check', {
            method: 'POST',
            headers: {
              ...headers,
              'content-type': 'application/json',
              'idempotency-key': 'renew-model',
            },
            body: JSON.stringify({
              providerId: 'anthropic',
              authMode: 'api_key',
              modelAlias: 'sonnet',
              agentHarness: 'auto',
              credentialPayload: { apiKey: 'sk-ant-renewal' },
            }),
          });
        async function expectExpired(response: Response) {
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({
            error: { code: 'REAUTHENTICATION_REQUIRED' },
          });
        }
        if (mode === 'hosted') {
          vi.setSystemTime(Date.now() + 11 * 60_000);
          expect((await fetch(renew, post)).status).toBe(404);
          await expectExpired(await save());
          return;
        }
        // Node fetch replaces Host, so send this request with the HTTP client.
        const status = await new Promise((resolve, reject) => {
          request(
            renew,
            {
              method: 'POST',
              headers: { ...headers, host: 'console.example.com' },
            },
            (res) => {
              res.resume();
              resolve(res.statusCode);
            },
          )
            .on('error', reject)
            .end();
        });
        expect(status).toBe(403);
        for (const invalid of [
          { cookie: '' },
          { origin: 'https://other.example.com' },
          { 'x-csrf-token': 'old' },
        ]) {
          const blocked = await fetch(renew, {
            method: 'POST',
            headers: { ...headers, ...invalid },
          });
          expect(blocked.status).toBe(403);
          expect(await blocked.json()).toMatchObject({
            error: {
              code: 'FORBIDDEN',
              message:
                'This request could not be verified. Reload the page, then try again.',
            },
          });
        }
        vi.setSystemTime(Date.now() + 9 * 60_000);
        const renewed = await fetch(renew, post);
        expect(renewed.status).toBe(200);
        expect(await renewed.json()).toEqual({
          renewedAt: new Date().toISOString(),
        });
        vi.setSystemTime(Date.now() + 9 * 60_000);
        expect((await save()).status).toBe(200);
        vi.setSystemTime(Date.now() + 52 * 60_000);
        await expectExpired(await fetch(renew, post));
        await expectExpired(await save());
      },
      60000,
    );
  },
);
