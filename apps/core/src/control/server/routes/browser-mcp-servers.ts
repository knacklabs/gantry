import { grantConsoleMcpAttachments } from '../../../adapters/storage/postgres/repositories/mcp-attachment-capability.postgres.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';

import {
  BulkAttachAgentsToMcpServerRequestSchema,
  ConnectMcpServerRequestSchema,
  DisableMcpServerRequestSchema,
  ReconnectMcpServerRequestSchema,
  TestMcpServerRequestSchema,
  UpdateAgentMcpServerBindingRequestSchema,
} from '@gantry/contracts';

import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import {
  isRecentlyReauthenticated,
  type ConsoleRole,
} from '../../../application/auth/auth-foundations.js';
import { OwnerAttentionService } from '../../../application/attention/owner-attention-service.js';
import { resolveMcpCredentialEnvForAgent } from '../../../application/capability-secrets/mcp-secret-projection.js';
import { McpServerService } from '../../../application/mcp/mcp-server-service.js';
import { discoverSavedMcpServerTools } from '../../../application/mcp/mcp-server-tool-discovery.js';
import { defaultHostnameLookup } from '../../../infrastructure/network/hostname-lookup.js';
import type { AgentId } from '../../../domain/agent/agent.js';
import type { AppId } from '../../../domain/app/app.js';
import type {
  AgentMcpServerBinding,
  McpServerDefinition,
  McpServerId,
} from '../../../domain/mcp/mcp-servers.js';
import type { ControlRouteContext } from '../handler-context.js';
import { isCanonicalBrowserOrigin } from '../browser-auth-boundary.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import { readJson, sendError, sendJson } from '../http.js';
import {
  activeSession,
  requireBrowserMutationSession,
} from './browser-auth.js';

type BrowserMcpSettings = {
  authentication: { mode: 'local' | 'hosted'; canonicalOrigin: string };
};

const BROWSER_AGENT_MCP_SERVER_PATH =
  /^\/ui\/api\/agents\/([^/]+)\/mcp-servers\/([^/]+)$/;

export function isBrowserMcpServerPath(pathname: string): boolean {
  return (
    pathname.startsWith('/ui/api/mcp-servers') ||
    BROWSER_AGENT_MCP_SERVER_PATH.test(pathname)
  );
}

function service() {
  const storage = getRuntimeStorage();
  return new McpServerService(
    storage.repositories.mcpServers,
    storage.repositories.agents,
    { lookupHostname: defaultHostnameLookup },
  );
}

