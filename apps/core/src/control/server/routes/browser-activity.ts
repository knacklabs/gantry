import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';

import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import type { AgentId } from '../../../domain/agent/agent.js';
import type { AppId } from '../../../domain/app/app.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import { sendError, sendJson } from '../http.js';
import { activeSession } from './browser-auth.js';

export const activityPath = '/ui/api/activity';
const auditPageSchema = z.coerce.number().int().min(1).max(42_949_673);

export const auditPageParameter = {
  name: 'page',
  in: 'query',
  schema: { ...auditPageSchema.toJSONSchema(), default: 1 },
};
export const auditPageResponseSchema = {
  type: 'object',
  required: ['events', 'page', 'pageSize', 'hasNext'],
  properties: {
    events: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'eventId',
          'eventType',
          'actor',
          'conversationId',
          'createdAt',
        ],
        properties: {
          eventId: { type: 'integer' },
          eventType: { type: 'string' },
          actor: { type: 'object' },
          conversationId: { type: ['string', 'null'] },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
    },
    page: auditPageSchema.toJSONSchema(),
    pageSize: { type: 'integer', const: 50 },
    hasNext: { type: 'boolean' },
  },
};

export async function handleBrowserActivity(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  url: URL,
  settings: { authentication: { mode: 'local' | 'hosted' } },
): Promise<boolean> {
  if (pathname !== activityPath) return false;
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
    sendError(res, 403, 'FORBIDDEN', 'You do not have access to activity.');
    return true;
  }
  return sendAuditPage(res, url, getRuntimeStorage(), session.appId as AppId);
}

export async function sendAuditPage(
  res: ServerResponse,
  url: URL,
  storage: ReturnType<typeof getRuntimeStorage>,
  appId: AppId,
  agentId?: AgentId,
): Promise<boolean> {
  const page = auditPageSchema.safeParse(url.searchParams.get('page') ?? 1);
  if (!page.success || url.searchParams.getAll('page').length > 1)
    return (
      sendError(
        res,
        400,
        'INVALID_REQUEST',
        'Audit page must be a positive whole number.',
      ),
      true
    );
  const events = await storage.repositories.runtimeEvents.listRuntimeEvents({
    appId,
    ...(agentId === undefined ? {} : { agentId }),
    auditPage: page.data,
    limit: 51,
  });
  sendJson(res, 200, {
    page: page.data,
    pageSize: 50,
    hasNext: events.length > 50,
    events: events.slice(0, 50).map((event) => ({
      eventId: event.eventId,
      eventType: event.eventType,
      actor: event.actor,
      conversationId: event.conversationId ?? null,
      createdAt: event.createdAt,
    })),
  });
  return true;
}
