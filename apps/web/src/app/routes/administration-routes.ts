import {
  createRoute,
  lazyRouteComponent,
  stripSearchParams,
} from '@tanstack/react-router';
import { z } from 'zod';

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

const archivesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'settings/archives',
  validateSearch: z.object({
    archive: z.string().optional(),
    page: z.number().int().positive().optional(),
    sort: z.enum(['name', 'deletedAt']).optional(),
    desc: z.boolean().optional(),
  }),
  component: lazyRouteComponent(
    () => import('../../features/archives/archives-route'),
    'ArchivesRoute',
  ),
});

export const administrationRoutes = [
  archivesRoute,
  agentsRoute,
  roleLibraryRoute,
  agentCreateRoute,
  agentDetailRoute,
  peopleRoute,
  personDetailRoute,
];
