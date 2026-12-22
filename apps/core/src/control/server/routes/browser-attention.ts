import type { IncomingMessage, ServerResponse } from 'node:http';

import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { OwnerAttentionService } from '../../../application/attention/owner-attention-service.js';
import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import type { AppId } from '../../../domain/app/app.js';
import type { OwnerAttentionItem } from '../../../domain/attention/owner-attention.js';
import { isCanonicalBrowserOrigin } from '../browser-auth-boundary.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import { sendError, sendJson } from '../http.js';
import { errors, type JsonSchema } from '../openapi-route-helpers.js';
import {
  activeSession,
  requireBrowserMutationSession,
} from './browser-auth.js';

const attentionPath = '/ui/api/attention';
const dismissPath = /^\/ui\/api\/attention\/([^/]+)\/dismiss$/;

export function isBrowserAttentionPath(pathname: string) {
  return pathname === attentionPath || dismissPath.test(pathname);
}

type AttentionFix = {
  label: string;
  to: string;
  search?: Record<string, string>;
};

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/**
 * The Console fix link, built from the item's kind and stored ids only. The
 * agent's own words (server names, reasons) never shape a link.
 */
function attentionFix(
  item: OwnerAttentionItem,
  employeeExists: boolean,
): AttentionFix | null {
  const { detail } = item;
  const employee = (tab: string, label: string) =>
    item.agentId && employeeExists
      ? {
          label,
          to: `/agents/${encodeURIComponent(item.agentId)}`,
          search: { tab },
        }
      : null;
  const toolServer = () => {
    const serverId = text(detail.serverId);
    return {
      label: 'Open tool server',
      to: '/mcp-servers',
      ...(serverId ? { search: { server: serverId, tab: 'overview' } } : {}),
    };
  };
  switch (item.kind) {
    case 'access_refused':
      return detail.refusal === 'catalog_conflict'
        ? employee('access', 'Open access')
        : toolServer();
    case 'approval_not_delivered':
      return employee('approvals', 'Open approvals');
    case 'credential_missing':
      if (detail.login === 'model')
        return { label: 'Open Model providers', to: '/providers' };
      if (detail.login === 'mcp') return toolServer();
      return null;
    case 'internal_error':
      return { label: 'Open diagnostics', to: '/diagnostics' };
  }
}

function attentionCommand(item: OwnerAttentionItem): string | null {
  const target = item.detail.fixTarget;
  if (!target || typeof target !== 'object') return null;
  const { screen, command } = target as Record<string, unknown>;
  return screen === 'command' ? (text(command) ?? null) : null;
}

async function listAttention(appId: AppId) {
  const storage = getRuntimeStorage();
  const [items, agents] = await Promise.all([
    new OwnerAttentionService(() => storage.repositories).listOpen({ appId }),
    storage.repositories.agents.listAgents(appId),
  ]);
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  return items.map((item) => {
    const name = item.agentId ? names.get(item.agentId as never) : undefined;
    return {
      id: item.id,
      kind: item.kind,
      summary: item.summary,
      nextStep: text(item.detail.nextStep) ?? null,
      command: attentionCommand(item),
      employee:
        item.agentId && name !== undefined
          ? { id: item.agentId, name: name.trim() || 'An employee' }
          : null,
      count: item.count,
      firstSeenAt: item.createdAt,
      lastSeenAt: item.lastSeenAt,
      fix: attentionFix(item, name !== undefined),
    };
  });
}