export async function handleBrowserMcpServerRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlRouteContext,
  pathname: string,
  settings: BrowserMcpSettings,
): Promise<boolean> {
  if (!isBrowserMcpServerPath(pathname)) return false;
  const mode = settings.authentication.mode;
  const appIdFor = (session: { appId: string }) => session.appId as AppId;
  if (pathname === '/ui/api/mcp-servers' && req.method === 'GET') {
    const session = await activeSession(req, mode);
    if (!session)
      return sendBrowserError(res, 401, 'UNAUTHORIZED', 'Sign in is required.');
    if (!browserRoleAllowsScope(session.role as ConsoleRole, 'mcp:read'))
      return sendBrowserError(
        res,
        403,
        'FORBIDDEN',
        'Viewer access is required.',
      );
    const storage = getRuntimeStorage();
    const appId = appIdFor(session);
    const [servers, agents] = await Promise.all([
      service().listServers({ appId, limit: 500 }),
      storage.repositories.agents.listAgents(appId),
    ]);
    const bindings = await Promise.all(
      agents.map(async (agent) => ({
        agent,
        bindings: await service().listAgentBindings({
          appId,
          agentId: agent.id,
          limit: 500,
        }),
      })),
    );
    sendJson(res, 200, {
      role: session.role,
      servers: servers.map((server) =>
        browserServer(
          server,
          bindings.flatMap(({ agent, bindings: rows }) =>
            rows
              .filter(
                (binding) =>
                  binding.serverId === server.id && binding.status === 'active',
              )
              .map((binding) => ({
                agentId: agent.id,
                name: agent.name,
                binding,
              })),
          ),
        ),
      ),
      agents: agents.map((agent) => ({ id: agent.id, name: agent.name })),
    });
    return true;
  }
  const eligibleAgents = pathname.match(
    /^\/ui\/api\/mcp-servers\/([^/]+)\/eligible-agents$/,
  );
  if (eligibleAgents && req.method === 'GET') {
    const session = await activeSession(req, mode);
    if (!session)
      return sendBrowserError(res, 401, 'UNAUTHORIZED', 'Sign in is required.');
    if (!browserRoleAllowsScope(session.role as ConsoleRole, 'mcp:read'))
      return sendBrowserError(
        res,
        403,
        'FORBIDDEN',
        'Viewer access is required.',
      );
    const appId = appIdFor(session);
    const storage = getRuntimeStorage();
    const serverId = decodeURIComponent(eligibleAgents[1]) as McpServerId;
    const server = await storage.repositories.mcpServers.getServer(serverId);
    if (!server || server.appId !== appId)
      return sendBrowserError(res, 404, 'NOT_FOUND', 'MCP server not found.');
    const search = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const page = Math.max(
      1,
      Number.parseInt(search.get('page') ?? '1', 10) || 1,
    );
    const pageSize = Math.min(
      100,
      Math.max(1, Number.parseInt(search.get('pageSize') ?? '25', 10) || 25),
    );
    const q = search.get('q')?.trim() || undefined;
    const result = storage.repositories.agents.listAgentsPage
      ? await storage.repositories.agents.listAgentsPage({
          appId,
          page,
          pageSize,
          search: q,
          sort: 'name',
          direction: 'asc',
        })
      : (() => {
          throw new Error('Paginated agent listing is unavailable.');
        })();
    const bindings =
      await storage.repositories.mcpServers.listAgentBindingsForAgents({
        appId,
        agentIds: result.data.map((agent) => agent.id),
      });
    const attached = new Set(
      bindings
        .filter(
          (binding) =>
            binding.serverId === serverId && binding.status === 'active',
        )
        .map((binding) => binding.agentId),
    );
    sendJson(res, 200, {
      agents: result.data.map((agent) => ({
        id: agent.id,
        name: agent.name,
        status: agent.status,
        attachment: attached.has(agent.id) ? 'attached' : 'eligible',
      })),
      page,
      pageSize,
      total: result.total,
    });
    return true;
  }
  const toolList = pathname.match(/^\/ui\/api\/mcp-servers\/([^/]+)\/tools$/);
  if (toolList && req.method === 'GET') {
    const session = await activeSession(req, mode);
    if (!session)
      return sendBrowserError(res, 401, 'UNAUTHORIZED', 'Sign in is required.');
    // Discovery can borrow an employee's login, so it needs administrator access.
    if (!browserRoleAllowsScope(session.role as ConsoleRole, 'mcp:admin'))
      return sendBrowserError(
        res,
        403,
        'FORBIDDEN',
        'Administrator access is required.',
      );
    const appId = appIdFor(session);
    const storage = getRuntimeStorage();
    const serverId = decodeURIComponent(toolList[1]) as McpServerId;
    const server = await storage.repositories.mcpServers.getServer(serverId);
    if (!server || server.appId !== appId)
      return sendBrowserError(res, 404, 'NOT_FOUND', 'MCP server not found.');
    try {
      const result = await discoverSavedMcpServerTools(
        {
          server,
          mcpServers: storage.repositories.mcpServers,
          listActiveAgentIds: async () =>
            (await storage.repositories.agents.listAgents(appId))
              .filter((agent) => agent.status === 'active')
              .map((agent) => agent.id),
          resolveCredentialEnv: (agentId) =>
            resolveMcpCredentialEnvForAgent({
              appId,
              agentId,
              mcpServers: storage.repositories.mcpServers,
              secrets: storage.repositories.capabilitySecrets,
              serverIds: [server.id],
            }),
        },
        {
          lookupHostname: defaultHostnameLookup,
          egressDenylist: ctx.getEgressSettings?.().denylist,
        },
      );
      sendJson(res, 200, result);
    } catch (error) {
      return sendBrowserError(
        res,
        400,
        'INVALID_REQUEST',
        error instanceof Error ? error.message : 'Could not list tools.',
      );
    }
    return true;
  }
  const session = await requireBrowserMutationSession({
    req,
    res,
    mode,
    originIsValid: isCanonicalBrowserOrigin(
      req,
      settings.authentication.canonicalOrigin,
    ),
  });
  if (!session) return true;
  if (!browserRoleAllowsScope(session.role as ConsoleRole, 'mcp:admin'))
    return sendBrowserError(
      res,
      403,
      'FORBIDDEN',
      'Administrator access is required.',
    );
  if (
    mode === 'hosted' &&
    !isRecentlyReauthenticated(session.reauthenticatedAt)
  )
    return sendBrowserError(
      res,
      401,
      'REAUTHENTICATION_REQUIRED',
      'Sign in again to continue.',
    );
  const appId = appIdFor(session);
  try {
    if (pathname === '/ui/api/mcp-servers' && req.method === 'POST') {
      const parsed = ConnectMcpServerRequestSchema.safeParse(
        await readJson(req),
      );
      if (!parsed.success || (parsed.data.appId && parsed.data.appId !== appId))
        return sendBrowserError(
          res,
          400,
          'INVALID_REQUEST',
          'Invalid MCP server connect.',
        );
      const server = await service().connectServer({
        appId,
        name: parsed.data.name,
        displayName: parsed.data.displayName,
        description: parsed.data.description,
        createdBy: `browser:${session.userId}`,
        requestedReason: parsed.data.requestedReason,
        transportConfig: parsed.data.config,
        allowedToolPatterns: parsed.data.allowedToolPatterns,
        autoApproveToolPatterns: parsed.data.autoApproveToolPatterns,
        credentialRefs: parsed.data.credentialRefs,
        networkHosts: parsed.data.networkHosts,
        sandboxProfileId: parsed.data.sandboxProfileId,
        riskClass: parsed.data.riskClass,
      });
      sendJson(res, 201, { server: browserServer(server, []) });
      return true;
    }
    const bulkBinding = pathname.match(
      /^\/ui\/api\/mcp-servers\/([^/]+)\/agents$/,
    );
    if (bulkBinding && req.method === 'PUT') {
      const parsed = BulkAttachAgentsToMcpServerRequestSchema.safeParse(
        await readJson(req),
      );
      if (!parsed.success)
        return sendBrowserError(
          res,
          400,
          'INVALID_REQUEST',
          'Choose one or more agents to attach.',
        );
      const bindings = await service().bindToAgents({
        appId,
        agentIds: parsed.data.agentIds as AgentId[],
        serverId: decodeURIComponent(bulkBinding[1]) as McpServerId,
      });
      for (const binding of bindings) {
        await grantConsoleMcpAttachments(getRuntimeStorage().service.db, {
          appId,
          agentId: binding.agentId,
          serverIds: [binding.serverId],
        });
      }
      await ctx.syncSettingsFromProjection(appId);
      sendJson(res, 200, { attached: bindings.length });
      return true;
    }
    const allowedTools = pathname.match(
      /^\/ui\/api\/mcp-servers\/([^/]+)\/allowed-tools$/,
    );
    if (allowedTools && req.method === 'PUT') {
      const parsed = AllowedToolsRequestSchema.safeParse(await readJson(req));
      if (!parsed.success)
        return sendBrowserError(
          res,
          400,
          'INVALID_REQUEST',
          'Send a list of tool names.',
        );
      const server = await service().updateAllowedTools({
        appId,
        serverId: decodeURIComponent(allowedTools[1]) as McpServerId,
        allowedToolPatterns: parsed.data.allowedToolPatterns,
        updatedBy: `browser:${session.userId}`,
      });
      await ctx.syncSettingsFromProjection(appId);
      if (server.allowedToolPatterns.length > 0) {
        await resolveAccessRefusals(appId, server.id);
      }
      sendJson(res, 200, { server: browserServer(server, []) });
      return true;
    }
    const action = pathname.match(
      /^\/ui\/api\/mcp-servers\/([^/]+)\/(test|disable|reconnect)$/,
    );
    if (action && req.method === 'POST') {
      const serverId = decodeURIComponent(action[1]) as McpServerId;
      if (action[2] === 'test') {
        const parsed = TestMcpServerRequestSchema.safeParse(
          await readJson(req),
        );
        if (
          !parsed.success ||
          (parsed.data.appId && parsed.data.appId !== appId)
        )
          return sendBrowserError(
            res,
            400,
            'INVALID_REQUEST',
            'Invalid MCP server test.',
          );
        const result = await service().testServer({
          appId,
          serverId,
          testedBy: `browser:${session.userId}`,
        });
        sendJson(res, 200, {
          ok: result.ok,
          message: result.message,
          server: browserServer(result.server, []),
        });
        return true;
      }
      if (action[2] === 'reconnect') {
        const parsed = ReconnectMcpServerRequestSchema.safeParse(
          await readJson(req),
        );
        if (
          !parsed.success ||
          (parsed.data.appId && parsed.data.appId !== appId)
        )
          return sendBrowserError(
            res,
            400,
            'INVALID_REQUEST',
            'Invalid MCP server reconnect.',
          );
        const server = await service().reconnectServer({
          appId,
          serverId,
          reconnectedBy: `browser:${session.userId}`,
          reason: parsed.data.reason,
        });
        await ctx.syncSettingsFromProjection(appId);
        sendJson(res, 200, { server: browserServer(server, []) });
        return true;
      }
      const parsed = DisableMcpServerRequestSchema.safeParse(
        await readJson(req),
      );
      if (!parsed.success || (parsed.data.appId && parsed.data.appId !== appId))
        return sendBrowserError(
          res,
          400,
          'INVALID_REQUEST',
          'Invalid MCP server disable.',
        );
      const server = await service().disableServer({
        appId,
        serverId,
        disabledBy: `browser:${session.userId}`,
        reason: parsed.data.reason,
      });
      await ctx.syncSettingsFromProjection(appId);
      sendJson(res, 200, { server: browserServer(server, []) });
      return true;
    }
    const binding = pathname.match(
      /^\/ui\/api\/mcp-servers\/([^/]+)\/agents\/([^/]+)$/,
    );
    if (binding && ['PUT', 'PATCH', 'DELETE'].includes(req.method ?? '')) {
      const serverId = decodeURIComponent(binding[1]) as McpServerId;
      const agentId = decodeURIComponent(binding[2]) as AgentId;
      if (req.method === 'DELETE') {
        const result = await service().unbindFromAgent({
          appId,
          agentId,
          serverId,
        });
        await ctx.syncSettingsFromProjection(appId);
        sendJson(res, 200, {
          binding: result ? browserBinding(result) : null,
        });
        return true;
      }
      const parsed = UpdateAgentMcpServerBindingRequestSchema.safeParse(
        await readJson(req),
      );
      if (!parsed.success || (parsed.data.appId && parsed.data.appId !== appId))
        return sendBrowserError(
          res,
          400,
          'INVALID_REQUEST',
          'Invalid MCP server binding.',
        );
      const result = await service().bindToAgent({
        appId,
        agentId,
        serverId,
        required: parsed.data.required,
        allowedToolPatterns: parsed.data.allowedToolPatterns,
      });
      await grantConsoleMcpAttachments(getRuntimeStorage().service.db, {
        appId,
        agentId,
        serverIds: [serverId],
      });
      await ctx.syncSettingsFromProjection(appId);
      sendJson(res, 200, { binding: browserBinding(result) });
      return true;
    }
  } catch (error) {
    return sendBrowserError(
      res,
      400,
      'INVALID_REQUEST',
      error instanceof Error ? error.message : 'Invalid MCP server request.',
    );
  }
  return sendBrowserError(res, 404, 'NOT_FOUND', 'MCP server route not found.');
}

