import { once } from 'node:events';
import { createServer } from 'node:http';

import { PostgresOnboardingAssignmentStore } from '@core/adapters/storage/postgres/repositories/onboarding/assignment-store.postgres.js';
import { OnboardingAssignmentService } from '@core/application/onboarding/assignment-service.js';
import { createRepositoryRuntimeSecretProvider } from '@core/adapters/credentials/repository-runtime-secret-provider.js';
import { RuntimeSecretConversationDiscovery } from '@core/channels/control-provider-catalog.js';
import { RuntimeSecretConversationMembershipValidator } from '@core/channels/conversation-membership-validation.js';
import { editOnboardingAssignmentSettings } from '@core/config/settings/onboarding-assignment-settings.js';
import type { AppId } from '@core/domain/app/app.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { hashAuthToken } from '@core/application/auth/auth-foundations.js';
import { handleBrowserOnboardingRoutes } from '@core/control/server/routes/browser-onboarding.js';
import type { ControlRouteContext } from '@core/control/server/handler-context.js';
import type { PostgresIntegrationRuntime } from './postgres-integration-runtime.js';

const nativeFetch = globalThis.fetch.bind(globalThis);

export function createOnboardingAssignmentService(
  runtime: PostgresIntegrationRuntime,
  appId: AppId,
) {
  const secrets = createRepositoryRuntimeSecretProvider({
    appId,
    repository: runtime.repositories.capabilitySecrets,
  });
  return new OnboardingAssignmentService(
    new PostgresOnboardingAssignmentStore(
      runtime.service.db,
      new RuntimeSecretConversationMembershipValidator(secrets),
      editOnboardingAssignmentSettings,
      new RuntimeSecretConversationDiscovery(secrets),
    ),
  );
}

export async function openOnboardingBrowserApi(
  runtime: PostgresIntegrationRuntime,
  context: ControlRouteContext,
  appId: string,
) {
  _setRuntimeStorageForTest(runtime.storageRuntime);
  const authentication = new PostgresAuthenticationRepository(
    runtime.service.db,
  );
  const now = new Date().toISOString();
  const userId = await authentication.ensureLocalAdministrator(appId, now);
  const token = 'onboarding-browser-session';
  const csrf = 'onboarding-browser-csrf';
  const expires = new Date(Date.now() + 60_000).toISOString();
  await authentication.createBrowserSession({
    appId,
    userId,
    sessionHash: hashAuthToken(token),
    csrfHash: hashAuthToken(csrf),
    idleExpiresAt: expires,
    absoluteExpiresAt: expires,
    reauthenticatedAt: now,
    now,
  });
  let origin = 'http://127.0.0.1';
  const server = createServer((req, res) => {
    const url = new URL(req.url!, origin);
    void handleBrowserOnboardingRoutes(req, res, context, url.pathname, {
      authentication: { mode: 'local', canonicalOrigin: origin },
    }).catch(() => {
      res.statusCode = 500;
      res.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing browser API address');
  origin = `http://127.0.0.1:${address.port}`;

  return {
    request(
      method: string,
      pathname: string,
      body?: unknown,
      idempotencyKey = 'onboarding-browser',
    ) {
      return nativeFetch(new URL(pathname, origin), {
        method,
        headers: {
          cookie: `gantry_session=${token}`,
          origin,
          'x-csrf-token': csrf,
          'idempotency-key': idempotencyKey,
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    },
  };
}
