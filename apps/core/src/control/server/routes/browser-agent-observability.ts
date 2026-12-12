import { z } from 'zod';
import { isCanonicalBrowserOrigin } from '../browser-auth-boundary.js';
import { PostgresPersonIdentityRepository } from '../../../adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import { buildAgentWorkflowMap } from '../../../application/agents/agent-workflow-map.js';
import { capabilityService } from './browser-agents-helpers.js';
import type { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import type { AgentId } from '../../../domain/agent/agent.js';
import type { AppId } from '../../../domain/app/app.js';
import { sendError, sendJson } from '../http.js';

const AGENT_WORKFLOW_MAP_PATH = /^\/ui\/api\/agents\/([^/]+)\/workflow-map$/;
const auditPageSchema = z.coerce.number().int().min(1).max(42_949_673);
const AGENT_AUDIT_PATH = /^\/ui\/api\/agents\/([^/]+)\/audit$/;
const AGENT_USAGE_PATH = /^\/ui\/api\/agents\/([^/]+)\/usage$/;

type RuntimeStorage = ReturnType<typeof getRuntimeStorage>;

export async function handleBrowserAgentObservabilityRoutes(input: {
  req: import('node:http').IncomingMessage;
  canonicalOrigin: string;
  res: import('node:http').ServerResponse;
  pathname: string;
  url: URL;
  storage: RuntimeStorage;
  appId: AppId;
}): Promise<boolean> {
  const mapMatch = input.pathname.match(AGENT_WORKFLOW_MAP_PATH);
  const auditMatch = input.pathname.match(AGENT_AUDIT_PATH);
  if (
    (mapMatch || auditMatch) &&
    (input.req.headers['sec-fetch-site'] === 'cross-site' ||
      (input.req.headers.origin !== undefined &&
        !isCanonicalBrowserOrigin(input.req, input.canonicalOrigin)))
  )
    return (
      sendError(input.res, 403, 'FORBIDDEN', 'Same-origin access is required.'),
      true
    );
  if (mapMatch) {
    const agent = await input.storage.repositories.agents.getAgent(
      decodeURIComponent(mapMatch[1]!) as AgentId,
    );
    if (!agent || agent.appId !== input.appId)
      return (sendError(input.res, 404, 'NOT_FOUND', 'Agent not found.'), true);
    sendJson(
      input.res,
      200,
      await buildAgentWorkflowMap(
        input.storage,
        input.appId,
        agent,
        capabilityService(input.storage),
        new PostgresPersonIdentityRepository(input.storage.service.db),
      ),
    );
    return true;
  }
  if (auditMatch) {
    const agentId = decodeURIComponent(auditMatch[1]!) as AgentId;
    const agent = await input.storage.repositories.agents.getAgent(agentId);
    if (!agent || agent.appId !== input.appId)
      return (sendError(input.res, 404, 'NOT_FOUND', 'Agent not found.'), true);
    const page = auditPageSchema.safeParse(
      input.url.searchParams.get('page') ?? 1,
    );
    if (!page.success || input.url.searchParams.getAll('page').length > 1)
      return (
        sendError(
          input.res,
          400,
          'INVALID_REQUEST',
          'Audit page must be a positive whole number.',
        ),
        true
      );
    const events =
      await input.storage.repositories.runtimeEvents.listRuntimeEvents({
        appId: input.appId,
        agentId,
        auditPage: page.data,
        limit: 51,
      });
    sendJson(input.res, 200, {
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
  const usageMatch = input.pathname.match(AGENT_USAGE_PATH);
  if (!usageMatch) return false;
  const agentId = decodeURIComponent(usageMatch[1]!) as AgentId;
  const agent = await input.storage.repositories.agents.getAgent(agentId);
  if (!agent || agent.appId !== input.appId)
    return (sendError(input.res, 404, 'NOT_FOUND', 'Agent not found.'), true);
  const now = new Date();
  const from = new Date(now);
  if (input.url.searchParams.get('range') === 'today') {
    from.setUTCHours(0, 0, 0, 0);
  } else {
    from.setUTCDate(from.getUTCDate() - 6);
    from.setUTCHours(0, 0, 0, 0);
  }
  const usage = await input.storage.repositories.runtimeEvents.queryUsage({
    appId: input.appId,
    agentId,
    from: from.toISOString(),
    to: now.toISOString(),
    groupBy: 'day',
  });
  sendJson(input.res, 200, { usage });
  return true;
}
