import {
  Navigate,
  createRoute,
  lazyRouteComponent,
  redirect,
} from '@tanstack/react-router';

import { PreferencesRoute } from '../../features/preferences/preferences-route';
import { onboardingApi } from '../../features/onboarding/api';
import { canOpenConsole } from '../../features/onboarding/steps/verification/verification-state';
import { rootRoute } from '../root-route';

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: async ({ context }) => {
    if (
      context.session?.principal.role === 'administrator' &&
      !canOpenConsole(await onboardingApi.status())
    )
      throw redirect({ to: '/onboarding', replace: true });
  },
  component: () => <Navigate replace to="/overview" />,
});

const profileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'profile',
  component: PreferencesRoute,
});

const componentLabRoute = import.meta.env.DEV
  ? createRoute({
      getParentRoute: () => rootRoute,
      path: '__components',
      component: lazyRouteComponent(
        () => import('../../ui/lab/foundation-lab'),
        'FoundationLab',
      ),
    })
  : undefined;

const interactionLabRoute = import.meta.env.DEV
  ? createRoute({
      getParentRoute: () => rootRoute,
      path: '__components/interactions',
      component: lazyRouteComponent(
        () => import('../../ui/lab/interaction-lab'),
        'InteractionLab',
      ),
    })
  : undefined;

export const foundationRoutes = [homeRoute, profileRoute];
export const developmentRoutes = [
  componentLabRoute,
  interactionLabRoute,
].filter((route) => route !== undefined);
