import { setupDiscoveryErrorGuidance } from '../../../channels/control-provider-catalog.js';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { isRecentlyReauthenticated } from '../../../application/auth/auth-foundations.js';
import { ApplicationError } from '../../../application/common/application-error.js';
import {
  browserRequestHasBearer,
  isCanonicalBrowserOrigin,
  setNoStore,
} from '../browser-auth-boundary.js';
import type { ControlRouteContext } from '../handler-context.js';
import { OnboardingMembershipError } from '../../../application/onboarding/workspace-service.js';
import { OnboardingAssignmentChannelError } from '../../../application/onboarding/assignment-service.js';
import { sendApplicationError, sendError } from '../http.js';
import { logger } from '../../../infrastructure/logging/logger.js';
import {
  activeSession,
  requireBrowserMutationSession,
} from './browser-auth.js';
import { ONBOARDING_ROUTES } from './browser-onboarding-contract.js';
import { handleOnboardingModelRoute } from './browser-onboarding-model.js';
import { handleOnboardingSetupRoute } from './browser-onboarding-setup.js';
import { handleOnboardingStatusRoute } from './browser-onboarding-status.js';
import { handleOnboardingWorkspaceRoute } from './browser-onboarding-workspace.js';
import {
  handleOnboardingMembersRoute,
  handleOnboardingPeopleRoute,
} from './browser-onboarding-members.js';
import { handleOnboardingAssignmentRoute } from './browser-onboarding-assignment.js';
import { handleOnboardingVerificationRoute } from './browser-onboarding-verification.js';

export interface BrowserOnboardingSettings {
  authentication: { mode: 'local' | 'hosted'; canonicalOrigin: string };
}
export type OnboardingBrowserSession = NonNullable<
  Awaited<ReturnType<typeof activeSession>>
>;
export interface OnboardingRouteInput {
  req: IncomingMessage;
  res: ServerResponse;
  ctx: ControlRouteContext;
  pathname: string;
  session: OnboardingBrowserSession;
}
export function isBrowserOnboardingPath(pathname: string): boolean {
  return (
    pathname === '/ui/api/onboarding' ||
    pathname.startsWith('/ui/api/onboarding/')
  );
}
export async function handleBrowserOnboardingRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlRouteContext,
  pathname: string,
  settings: BrowserOnboardingSettings,
): Promise<boolean> {
  if (!isBrowserOnboardingPath(pathname)) return false;
  setNoStore(res);
  if (browserRequestHasBearer(req)) {
    sendError(
      res,
      403,
      'FORBIDDEN',
      'Bearer credentials are not accepted for onboarding.',
    );
    return true;
  }
  try {
    const mutation =
      req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
    const session = mutation
      ? await requireBrowserMutationSession({
          req,
          res,
          mode: settings.authentication.mode,
          originIsValid: isCanonicalBrowserOrigin(
            req,
            settings.authentication.canonicalOrigin,
          ),
        })
      : await activeSession(req, settings.authentication.mode);
    if (!session) {
      if (!mutation)
        sendError(res, 401, 'UNAUTHORIZED', 'Sign in is required.');
      return true;
    }
    if (session.role !== 'administrator') {
      sendError(res, 403, 'FORBIDDEN', 'Administrator access is required.');
      return true;
    }
    if (mutation && !isRecentlyReauthenticated(session.reauthenticatedAt)) {
      sendError(
        res,
        403,
        'REAUTHENTICATION_REQUIRED',
        'Sign in again, then explicitly retry this request.',
      );
      return true;
    }
    const route = Object.values(ONBOARDING_ROUTES).find(
      (entry) => entry.path === pathname,
    );
    if (!route) {
      sendError(res, 404, 'NOT_FOUND', 'Onboarding route not found.');
      return true;
    }
    if (req.method !== route.method) {
      res.setHeader('Allow', route.method);
      sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
      return true;
    }
    const input = { req, res, ctx, pathname, session };
    if (pathname === ONBOARDING_ROUTES.status.path)
      await handleOnboardingStatusRoute(input);
    else if (pathname === ONBOARDING_ROUTES.setup.path)
      await handleOnboardingSetupRoute(input);
    else if (
      pathname === ONBOARDING_ROUTES.models.path ||
      pathname === ONBOARDING_ROUTES.modelCheck.path
    )
      await handleOnboardingModelRoute(input);
    else if (
      [
        ONBOARDING_ROUTES.workspaceConnect.path,
        ONBOARDING_ROUTES.workspaceDiscover.path,
        ONBOARDING_ROUTES.workspaceJoin.path,
      ].some((path) => path === pathname)
    )
      await handleOnboardingWorkspaceRoute(input);
    else if (pathname === ONBOARDING_ROUTES.assignment.path)
      await handleOnboardingAssignmentRoute(input);
    else if (pathname === ONBOARDING_ROUTES.members.path)
      await handleOnboardingMembersRoute(input);
    else if (pathname === ONBOARDING_ROUTES.people.path)
      await handleOnboardingPeopleRoute(input);
    else await handleOnboardingVerificationRoute(input);
  } catch (error) {
    if (!(error instanceof ApplicationError))
      logger.error(
        { code: 'ONBOARDING_REQUEST_FAILED' },
        'Onboarding request failed',
      );
    // Only the channel-specific correction and fixed provider guidance are safe to show.
    if (error instanceof OnboardingMembershipError) {
      sendError(res, 500, error.code, error.message, { isMember: false });
      return true;
    }
    if (error instanceof OnboardingAssignmentChannelError) {
      sendError(res, 400, error.code, error.message, {
        externalConversationId: error.externalConversationId,
      });
      return true;
    }
    if (error instanceof ApplicationError && error.code === 'RATE_LIMITED') {
      return sendApplicationError(
        res,
        new ApplicationError(
          'RATE_LIMITED',
          setupDiscoveryErrorGuidance.RATE_LIMITED,
          { retryAfterSeconds: error.retryAfterSeconds },
        ),
      );
    }
    const code =
      error instanceof ApplicationError ? error.code : 'INTERNAL_ERROR';
    if (setupDiscoveryErrorGuidance[code]) {
      sendError(res, 400, code, setupDiscoveryErrorGuidance[code]);
      return true;
    }
    const status = ['INVALID_REQUEST', 'INVALID_CONTROL_ALLOWLIST'].includes(
      code,
    )
      ? 400
      : code === 'NOT_IMPLEMENTED'
        ? 501
        : code === 'NOT_FOUND'
          ? 404
          : [
                'CONFLICT',
                'IDEMPOTENCY_CONFLICT',
                'ONBOARDING_SETUP_EXISTS',
                'CHALLENGE_EXPIRED',
                'CHALLENGE_MISMATCH',
                'OUTBOUND_BEFORE_INBOUND',
              ].includes(code)
            ? 409
            : 500;
    sendError(
      res,
      status,
      code,
      status === 400
        ? pathname === ONBOARDING_ROUTES.workspaceJoin.path
          ? 'Check the workspace fields and retry. Private channels need an invite; invite the bot before retrying.'
          : pathname === ONBOARDING_ROUTES.workspaceConnect.path
            ? 'Check the workspace fields, token values or named env:/aws-sm: secret references and access, then retry.'
            : 'Check the onboarding fields and try again.'
        : status === 409
          ? 'Setup changed or this request key was already used. Reload and retry.'
          : 'Onboarding could not load or save this request. Please retry.',
    );
  }
  return true;
}
