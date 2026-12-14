import type { IncomingMessage, ServerResponse } from 'node:http';

import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import type { EgressSettings } from '../../../shared/egress-policy.js';
import type { YoloModeSettings } from '../../../shared/yolo-mode-policy.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import { sendError, sendJson } from '../http.js';
import { activeSession } from './browser-auth.js';

export const guardrailsPath = '/ui/api/guardrails';

const count = { type: 'integer', minimum: 0 };
const properties = {
  blockedHostCount: count,
  trustedFolderCount: count,
  autoApprove: { type: 'boolean' },
  blockedPatternCount: count,
  sandboxProvider: { type: 'string', enum: ['direct', 'sandbox_runtime'] },
  cpuSeconds: count,
  memoryMb: count,
  maxProcesses: count,
};
export const guardrailsSchema = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
};

export async function handleBrowserGuardrails(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  settings: {
    authentication: { mode: 'local' | 'hosted' };
    permissions: {
      egress: EgressSettings;
      trustedRoots: string[];
      yoloMode: YoloModeSettings;
    };
    runtime: {
      sandbox: {
        provider: 'direct' | 'sandbox_runtime';
        resourceLimits: {
          cpuSeconds: number;
          memoryMb: number;
          maxProcesses: number;
        };
      };
    };
  },
): Promise<boolean> {
  if (pathname !== guardrailsPath) return false;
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
  if (!browserRoleAllowsScope(session.role as ConsoleRole, 'agents:admin')) {
    sendError(res, 403, 'FORBIDDEN', 'You do not have access to guardrails.');
    return true;
  }

  const { egress, trustedRoots, yoloMode } = settings.permissions;
  const { provider, resourceLimits } = settings.runtime.sandbox;
  const { cpuSeconds, memoryMb, maxProcesses } = resourceLimits;
  sendJson(res, 200, {
    blockedHostCount: egress.denylist.length,
    trustedFolderCount: trustedRoots.length,
    autoApprove: yoloMode.enabled,
    blockedPatternCount:
      yoloMode.denylist.length + yoloMode.denylistPaths.length,
    sandboxProvider: provider,
    cpuSeconds,
    memoryMb,
    maxProcesses,
  });
  return true;
}