const AllowedToolsRequestSchema = z
  .object({
    allowedToolPatterns: z.array(z.string().max(200)).max(1000),
  })
  .strict();

/** Clears refused-access items for this server; refusal keys hold the agent id. */
async function resolveAccessRefusals(appId: AppId, serverId: McpServerId) {
  const storage = getRuntimeStorage();
  const attention = new OwnerAttentionService(() => storage.repositories);
  for (const agent of await storage.repositories.agents.listAgents(appId)) {
    await attention.resolve({
      appId,
      keyPrefix: `access_refused:${agent.id}:${serverId}`,
    });
  }
}

function browserBinding(binding: AgentMcpServerBinding) {
  return {
    status: binding.status,
    required: binding.required,
    allowedToolPatterns: binding.allowedToolPatterns,
  };
}

function browserServer(
  server: McpServerDefinition,
  bindings: Array<{
    agentId: string;
    name: string;
    binding: {
      status: string;
      required: boolean;
      allowedToolPatterns: string[];
    };
  }>,
) {
  return {
    id: server.id,
    name: server.name,
    displayName: server.displayName,
    description: server.description,
    status: server.status,
    createdSource: server.createdSource,
    riskClass: server.riskClass,
    transport: server.transport,
    ...browserEndpoint(server.config.url),
    templateId: server.config.templateId,
    args: server.config.args,
    allowedToolPatterns: server.allowedToolPatterns,
    credentialRefs: server.credentialRefs,
    networkHosts: server.networkHosts,
    sandboxProfileId: server.sandboxProfileId,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
    bindings,
  };
}

function browserEndpoint(url: string | undefined) {
  if (!url) return {};
  const endpoint = new URL(url);
  const endpointHasParameters = Boolean(endpoint.search || endpoint.hash);
  endpoint.search = '';
  endpoint.hash = '';
  return { endpoint: endpoint.toString(), endpointHasParameters };
}

function sendBrowserError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
): true {
  sendError(res, status, code, message);
  return true;
}
