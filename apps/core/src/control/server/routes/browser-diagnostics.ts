import type { IncomingMessage, ServerResponse } from 'node:http';

import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import type { ControlRouteContext } from '../handler-context.js';
import { sendError, sendJson } from '../http.js';
import { activeSession } from './browser-auth.js';
import { readRuntimeReadiness } from './system.js';

export const diagnosticsPath = '/ui/api/diagnostics';

export async function handleBrowserDiagnostics(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlRouteContext,
  pathname: string,
  settings: { authentication: { mode: 'local' | 'hosted' } },
): Promise<boolean> {
  if (pathname !== diagnosticsPath) return false;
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
    sendError(res, 403, 'FORBIDDEN', 'You do not have access to diagnostics.');
    return true;
  }

  // Readiness belongs to the serving process, independent of the session's app.
  const {
    ready,
    checks: { draining, live_capacity, ...results },
  } = await readRuntimeReadiness(ctx);
  const checks = Object.entries(results).map(([name, status]) => ({
    name,
    status,
  }));
  sendJson(res, 200, { ready, draining, checks, liveCapacity: live_capacity });
  return true;
}
