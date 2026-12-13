import { createRouter } from '@tanstack/react-router';

import { rootRoute } from './root-route';
import { RouteErrorRecovery } from './error-recovery';
import { administrationRoutes } from './routes/administration-routes';
import { conversationRoutes } from './routes/conversation-routes';
import {
  developmentRoutes,
  foundationRoutes,
} from './routes/foundation-routes';
import { operationsRoutes } from './routes/operations-routes';
import { runtimeRoutes } from './routes/runtime-routes';
import { workflowRoutes } from './routes/workflow-routes';
import { authRoutes } from './routes/auth-routes';
import { onboardingRoute } from '../features/onboarding/route';

const productRoutes = [
  onboardingRoute,
  ...foundationRoutes,
  ...operationsRoutes,
  ...administrationRoutes,
  ...conversationRoutes,
  ...runtimeRoutes,
  ...workflowRoutes,
];

const routeTree = developmentRoutes.length
  ? rootRoute.addChildren([
      ...productRoutes,
      ...authRoutes,
      ...developmentRoutes,
    ])
  : rootRoute.addChildren([...productRoutes, ...authRoutes]);

export const router = createRouter({
  basepath: '/ui',
  defaultPreload: 'intent',
  defaultErrorComponent: RouteErrorRecovery,
  routeTree,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
