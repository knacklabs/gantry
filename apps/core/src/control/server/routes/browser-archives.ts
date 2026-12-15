import type { IncomingMessage, ServerResponse } from 'node:http';

import { PostgresEmployeeArchiveRepository } from '../../../adapters/storage/postgres/repositories/employee-archive-repository.postgres.js';
import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import {
  isRecentlyReauthenticated,
  type ConsoleRole,
} from '../../../application/auth/auth-foundations.js';
import { isCanonicalBrowserOrigin } from '../browser-auth-boundary.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import type { ControlRouteContext } from '../handler-context.js';
import { sendError, sendJson } from '../http.js';
import {
  activeSession,
  requireBrowserMutationSession,
} from './browser-auth.js';

const ROOT = '/ui/api/archives';
const ARCHIVE_PATH =
  /^\/ui\/api\/archives\/([^/]+)(?:\/(conversations|kinds)\/([^/]+))?$/;

function memoryPreview(stored: unknown): string {
  const value =
    stored && typeof stored === 'object' && 'value' in stored
      ? stored.value
      : stored;
  return (typeof value === 'string' ? value : JSON.stringify(value)).slice(
    0,
    200,
  );
}

export function isBrowserArchivesPath(pathname: string): boolean {
  return pathname === ROOT || pathname.startsWith(`${ROOT}/`);
}

export async function handleBrowserArchiveRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlRouteContext,
  pathname: string,
  settings: {
    authentication: { mode: 'local' | 'hosted'; canonicalOrigin: string };
  },
): Promise<boolean> {
  if (!isBrowserArchivesPath(pathname)) return false;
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
    req.method === 'GET' &&
    (req.headers['sec-fetch-site'] === 'cross-site' ||
      (req.headers.origin !== undefined &&
        !isCanonicalBrowserOrigin(req, canonicalOrigin)))
  ) {
    sendError(res, 403, 'FORBIDDEN', 'Same-origin access is required.');
    return true;
  }
  if (
    req.method !== 'GET' &&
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
  const match = pathname.match(ARCHIVE_PATH);
  if (pathname !== ROOT && !match) {
    sendError(res, 404, 'NOT_FOUND', 'Archive route not found.');
    return true;
  }
  let archiveId: string | undefined;
  let childId: string | undefined;
  try {
    archiveId = match ? decodeURIComponent(match[1]!) : undefined;
    childId =
      match?.[3] !== undefined ? decodeURIComponent(match[3]) : undefined;
  } catch {
    sendError(
      res,
      400,
      'INVALID_REQUEST',
      'Use a valid archive or conversation id.',
    );
    return true;
  }
  const section = match?.[2];
  if (
    section === 'kinds' &&
    childId !== 'conversations' &&
    childId !== 'memory'
  ) {
    sendError(res, 400, 'INVALID_REQUEST', 'Choose conversations or memory.');
    return true;
  }
  if (
    (req.method !== 'GET' && req.method !== 'DELETE') ||
    (req.method === 'DELETE' && (!archiveId || section === 'conversations')) ||
    (req.method === 'GET' && section === 'kinds')
  ) {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    return true;
  }
  const repository = new PostgresEmployeeArchiveRepository(
    getRuntimeStorage().service.db,
  );
  const appId = session.appId;
  if (!archiveId) {
    sendJson(res, 200, { archives: await repository.list(appId) });
    return true;
  }
  if (req.method === 'DELETE') {
    const deleted = await repository.delete(
      appId,
      archiveId,
      section === 'kinds' ? (childId as 'conversations' | 'memory') : undefined,
    );
    if (!deleted) {
      sendError(res, 404, 'NOT_FOUND', 'Archive not found.');
      return true;
    }
    // The repository transaction has committed before stored bytes are removed.
    const cleanupFailed = await ctx.agentSettings.removeStoredData({
      appId,
      attachmentRefs: deleted.attachmentRefs,
    });
    sendJson(res, 200, { deleted: true, cleanupFailed });
    return true;
  }
  const archive = await repository.get(appId, archiveId);
  if (!archive) {
    sendError(res, 404, 'NOT_FOUND', 'Archive not found.');
    return true;
  }
  if (section === 'conversations') {
    const messages = await repository.getConversation(
      appId,
      archiveId,
      childId!,
    );
    if (!messages.length) {
      sendError(res, 404, 'NOT_FOUND', 'Kept conversation not found.');
      return true;
    }
    sendJson(res, 200, {
      messages: messages.map((message) => ({
        id: message.id,
        senderDisplayName: message.senderDisplayName,
        direction: message.direction,
        sentAt: message.sentAt,
        text: message.text,
        attachments: message.attachments.map(({ name, type }) => ({
          name,
          type,
        })),
      })),
    });
    return true;
  }
  sendJson(res, 200, {
    archive: {
      ...archive,
      memory: archive.memory.map((item) => ({
        ...item,
        value: memoryPreview(item.value),
      })),
    },
  });
  return true;
}
