import type { IncomingMessage, ServerResponse } from 'node:http';

import { getConfiguredModelProvidersForApp } from '../../../adapters/storage/postgres/runtime-store.js';
import { listModelCatalogEntries } from '../../../shared/model-catalog.js';
import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import { sendError, sendJson } from '../http.js';
import { activeSession } from './browser-auth.js';

export const modelsPath = '/ui/api/models';

export async function handleBrowserModels(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  settings: { authentication: { mode: 'local' | 'hosted' } },
): Promise<boolean> {
  if (pathname !== modelsPath) return false;
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    return true;
  }
  const session = await activeSession(req, settings.authentication.mode);
  if (!session) {
    sendError(res, 401, 'UNAUTHORIZED', 'Sign in is required.');
    return true;
  }
  if (!browserRoleAllowsScope(session.role as ConsoleRole, 'sessions:read')) {
    sendError(res, 403, 'FORBIDDEN', 'You do not have access to models.');
    return true;
  }

  // A failed credential read must not mark the entire catalog unconfigured.
  const configured = await getConfiguredModelProvidersForApp(session.appId);
  const models = listModelCatalogEntries().map(
    ({ id, displayName, modelRoute }) => ({
      id,
      displayName,
      routeLabel: modelRoute.label,
      available: configured.has(modelRoute.id),
    }),
  );
  sendJson(res, 200, { models });
  return true;
}
