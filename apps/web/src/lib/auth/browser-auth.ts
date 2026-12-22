import {
  notifyConnection,
  notifySignedOut,
} from '../../ui/compositions/notify';
import {
  OfflineError,
  SignedOutError,
  isReportedRequestError,
} from './request-errors';
import {
  expiredSessionPath,
  getSessionState,
  isHandlingSession,
  markSignedOut,
} from './session-store';

export { OfflineError, SignedOutError, isReportedRequestError };

export type BrowserAuthenticationMode = 'local' | 'hosted';

export function isBrowserAuthenticationMode(
  value: unknown,
): value is BrowserAuthenticationMode {
  return value === 'local' || value === 'hosted';
}

export function browserCsrfHeader(): Record<string, string> {
  const token = document.cookie
    .split('; ')
    .find(
      (entry) =>
        entry.startsWith('gantry_csrf=') ||
        entry.startsWith('__Host-gantry-csrf='),
    )
    ?.split('=')
    .slice(1)
    .join('=');
  return token ? { 'x-csrf-token': decodeURIComponent(token) } : {};
}

function isChange(input: RequestInfo | URL, init?: RequestInit) {
  const method = (
    init?.method ?? (input instanceof Request ? input.method : 'GET')
  ).toUpperCase();
  return method !== 'GET' && method !== 'HEAD';
}

async function hasUnauthorizedCode(response: Response) {
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  return body?.error?.code === 'UNAUTHORIZED';
}

/** A change with no session answers 403, the same as a bad CSRF token, so ask the session. */
async function sessionHasEnded() {
  try {
    const check = await fetch('/ui/api/auth/session', {
      credentials: 'same-origin',
    });
    return check.status === 401;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return false;
  }
}

/**
 * While the Console shell is mounted, a lost connection or session shows a
 * toast or the sidebar note and the page stays open. Elsewhere (onboarding,
 * public pages) a lost session still redirects to sign-in.
 */
export async function browserFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  options?: { reportNetworkFailure?: boolean },
): Promise<Response> {
  const handling = isHandlingSession();
  const change = isChange(input, init);
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (error) {
    if (!handling || !(error instanceof TypeError) || !change) throw error;
    const report = options?.reportNetworkFailure !== false;
    if (report) {
      notifyConnection(navigator.onLine ? 'unreachable' : 'action-offline');
    }
    throw new OfflineError(report);
  }
  const unauthorized =
    response.status === 401 && (await hasUnauthorizedCode(response));
  if (!handling) {
    const mode = getSessionState().mode;
    // A sensitive action can require fresh authorization on a valid session.
    if (unauthorized && mode) window.location.assign(expiredSessionPath(mode));
    return response;
  }
  if (!change) {
    if (!unauthorized) return response;
    markSignedOut();
    throw new SignedOutError();
  }
  if (!(unauthorized || response.status === 403)) return response;
  if (!(await sessionHasEnded())) return response;
  markSignedOut();
  notifySignedOut();
  throw new SignedOutError();
}

export async function requestLocalAuthorizationUrl(): Promise<string> {
  const response = await browserFetch('/ui/api/auth/local/authorize', {
    method: 'POST',
    credentials: 'same-origin',
    headers: browserCsrfHeader(),
  });
  const body = (await response.json().catch(() => null)) as {
    authorizationUrl?: string;
  } | null;
  if (!response.ok || !body?.authorizationUrl) {
    throw new Error('Unable to create an authorization link.');
  }
  return body.authorizationUrl;
}
