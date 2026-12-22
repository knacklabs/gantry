import { expect, it } from 'vitest';

import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  seedHistoryAccount,
  withSignedInConsole,
} from '../harness/signed-in-console.js';

// Each row is the page route, the title and the one-line description.
const headers = [
  ['overview', 'Overview', 'What needs your attention right now.'],
  [
    'interactions',
    'Waiting on you',
    'Questions your employees asked and work they are stuck on.',
  ],
  ['conversations', 'Conversations', 'Channels and chats Gantry can see.'],
  ['agents', 'Roster', 'Your AI employees and their status.'],
  ['skills', 'Skills', 'Skill packs your employees can use.'],
  ['roles', 'Role library', 'Reusable instructions for new employees.'],
  [
    'people',
    'People',
    'The people your AI employees work with, and what each one can do.',
  ],
  ['providers', 'Model providers', 'Model keys and which ones are ready.'],
  [
    'mcp-servers',
    'MCP servers',
    'Outside tools your employees can connect to.',
  ],
  [
    'channel-accounts',
    'Channel accounts',
    'Bot accounts that link employees to chat apps.',
  ],
  ['memory', 'What I remember', 'Memories shared across this workspace.'],
  ['jobs', 'Jobs', 'Scheduled work and its recent runs.'],
  ['diagnostics', 'Diagnostics', 'Checks that Gantry is ready to work.'],
  ['runtime/models', 'Models', 'Models your employees can use.'],
  ['runtime/guardrails', 'Guardrails', 'Permission and sandbox limits.'],
  ['activity', 'Activity', 'Everything that happened, newest first.'],
  ['runtime/capacity', 'Capacity', 'Running work and message wait times.'],
  ['runtime/memory', 'Memory engine', 'When memory cleanup last ran.'],
  ['chat', 'Chat', 'Your recent chat sessions.'],
  ['settings/archives', 'Archives', 'Data kept from deleted employees.'],
] as const;

// reason: the signed-in console requires an isolated Postgres database.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Each console page header shows only its subtext, with no uppercase label or parent trail',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      await seedHistoryAccount(runtime, new Date().toISOString());
      for (const [route, title, description] of headers) {
        await page.goto(`${origin}/ui/${route}`);
        await page
          .getByRole('banner')
          .getByRole('heading', { level: 1, name: title, exact: true })
          .waitFor({ timeout: 10_000 });
        const header = page
          .locator('[data-slot="page-container"] > header')
          .first();
        await header.waitFor();
        expect(await header.locator('div').first().textContent(), route).toBe(
          description,
        );
        expect(
          await page
            .getByRole('banner')
            .getByRole('navigation', { name: 'breadcrumb' })
            .count(),
          route,
        ).toBe(0);
      }
    }),
  240_000,
);
