import { sendAuditPage } from './browser-activity.js';
import { isCanonicalBrowserOrigin } from '../browser-auth-boundary.js';
import { PostgresPersonIdentityRepository } from '../../../adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import { buildAgentWorkflowMap } from '../../../application/agents/agent-workflow-map.js';
import { capabilityService } from './browser-agents-helpers.js';
import type { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import type { AgentId } from '../../../domain/agent/agent.js';
import type { AppId } from '../../../domain/app/app.js';
import { sendError, sendJson } from '../http.js';

const AGENT_WORKFLOW_MAP_PATH = /^\/ui\/api\/agents\/([^/]+)\/workflow-map$/;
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
    return sendAuditPage(
      input.res,
      input.url,
      input.storage,
      input.appId,
      agentId,
    );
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
