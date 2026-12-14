import type { IncomingMessage, ServerResponse } from 'node:http';

import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import type { AppId } from '../../../domain/app/app.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import { sendError, sendJson } from '../http.js';
import { activeSession } from './browser-auth.js';
import { getMemoryService } from './memory.js';

export const memoryEnginePath = '/ui/api/memory-engine';
export const memoriesPath = '/ui/api/memories';

export function isBrowserMemoryPath(pathname: string) {
  return pathname === memoryEnginePath || pathname === memoriesPath;
}

export const memoryEngineOperation = {
  operationId: 'getBrowserMemoryEngine',
  summary:
    'Show whether memory is on and recent maintenance times and statuses for employees in the signed-in workspace.',
  security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
  'x-gantry-required-scopes': ['memory:read'],
  responses: {
    '200': {
      description:
        'Recent runs per employee, newest first, without subjects or run content.',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['enabled', 'runs'],
            properties: {
              enabled: { type: 'boolean' },
              runs: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['agentName', 'startedAt', 'completedAt', 'status'],
                  properties: {
                    agentName: { type: 'string' },
                    startedAt: { type: 'string', format: 'date-time' },
                    completedAt: {
                      type: ['string', 'null'],
                      format: 'date-time',
                    },
                    status: { enum: ['running', 'completed', 'failed'] },
                  },
                },
              },
            },
          },
        },
      },
    },
    '401': { description: 'Sign in is required.' },
    '403': { description: 'Access denied.' },
  },
};

export const memoriesOperation = {
  operationId: 'getBrowserMemories',
  summary:
    'List recent memories shared across the signed-in workspace for each employee.',
  security: [{ browserSession: [] }, { hostedBrowserSession: [] }],
  'x-gantry-required-scopes': ['memory:read'],
  responses: {
    '200': {
      description: 'Memory availability and shared statements only.',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['enabled', 'memories'],
            properties: {
              enabled: { type: 'boolean' },
              memories: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['agentName', 'value', 'kind', 'confidence'],
                  properties: {
                    agentName: { type: 'string' },
                    value: { type: 'string' },
                    kind: { type: 'string' },
                    confidence: { type: 'number' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '401': { description: 'Sign in is required.' },
    '403': { description: 'Access denied.' },
  },
};

export async function handleBrowserMemory(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  settings: { authentication: { mode: 'local' | 'hosted' } },
): Promise<boolean> {
  if (!isBrowserMemoryPath(pathname)) return false;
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
  if (!browserRoleAllowsScope(session.role as ConsoleRole, 'memory:read')) {
    sendError(res, 403, 'FORBIDDEN', 'You do not have access to memory.');
    return true;
  }

  const memory = getMemoryService();
  if (!memory.isEnabled()) {
    sendJson(
      res,
      200,
      pathname === memoriesPath
        ? { enabled: false, memories: [] }
        : { enabled: false, runs: [] },
    );
    return true;
  }

  const appId = session.appId as AppId;
  const agents =
    await getRuntimeStorage().repositories.agents.listAgents(appId);
  if (pathname === memoriesPath) {
    const statements = await Promise.all(
      agents.map(async ({ id, name }) => {
        const items = await memory.list({
          appId,
          agentId: id,
          subjectTypes: ['common'],
        });
        return items.map(({ value, kind, confidence }) => ({
          agentName: name,
          value,
          kind,
          confidence,
        }));
      }),
    );
    sendJson(res, 200, { enabled: true, memories: statements.flat() });
    return true;
  }

  const recent = await Promise.all(
    agents.map(async ({ id, name }) => {
      const runs = await memory.dreamingStatus({ appId, agentId: id });
      return runs.map(({ startedAt, completedAt, status }) => ({
        agentName: name,
        startedAt: new Date(startedAt).toISOString(),
        completedAt: completedAt ? new Date(completedAt).toISOString() : null,
        status,
      }));
    }),
  );
  const runs = recent
    .flat()
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  sendJson(res, 200, { enabled: true, runs });
  return true;
}
