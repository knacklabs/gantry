import fs from 'node:fs';
import { ServerResponse, type IncomingMessage } from 'node:http';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

vi.mock('@core/config/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@core/config/index.js')>()),
  getRuntimeSettingsForConfig: () => ({
    authentication: { mode: 'local', canonicalOrigin: 'http://localhost:3000' },
  }),
}));

import { handleBrowserAuthRoutes } from '@core/control/server/routes/browser-auth.js';

import {
  oidcStateCookie,
  oidcStateMatches,
  parseOidcConfiguration,
} from '@core/control/server/browser-oidc.js';

const repoRoot = path.resolve(
  new URL('../../../../..', import.meta.url).pathname,
);

it('browser authentication routes > keeps browser protocol routes separate and replay-safe', async () => {
  const source = fs.readFileSync(
    path.join(repoRoot, 'apps/core/src/control/server/routes/browser-auth.ts'),
    'utf8',
  );
  const oidc = fs.readFileSync(
    path.join(repoRoot, 'apps/core/src/control/server/browser-oidc.ts'),
    'utf8',
  );
  const server = fs.readFileSync(
    path.join(repoRoot, 'apps/core/src/control/server/index.ts'),
    'utf8',
  );
  const browserDispatch = fs.readFileSync(
    path.join(
      repoRoot,
      'apps/core/src/control/server/browser-route-dispatch.ts',
    ),
    'utf8',
  );
  const mcpServers = fs.readFileSync(
    path.join(
      repoRoot,
      'apps/core/src/control/server/routes/browser-mcp-servers.ts',
    ),
    'utf8',
  );

  expect(source).toContain("pathname === '/auth/local/authorize'");
  expect(source).toContain("pathname === '/auth/oidc/callback'");
  expect(source).toContain("pathname === '/auth/invitations/start'");
  expect(source).toContain("pathname === '/ui/api/auth/events'");
  expect(source).toContain("pathname === '/ui/api/auth/session'");
  expect(source).toContain('sendJson(res, 401, { mode });');
  expect(source).toContain('absoluteExpiresAt: session.absoluteExpiresAt');
  expect(source).toContain('consumeLocalAuthorizationCode');
  expect(source).toContain('consumeOidcTransaction');
  expect(source).toContain('oidcStateMatches(');
  expect(oidc).toContain('const nonce = createOpaqueToken()');
  expect(oidc).toContain('nonceHash: hashAuthToken(nonce)');
  expect(oidc).toContain('input.response.setHeader(');
  expect(oidc).toContain('? { oidcConfigJson: JSON.stringify(input.oidc) }');
  expect(oidc).toContain('configurationTest: input.configurationTest ?? false');
  expect(source).toContain(
    "target.searchParams.set('configuration-tested', '1')",
  );
  expect(source).toContain(
    "target.searchParams.set('configuration-test-failed', '1')",
  );
  expect(source).toContain(
    'reauthenticateSessionHash: hashAuthToken(sessionToken)',
  );
  expect(source).toContain('repo.revokeSession(');
  expect(source).toContain(
    "res.write('event: access-revoked\\ndata: {}\\n\\n')",
  );
  expect(source).toContain("res.write(': heartbeat\\n\\n')");
  expect(source).toContain('transaction.reauthenticateSessionHash');
  expect(source).toContain(
    'sessionHash: transaction.reauthenticateSessionHash',
  );
  expect(source).toContain('OIDC reauthentication session is invalid');
  expect(source).toContain('RUNTIME_EVENT_TYPES.AUTH_INVITATION_ACCEPTED');
  expect(source).toContain('RUNTIME_EVENT_TYPES.AUTH_INVITATION_REVOKED');
  expect(server.indexOf("if (routeProfile === 'ops')")).toBeLessThan(
    server.indexOf('handleBrowserControlRoutes('),
  );
  expect(
    browserDispatch.indexOf('browserRequestHasBearer(input.req)'),
  ).toBeLessThan(browserDispatch.indexOf('handleBrowserMcpServerRoutes('));
  expect(browserDispatch.indexOf('handleBrowserMcpServerRoutes(')).toBeLessThan(
    browserDispatch.indexOf('handleBrowserModelProviderRoutes('),
  );
  expect(mcpServers).toContain("'mcp:read'");
  expect(mcpServers).toContain("'mcp:admin'");
  expect(mcpServers).toContain('requireBrowserMutationSession({');
  expect(mcpServers).toContain('isRecentlyReauthenticated(');
  expect(source).toContain(
    'This authorization link can only be used on this Gantry host.',
  );
  expect(source).toContain('This invitation has already been used.');
  expect(source).toContain("pathname === '/ui/api/auth/invitations'");
  const request = { method: 'POST', headers: {} } as IncomingMessage;
  const response = new ServerResponse(request);
  expect(
    await handleBrowserAuthRoutes(
      request,
      response,
      {} as never,
      '/ui/api/auth/invitations/one-use-invitation',
    ),
  ).toBe(true);
  expect(response.statusCode).toBe(405);
  expect(response.getHeader('Allow')).toBe('DELETE');
  const invitationRoute = source
    .split("if (pathname === '/ui/api/auth/invitations')")[1]
    .split('const invitationMatch')[0];
  expect(invitationRoute).toContain("role === 'administrator'");
  expect(invitationRoute).toContain(
    '!isRecentlyReauthenticated(session.reauthenticatedAt)',
  );
  const candidateRoute = source.split(
    "if (pathname === '/ui/api/auth/config/candidate')",
  )[1];
  expect(candidateRoute).toContain('REAUTHENTICATION_REQUIRED');
  expect(candidateRoute).toContain('configurationTest: true');
  expect(candidateRoute).toContain('redirectUrl: await beginOidcSignIn');

  expect(
    parseOidcConfiguration({
      issuer: ' https://issuer.example/ ',
      clientId: ' client ',
      clientSecretRef: 'env:GOOGLE_OIDC_CLIENT_SECRET',
      companyDomain: ' Example.COM ',
      providerLabel: ' Example ',
    }),
  ).toEqual({
    issuer: 'https://issuer.example',
    clientId: 'client',
    clientSecretRef: 'env:GOOGLE_OIDC_CLIENT_SECRET',
    companyDomain: 'example.com',
    providerLabel: 'Example',
  });
  const unsafeIssuer = new URL('https://issuer.example');
  unsafeIssuer.username = 'fixture-user';
  unsafeIssuer.password = 'fixture-password';
  expect(
    parseOidcConfiguration({
      issuer: unsafeIssuer.toString(),
      clientId: 'client',
      clientSecretRef: 'env:GOOGLE_OIDC_CLIENT_SECRET',
      companyDomain: 'example.com',
      providerLabel: 'Example',
    }),
  ).toBeNull();
  expect(
    parseOidcConfiguration({
      issuer: 'https://issuer.example',
      clientId: 'client',
      clientSecretRef: 'not-a-secret-ref',
      companyDomain: 'example.com',
      providerLabel: 'Example',
    }),
  ).toBeNull();

  const hostedStateCookie = oidcStateCookie(
    'https://console.example',
    'opaque-state',
  );
  expect(hostedStateCookie).toContain('__Host-gantry-oidc-state=opaque-state');
  expect(hostedStateCookie).toContain('HttpOnly; SameSite=Lax');
  expect(hostedStateCookie).toContain('Secure');
  expect(
    oidcStateMatches(
      hostedStateCookie,
      'https://console.example',
      'opaque-state',
    ),
  ).toBe(true);
  expect(
    oidcStateMatches(
      hostedStateCookie,
      'https://console.example',
      'other-state',
    ),
  ).toBe(false);
  const localStateCookie = oidcStateCookie(
    'http://127.0.0.1:3939',
    'local-state',
  );
  expect(localStateCookie).toContain('gantry_oidc_state=local-state');
  expect(localStateCookie).not.toContain('Secure');
  expect(
    oidcStateMatches(localStateCookie, 'http://127.0.0.1:3939', 'local-state'),
  ).toBe(true);
});

it('keeps browser model provider configuration checks local', () => {
  const source = fs.readFileSync(
    path.join(
      repoRoot,
      'apps/core/src/control/server/routes/browser-model-providers.ts',
    ),
    'utf8',
  );

  expect(source).toContain("'credentials:read'");
  expect(source).toContain("'credentials:admin'");
  expect(source).toContain('requireBrowserMutationSession({');
  expect(source).toContain('isRecentlyReauthenticated(');
  expect(source).toContain('configuredProviderIds: new Set(');
  expect(source).toContain('reactivateDisabled: true');
  expect(source).not.toContain('message: result.message');
  expect(source).not.toContain('verifyModelProviderCredentialLive');
  expect(source).toContain('Credential is available to Gantry.');
  expect(source).toContain(
    'Gantry could not resolve this credential configuration.',
  );
});
