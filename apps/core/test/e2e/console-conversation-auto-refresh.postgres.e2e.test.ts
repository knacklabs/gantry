import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';

import type { AppId } from '@core/domain/app/app.js';
import { seedPeopleRoles } from '../harness/people-roles-seed.js';
import {
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

const slackAccountId = 'channel-providerAccount:people-roles:slack';

/**
 * Saves a chat straight to the database, the way the server does when a chat
 * starts, with an active AI employee in it so the list counts it as in use.
 */
async function createConversation(
  runtime: PostgresIntegrationRuntime,
  employeeId: string,
  title: string,
) {
  const now = new Date().toISOString();
  const appId = 'default' as AppId;
  const conversationId = `conversation:auto-refresh:${title}`;
  await runtime.repositories.conversations.saveConversation({
    id: conversationId as never,
    appId,
    providerAccountId: slackAccountId as never,
    externalRef: { kind: 'conversation', value: title },
    kind: 'channel',
    title,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  } as never);
  await runtime.repositories.providerAccounts.saveConversationInstall({
    id: `install:auto-refresh:${title}` as never,
    appId,
    agentId: employeeId as never,
    providerAccountId: slackAccountId as never,
    conversationId: conversationId as never,
    displayName: title,
    status: 'active',
    senderPolicy: 'provider_native',
    controlPolicy: 'conversation_approvers',
    memoryScope: 'conversation',
    memorySubject: { kind: 'conversation', appId, conversationId },
    permissionPolicyIds: [],
    createdAt: now,
    updatedAt: now,
  } as never);
}

function directoryLink(page: Page, title: string) {
  return page
    .getByRole('region', { name: 'Conversations' })
    .getByRole('link', { name: title, exact: true });
}

// reason: the signed-in Console needs a real isolated Postgres database.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console conversation auto refresh (Postgres)',
  () => {
    it(
      'a chat created on the server appears without a reload, and Refresh shows it at once',
      () =>
        withSignedInConsole(async ({ page, origin, runtime }) => {
          const roles = await seedPeopleRoles(runtime);
          const employeeId = roles.employees[0]!.id;
          await page.goto(`${origin}/ui/conversations`);
          await directoryLink(page, roles.channelName).waitFor();

          // Refresh fetches at once: no waiting for the timer.
          await createConversation(runtime, employeeId, 'launch-room');
          expect(await directoryLink(page, 'launch-room').count()).toBe(0);
          await page.getByRole('button', { name: 'Refresh' }).click();
          await directoryLink(page, 'launch-room').waitFor();

          // With nothing pressed, the list picks the new chat up by itself.
          await createConversation(runtime, employeeId, 'night-shift');
          await directoryLink(page, 'night-shift').waitFor({ timeout: 45_000 });
          // The page was never reloaded, so the earlier rows are still there.
          await directoryLink(page, 'launch-room').waitFor();
        }),
      120_000,
    );
  },
);
