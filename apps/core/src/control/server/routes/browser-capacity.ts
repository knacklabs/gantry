import type { IncomingMessage, ServerResponse } from 'node:http';

import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import { sendError, sendJson } from '../http.js';
import { activeSession } from './browser-auth.js';
import { runtimeQuery } from './system.js';
import {
  readBackgroundSlots,
  readHealthyWorkersByRole,
  readLiveBacklog,
  readLiveSlots,
} from '../system-health.js';

export const capacityPath = '/ui/api/capacity';

const count = { type: 'integer', minimum: 0 };
const limit = { type: ['integer', 'null'], minimum: 0 };
const properties = {
  liveLimit: limit,
  jobLimit: limit,
  liveInUse: count,
  jobsInUse: count,
  waiting: count,
  oldestWaitSeconds: count,
};
const capacitySchema = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
};

export const capacityOperation = {
  operationId: 'getBrowserCapacity',
  summary:
    'Show installation-wide configured limits, live and job slots in use, waiting messages and their oldest wait.',
  security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
  'x-gantry-required-scopes': ['sessions:read'],
  responses: {
    '200': {
      description:
        'A null limit means no healthy workers are reporting for that work.',
      content: { 'application/json': { schema: capacitySchema } },
    },
    '401': { description: 'Sign in is required.' },
    '403': { description: 'Access denied.' },
  },
};

export async function handleBrowserCapacity(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  settings: {
    authentication: { mode: 'local' | 'hosted' };
    runtime: { queue: { maxMessageRuns: number; maxJobRuns: number } };
  },
): Promise<boolean> {
  if (pathname !== capacityPath) return false;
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
    sendError(res, 403, 'FORBIDDEN', 'You do not have access to capacity.');
    return true;
  }

  const [workers, [live], jobs, [backlog]] = await Promise.all([
    readHealthyWorkersByRole(runtimeQuery),
    readLiveSlots(runtimeQuery),
    readBackgroundSlots(runtimeQuery),
    readLiveBacklog(runtimeQuery),
  ]);
  const { maxMessageRuns, maxJobRuns } = settings.runtime.queue;
  sendJson(res, 200, {
    liveLimit: workers.live ? workers.live * maxMessageRuns : null,
    jobLimit: workers.jobs ? workers.jobs * maxJobRuns : null,
    liveInUse: live.count,
    jobsInUse: jobs.reduce((total, row) => total + row.count, 0),
    waiting: backlog.count,
    oldestWaitSeconds: backlog.oldest_age_seconds,
  });
  return true;
}