export async function handleBrowserAttentionRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  settings: {
    authentication: { mode: 'local' | 'hosted'; canonicalOrigin: string };
  },
): Promise<boolean> {
  if (!isBrowserAttentionPath(pathname)) return false;
  const match = dismissPath.exec(pathname);
  const method = match ? 'POST' : 'GET';
  if (req.method !== method) {
    res.setHeader('Allow', method);
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    return true;
  }
  const { mode, canonicalOrigin } = settings.authentication;
  const session = match
    ? await requireBrowserMutationSession({
        req,
        res,
        mode,
        originIsValid: isCanonicalBrowserOrigin(req, canonicalOrigin),
      })
    : await activeSession(req, mode);
  if (!session) {
    if (!match) sendError(res, 401, 'UNAUTHORIZED', 'Sign in is required.');
    return true;
  }
  if (!browserRoleAllowsScope(session.role as ConsoleRole, 'agents:admin')) {
    sendError(res, 403, 'FORBIDDEN', 'Administrator access is required.');
    return true;
  }
  const appId = session.appId as AppId;
  if (!match) {
    sendJson(res, 200, { items: await listAttention(appId) });
    return true;
  }
  const dismissed = await new OwnerAttentionService(
    () => getRuntimeStorage().repositories,
  ).dismiss({ appId, id: decodeURIComponent(match[1]) });
  if (!dismissed) {
    sendError(
      res,
      404,
      'NOT_FOUND',
      'This item is no longer open. Reload the list to see what is left.',
    );
    return true;
  }
  sendJson(res, 200, { dismissed: true });
  return true;
}

function response(description: string, schema: JsonSchema) {
  return { description, content: { 'application/json': { schema } } };
}

const browserSession = [{ browserSession: [] }, { hostedBrowserSession: [] }];

const attentionItemSchema: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'kind',
    'summary',
    'nextStep',
    'command',
    'employee',
    'count',
    'firstSeenAt',
    'lastSeenAt',
    'fix',
  ],
  properties: {
    id: { type: 'string' },
    kind: {
      enum: [
        'access_refused',
        'approval_not_delivered',
        'credential_missing',
        'internal_error',
      ],
    },
    summary: { type: 'string' },
    nextStep: { type: ['string', 'null'] },
    command: { type: ['string', 'null'] },
    employee: {
      oneOf: [
        {
          type: 'object',
          required: ['id', 'name'],
          properties: { id: { type: 'string' }, name: { type: 'string' } },
        },
        { type: 'null' },
      ],
    },
    count: { type: 'integer', minimum: 1 },
    firstSeenAt: { type: 'string', format: 'date-time' },
    lastSeenAt: { type: 'string', format: 'date-time' },
    fix: {
      oneOf: [
        {
          type: 'object',
          required: ['label', 'to'],
          properties: {
            label: { type: 'string' },
            to: { type: 'string' },
            search: {
              type: 'object',
              additionalProperties: { type: 'string' },
            },
          },
        },
        { type: 'null' },
      ],
    },
  },
};

export const attentionOpenApiPaths = {
  [attentionPath]: {
    get: {
      operationId: 'listBrowserAttention',
      summary: 'List what AI employees are stuck on, newest first.',
      description:
        'Requires an administrator browser session. Each open item has a plain summary, the next step and, when the Console can fix it, a link built from the item kind and stored ids.',
      security: browserSession,
      'x-gantry-required-scopes': ['agents:admin'],
      responses: {
        '200': response('Open items, newest last seen first.', {
          type: 'object',
          required: ['items'],
          properties: { items: { type: 'array', items: attentionItemSchema } },
        }),
        '401': response('Sign in is required.', { type: 'object' }),
        '403': response('Administrator access is required.', {
          type: 'object',
        }),
      },
    },
  },
  '/ui/api/attention/{itemId}/dismiss': {
    post: {
      operationId: 'dismissBrowserAttention',
      summary: 'Dismiss one open item.',
      description:
        'Requires an administrator session, the canonical Origin and a valid CSRF token. Items from another app are not found.',
      security: browserSession,
      'x-gantry-required-scopes': ['agents:admin'],
      parameters: [
        {
          name: 'itemId',
          in: 'path',
          required: true,
          schema: { type: 'string' },
        },
        {
          name: 'x-csrf-token',
          in: 'header',
          required: true,
          schema: { type: 'string' },
        },
      ],
      responses: {
        '200': response('Item dismissed.', {
          type: 'object',
          required: ['dismissed'],
          properties: { dismissed: { const: true } },
        }),
        '403': response(
          'Administrator access, the canonical Origin and a valid CSRF token are required.',
          { type: 'object' },
        ),
        '404': errors['404'],
      },
    },
  },
};
