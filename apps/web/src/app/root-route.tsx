import { useEffect } from 'react';
import {
  createRootRoute,
  Outlet,
  redirect,
  useRouterState,
} from '@tanstack/react-router';

import { NotFoundRoute } from '../routes/not-found-route';
import { AuthLoadingPage } from '../features/auth/auth-pages';
import { isBrowserAuthenticationMode } from '../lib/auth/browser-auth';
import { expiredSessionPath, rememberSession } from '../lib/auth/session-store';
import { useLocalSessionRenewal } from '../lib/auth/local-session-renewal';
import { AppShell } from './app-shell';
import { RouteErrorRecovery } from './error-recovery';
import { OnboardingLayout } from '../features/onboarding/shell/onboarding-layout';
import { usePreferences } from '../features/preferences/preferences-provider';
import { NotificationHost } from '../ui/compositions/notification-host';
import { notify } from '../ui/compositions/notify';

function isBrowserRole(value: unknown): value is 'administrator' | 'viewer' {
  return value === 'administrator' || value === 'viewer';
}

function isPublicAuthPath(pathname: string) {
  return (
    pathname === '/auth' ||
    pathname.startsWith('/auth/') ||
    pathname === '/ui/auth' ||
    pathname.startsWith('/ui/auth/')
  );
}

function ProtectedAppShell() {
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('reauthenticated')) {
      notify.success('Signed in again', { id: 'signed-in' });
    }
  }, []);
  return <AppShell />;
}

function RootLayout() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const { session } = rootRoute.useRouteContext();
  const { effectiveTheme } = usePreferences();
  useLocalSessionRenewal(session?.mode);
  const onboarding = /^\/(?:ui\/)?onboarding(?:\/|$)/.test(pathname);
  const content =
    isPublicAuthPath(pathname) || !session ? (
      <Outlet />
    ) : onboarding ? (
      <OnboardingLayout>
        <Outlet />
      </OnboardingLayout>
    ) : (
      <ProtectedAppShell />
    );
  return (
    <>
      {content}
      <NotificationHost onboarding={onboarding} theme={effectiveTheme} />
    </>
  );
}

export const rootRoute = createRootRoute({
  beforeLoad: async ({ location }) => {
    if (isPublicAuthPath(location.pathname)) return { session: null };
    const bootstrap = await fetch('/ui/api/auth/session', {
      credentials: 'same-origin',
    })
      .then(async (response) => {
        const body: unknown = await response.json();
        const mode =
          typeof body === 'object' &&
          body !== null &&
          'mode' in body &&
          isBrowserAuthenticationMode(body.mode)
            ? body.mode
            : undefined;
        const role =
          typeof body === 'object' &&
          body !== null &&
          'principal' in body &&
          typeof body.principal === 'object' &&
          body.principal !== null &&
          'role' in body.principal &&
          isBrowserRole(body.principal.role)
            ? body.principal.role
            : undefined;
        const absoluteExpiresAt =
          typeof body === 'object' &&
          body !== null &&
          'absoluteExpiresAt' in body &&
          typeof body.absoluteExpiresAt === 'string'
            ? body.absoluteExpiresAt
            : undefined;
        if (!response.ok) return { mode, session: null };
        return mode && role && absoluteExpiresAt
          ? {
              mode,
              session: {
                absoluteExpiresAt,
                mode,
                principal: { role },
              },
            }
          : { mode, session: null };
      })
      .catch(() => ({ mode: undefined, session: null }));
    if (!bootstrap.session) {
      throw redirect({
        href: new URL(
          expiredSessionPath(bootstrap.mode),
          window.location.origin,
        ).href,
      });
    }
    // Once verified, keep the current matches mounted until beforeLoad finishes.
    rootRoute.update({ pendingMs: Infinity });
    rememberSession(bootstrap.session);
    return { session: bootstrap.session };
  },
  component: RootLayout,
  errorComponent: RouteErrorRecovery,
  notFoundComponent: NotFoundRoute,
  pendingComponent: AuthLoadingPage,
  pendingMs: 0,
});
