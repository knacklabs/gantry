import {
  createRoute,
  lazyRouteComponent,
  stripSearchParams,
} from '@tanstack/react-router';

import {
  agentDetailSearchSchema,
  agentListSearchSchema,
} from '../../features/agents/agents-search';
import {
  defaultPeopleSearch,
  peopleSearchSchema,
} from '../../features/people/people-search';
import { rootRoute } from '../root-route';

const agentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'agents',
  validateSearch: agentListSearchSchema,
  component: lazyRouteComponent(
    () => import('../../features/agents/routes/agents-route'),
    'AgentsRoute',
  ),
});

const roleLibraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'roles',
  validateSearch: agentListSearchSchema,
  component: lazyRouteComponent(
    () => import('../../features/agents/routes/role-library-route'),
    'RoleLibraryRoute',
  ),
});

const agentDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'agents/$agentId',
  validateSearch: agentDetailSearchSchema,
  component: lazyRouteComponent(
    () => import('../../features/agents/routes/agent-detail-route'),
    'AgentDetailRoute',
  ),
});

const agentCreateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'agents/new',
  component: lazyRouteComponent(
    () => import('../../features/agents/routes/agent-create-route'),
    'AgentCreateRoute',
  ),
});

const peopleRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'people',
  validateSearch: peopleSearchSchema,
  search: { middlewares: [stripSearchParams(defaultPeopleSearch)] },
  component: lazyRouteComponent(
    () => import('../../features/people/routes/people-route'),
    'PeopleRoute',
  ),
});

const personDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'people/$personId',
  component: lazyRouteComponent(
    () => import('../../features/people/routes/person-detail-route'),
    'PersonDetailRoute',
  ),
});

export const administrationRoutes = [
  agentsRoute,
  roleLibraryRoute,
  agentCreateRoute,
  agentDetailRoute,
  peopleRoute,
  personDetailRoute,
];
