import type { IncomingMessage, ServerResponse } from 'node:http';

import { PutAgentProfileFileRequestSchema } from '@gantry/contracts';

import {
  FileArtifactNotFoundError,
  MAX_PROFILE_CONTENT_BYTES,
  ProfileContentTooLargeError,
  ProfileVersionConflictError,
  isProfileFileKind,
} from '../../../application/agents/agent-profile-service.js';
import { PROFILE_FILE_NAMES } from '../../../application/agents/prompt-profile-service.js';
import {
  isRecentlyReauthenticated,
  type ConsoleRole,
} from '../../../application/auth/auth-foundations.js';
import type { AgentId } from '../../../domain/agent/agent.js';
import type { AppId } from '../../../domain/app/app.js';
import { isCanonicalBrowserOrigin } from '../browser-auth-boundary.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import type { ControlRouteContext } from '../handler-context.js';
import { readJson, sendError, sendJson } from '../http.js';
import {
  buildAgentProfileService,
  resolveProfileAgentFolder,
} from './agents.js';
import {
  activeSession,
  requireBrowserMutationSession,
} from './browser-auth.js';

const PROFILE_PATH =
  /^\/ui\/api\/agents\/([^/]+)\/profile-files(?:\/([^/]+))?$/;
// The bearer API permits unchecked writes; browser editors must always pin a version.
const BrowserProfileWriteSchema = PutAgentProfileFileRequestSchema.required({
  expectedVersion: true,
});
const PROFILE_JSON_BODY_MAX_BYTES = MAX_PROFILE_CONTENT_BYTES * 6 + 64 * 1024;

type BrowserProfileSettings = {
  authentication: { mode: 'local' | 'hosted'; canonicalOrigin: string };
};

export function isBrowserAgentProfilesPath(pathname: string): boolean {
  return PROFILE_PATH.test(pathname);
}

export async function handleBrowserAgentProfileRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlRouteContext,
  pathname: string,
  settings: BrowserProfileSettings,
): Promise<boolean> {
  const match = pathname.match(PROFILE_PATH);
  if (!match) return false;
  if (req.method !== 'GET' && !(req.method === 'PUT' && match[2])) {
    res.setHeader('Allow', match[2] ? 'GET, PUT' : 'GET');
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    return true;
  }
  const { mode, canonicalOrigin } = settings.authentication;
  const session =
    req.method === 'GET'
      ? await activeSession(req, mode)
      : await requireBrowserMutationSession({
          req,
          res,
          mode,
          originIsValid: isCanonicalBrowserOrigin(req, canonicalOrigin),
        });
  if (!session) {
    if (req.method === 'GET')
      sendError(res, 401, 'UNAUTHORIZED', 'Sign in is required.');
    return true;
  }
  if (!browserRoleAllowsScope(session.role as ConsoleRole, 'agents:admin')) {
    sendError(res, 403, 'FORBIDDEN', 'Administrator access is required.');
    return true;
  }
  if (
    req.method === 'PUT' &&
    mode === 'hosted' &&
    !isRecentlyReauthenticated(session.reauthenticatedAt)
  ) {
    sendError(
      res,
      401,
      'REAUTHENTICATION_REQUIRED',
      'Sign in again to continue.',
    );
    return true;
  }
  let agentId: AgentId;
  let kind: string | undefined;
  try {
    agentId = decodeURIComponent(match[1]) as AgentId;
    kind = match[2] === undefined ? undefined : decodeURIComponent(match[2]);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    sendError(res, 400, 'INVALID_REQUEST', 'Invalid profile path.');
    return true;
  }
  if (kind !== undefined && !isProfileFileKind(kind)) {
    sendError(res, 400, 'INVALID_REQUEST', 'Unknown profile file kind.');
    return true;
  }
  const appId = session.appId as AppId;
  const folder = await resolveProfileAgentFolder(res, appId, agentId);
  if (!folder) return true;
  const service = buildAgentProfileService(agentId, appId, ctx.runtimeHome);
  const actor = `browser:${session.userId}`;
  try {
    if (kind === undefined) {
      sendJson(res, 200, {
        agentId,
        files: await service.listProfileFiles(folder),
      });
    } else if (req.method === 'GET') {
      sendJson(res, 200, {
        agentId,
        ...(await service.readProfileFile(folder, kind, { actor })),
      });
    } else {
      const parsed = BrowserProfileWriteSchema.safeParse(
        await readJson(req, PROFILE_JSON_BODY_MAX_BYTES),
      );
      if (!parsed.success) {
        sendError(
          res,
          400,
          'INVALID_REQUEST',
          'Content and a nonnegative integer expectedVersion are required.',
        );
        return true;
      }
      const result = await service.writeProfileFile({
        agentFolder: folder,
        kind,
        ...parsed.data,
        actor,
        approvalSource: 'browser',
      });
      sendJson(res, 200, {
        agentId,
        kind,
        path: PROFILE_FILE_NAMES[kind],
        ...result,
        content: parsed.data.content,
      });
    }
  } catch (error) {
    if (error instanceof ProfileVersionConflictError) {
      sendError(res, 409, 'CONFLICT', 'This profile changed elsewhere', {
        latestVersion: error.latestVersion,
      });
    } else if (error instanceof FileArtifactNotFoundError) {
      sendError(res, 404, 'NOT_FOUND', 'Profile file not found.');
    } else if (error instanceof ProfileContentTooLargeError) {
      sendError(res, 413, 'PAYLOAD_TOO_LARGE', error.message);
    } else if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'INVALID_JSON'
    ) {
      sendError(res, 400, 'INVALID_REQUEST', 'Invalid JSON body.');
    } else {
      throw error;
    }
  }
  return true;
}
