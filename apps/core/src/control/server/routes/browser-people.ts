import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

import { PostgresPersonIdentityRepository } from '../../../adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import { PersonIdentityService } from '../../../application/identity/person-identity-service.js';
import {
  getProvider,
  normalizeProviderId,
} from '../../../channels/provider-registry.js';
import type { AppId } from '../../../domain/app/app.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import { sendApplicationError, sendError, sendJson } from '../http.js';
import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { activeSession } from './browser-auth.js';

const PEOPLE_PATH = '/ui/api/people';
const PeopleQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(200),
    cursor: z.string().min(1).optional(),
  })
  .strict();

/** Hosted Console sign-in aliases; not a chat app. */
const CONSOLE_SIGN_IN_PROVIDER = 'oidc';

function providerLabel(provider: string): string {
  if (provider === CONSOLE_SIGN_IN_PROVIDER) return 'Console sign-in';
  return getProvider(provider)?.label ?? provider;
}

type BrowserPeopleSettings = {
  authentication: { mode: 'local' | 'hosted' };
};

export function isBrowserPeoplePath(pathname: string): boolean {
  return pathname === PEOPLE_PATH;
}

export async function handleBrowserPeopleRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  settings: BrowserPeopleSettings,
  url: URL = new URL(req.url ?? pathname, 'http://localhost'),
): Promise<boolean> {
  if (!isBrowserPeoplePath(pathname)) return false;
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
  if (!browserRoleAllowsScope(session.role as ConsoleRole, 'people:read')) {
    sendError(res, 403, 'FORBIDDEN', 'Viewer access is required.');
    return true;
  }

  const parsed = PeopleQuerySchema.safeParse(
    Object.fromEntries(url.searchParams),
  );
  if (!parsed.success) {
    sendError(res, 400, 'INVALID_REQUEST', 'Invalid directory query.');
    return true;
  }
  const storage = getRuntimeStorage();
  try {
    const people = await new PersonIdentityService(
      new PostgresPersonIdentityRepository(storage.service.db),
      (provider) =>
        normalizeProviderId(provider) || provider.trim().toLowerCase(),
    ).listPeople(session.appId as AppId, {
      ...parsed.data,
      forPeoplePage: true,
    });
    sendJson(res, 200, {
      nextCursor: people.nextCursor,
      people: people.people.map((person) => ({
        id: person.personId,
        kind: person.kind,
        displayName: person.displayName ?? 'Unnamed person',
        status: person.status,
        role: person.work?.some((work) => work.role === 'approver')
          ? 'approver'
          : 'member',
        lastActiveAt: person.lastActiveAt ?? null,
        work: (person.work ?? []).map((work) => ({
          ...work,
          providerLabel: providerLabel(work.provider),
        })),
        aliases: (person.aliases ?? []).map((alias) => ({
          id: alias.id,
          provider: alias.provider,
          providerLabel: providerLabel(alias.provider),
          displayName: alias.displayName ?? null,
          verificationStatus: alias.verificationStatus,
        })),
        aliasCounts: person.aliasCounts ?? {},
        updatedAt: person.updatedAt,
      })),
    });
  } catch (error) {
    if (!sendApplicationError(res, error)) throw error;
  }
  return true;
}
