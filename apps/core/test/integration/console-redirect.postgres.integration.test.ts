// Fix: after-sign-in-the-redirect-omits-the-tra
import { randomBytes } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';

import { OidcAdapter } from '@core/adapters/auth/oidc-adapter.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import {
  createDefaultRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { startTestControlServer } from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

// reason: This integration test needs the Postgres database supplied by CI.
const test = hasPostgresIntegrationDatabase ? it : it.skip;

test('opens the console after hosted sign-in and confirms reauthentication', async () => {
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
  vi.stubEnv('OIDC_SECRET', 'test-secret');
  const runtime = await createPostgresIntegrationRuntime();
  onTestFinished(() => runtime.cleanup());
  _setRuntimeStorageForTest(runtime.storageRuntime);
  const server = await startTestControlServer({
    token: 'console-redirect',
    appId: 'default',
    scopes: ['memory:read'],
  });
  onTestFinished(() => server.close());
  const canonicalOrigin = 'https://console.example.com';
  const issuer = 'https://login.example.com';
  const settings = createDefaultRuntimeSettings();
  settings.authentication = {
    mode: 'hosted',
    canonicalOrigin,
    activeOidc: {
      issuer,
      clientId: 'console',
      clientSecretRef: 'env:OIDC_SECRET',
      companyDomain: 'example.com',
      providerLabel: 'Example',
    },
  };
  saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
  vi.spyOn(OidcAdapter.prototype, 'discover').mockResolvedValue({
    issuer,
    authorization_endpoint: issuer + '/authorize',
    token_endpoint: issuer + '/token',
    jwks_uri: issuer + '/keys',
    id_token_signing_alg_values_supported: ['RS256'],
  });
  vi.spyOn(OidcAdapter.prototype, 'exchangeCode').mockResolvedValue({
    idToken: 'test',
  });
  vi.spyOn(OidcAdapter.prototype, 'validateIdToken').mockResolvedValue({
    issuer,
    subject: 'viewer',
    emailVerified: true,
    email: 'viewer@example.com',
    hostedDomain: 'example.com',
  });

  async function signIn(action: string, cookie = '') {
    const base = server.baseUrl + '/auth/oidc/';
    const start = await fetch(base + action, {
      redirect: 'manual',
      headers: { cookie },
    });
    const state = new URL(start.headers.get('location')!).searchParams.get(
      'state',
    );
    expect(state).toBeTruthy();
    const stateCookie = start.headers.get('set-cookie')!.split(';')[0];
    return fetch(base + 'callback?code=test&state=' + state, {
      redirect: 'manual',
      headers: { cookie: stateCookie },
    });
  }

  const login = await signIn('start');
  expect(login.status).toBe(302);
  expect.soft(login.headers.get('location')).toBe(canonicalOrigin + '/ui/');
  const reauth = await signIn(
    'reauth',
    login.headers.get('set-cookie')!.split(';')[0],
  );
  expect(reauth.status).toBe(302);
  expect(reauth.headers.get('location')).toBe(
    canonicalOrigin + '/ui/?reauthenticated=1',
  );
});
