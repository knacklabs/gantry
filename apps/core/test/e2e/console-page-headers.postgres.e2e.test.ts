import { expect, it } from 'vitest';

import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  seedHistoryAccount,
  withSignedInConsole,
} from '../harness/signed-in-console.js';

// Each row is the page route, the sidebar group, the title and the one-line description.
const headers = [
  ['overview', 'Today', 'Overview', 'What needs your attention right now.'],
  [
    'interactions',
    'Today',
    'Waiting on you',
    'Questions your employees need you to answer.',
  ],
  [
    'conversations',
    'Today',
    'Conversations',
    'Channels and chats Gantry can see.',
  ],
  ['agents', 'Employees', 'Roster', 'Your AI employees and their status.'],
  ['skills', 'Employees', 'Skills', 'Skill packs your employees can use.'],
  [
    'roles',
    'Employees',
    'Role library',
    'Reusable instructions for new employees.',
  ],
  ['people', 'Workspace', 'People', 'People your employees talk to.'],
  [
    'providers',
    'Workspace',
    'Model providers',
    'Model keys and which ones are ready.',
  ],
  [
    'mcp-servers',
    'Workspace',
    'MCP servers',
    'Outside tools your employees can connect to.',
  ],
  [
    'channel-accounts',
    'Workspace',
    'Channel accounts',
    'Bot accounts that link employees to chat apps.',
  ],
  [
    'memory',
    'Workspace',
    'What I remember',
    'Memories shared across this workspace.',
  ],
  ['jobs', 'Runtime', 'Jobs', 'Scheduled work and its recent runs.'],
  [
    'diagnostics',
    'Runtime',
    'Diagnostics',
    'Checks that Gantry is ready to work.',
  ],
  ['runtime/models', 'Runtime', 'Models', 'Models your employees can use.'],
  [
    'runtime/guardrails',
    'Runtime',
    'Guardrails',
    'Permission and sandbox limits.',
  ],
  [
    'activity',
    'Runtime',
    'Activity',
    'Everything that happened, newest first.',
  ],
  [
    'runtime/capacity',
    'Runtime',
    'Capacity',
    'Running work and message wait times.',
  ],
  [
    'runtime/memory',
    'Runtime',
    'Memory engine',
    'When memory cleanup last ran.',
  ],
  ['chat', 'Conversations', 'Chat', 'Your recent chat sessions.'],
  [
    'settings/archives',
    'Settings',
    'Archives',
    'Data kept from deleted employees.',
  ],
] as const;

// reason: the signed-in console requires an isolated Postgres database.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Each console page header shows its sidebar group and a one-line description',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      await seedHistoryAccount(runtime, new Date().toISOString());
      for (const [route, eyebrow, title, description] of headers) {
        await page.goto(`${origin}/ui/${route}`);
        await page
          .getByRole('banner')
          .getByRole('heading', { level: 1, name: title, exact: true })
          .waitFor({ timeout: 10_000 });
        const header = page
          .locator('[data-slot="page-container"] > header')
          .first();
        await header.waitFor();
        expect(await header.locator('span').first().textContent(), route).toBe(
          eyebrow,
        );
        expect(await header.locator('p').first().textContent(), route).toBe(
          description,
        );
      }
    }),
  240_000,
);
