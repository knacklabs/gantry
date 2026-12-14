import { randomBytes } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import {
  markDraining,
  _resetDrainingStateForTest,
} from '@core/app/bootstrap/draining-state.js';
import { ModelCredentialService } from '@core/application/model-credentials/model-credential-service.js';
import { listModelCatalogEntries } from '@core/shared/model-catalog.js';
import type { AppId } from '@core/domain/app/app.js';
import type { ConversationId } from '@core/domain/conversation/conversation.js';
import type { ProviderAccountId } from '@core/domain/provider/provider.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  seedHistoryAccount,
  withSignedInConsole,
} from '../harness/signed-in-console.js';

// reason: Each signed-in browser needs an isolated Postgres runtime.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console data (Postgres)',
  () => {
    it(
      'Overview shows the current check total and a saved conversation',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const now = new Date().toISOString();
          await seedHistoryAccount(runtime, now);
          await runtime.repositories.conversations.saveConversation({
            id: 'conversation:history:stock' as ConversationId,
            appId: 'default' as AppId,
            providerAccountId: 'history' as ProviderAccountId,
            kind: 'channel',
            title: 'Stock review',
            status: 'active',
            createdAt: now,
            updatedAt: now,
          });
          const path = origin + '/ui/overview';
          const [response] = await Promise.all([
            page.waitForResponse(origin + '/ui/api/diagnostics'),
            page.goto(path),
          ]);
          const { checks } = (await response.json()) as {
            checks: { status: string }[];
          };
          expect(checks.length).toBeGreaterThan(0);
          const passing = checks.filter(
            (check) => check.status === 'pass',
          ).length;
          await page
            .getByText(`${passing}/${checks.length} passing`, { exact: true })
            .waitFor();
          await page.getByRole('link', { name: /Stock review/ }).waitFor();
          await checkScreen(page, { name: 'console-overview-health', path });
        }),
      120_000,
    );

    it(
      'Diagnostics refreshes database and readiness checks',
      () =>
        withSignedInConsole(async ({ page, origin }) => {
          const path = origin + '/ui/diagnostics';
          const url = origin + '/ui/api/diagnostics';
          const [first] = await Promise.all([
            page.waitForResponse(url),
            page.goto(path),
          ]);
          expect(first.ok()).toBe(true);
          const database = page
            .getByRole('listitem')
            .filter({ hasText: 'Database' })
            .getByText('Pass', { exact: true });
          await database.waitFor();
          await page.getByText('Not draining', { exact: true }).waitFor();
          try {
            markDraining();
            const [next] = await Promise.all([
              page.waitForResponse(url),
              page.getByRole('button', { name: 'Refresh' }).click(),
            ]);
            expect(next.status()).toBe(200);
            await page.getByText('Draining', { exact: true }).waitFor();
            await page.getByText('Not ready', { exact: true }).waitFor();
            await database.waitFor();
            await page.getByText('Migrations', { exact: true }).waitFor();
            await checkScreen(page, { name: 'console-diagnostics', path });
          } finally {
            _resetDrainingStateForTest();
          }
        }),
      120_000,
    );

    it(
      'Models reflects a saved provider credential',
      () =>
        withSignedInConsole(async ({ page, runtime, origin }) => {
          const entry = listModelCatalogEntries().find(
            (model) => model.modelRoute.id === 'anthropic',
          )!;
          const path = origin + '/ui/runtime/models';
          await page.goto(path);
          const model = page
            .getByRole('listitem')
            .filter({ has: page.getByText(entry.displayName, { exact: true }) })
            .filter({
              has: page.getByText(entry.modelRoute.label, { exact: true }),
            });
          await model.getByText('Not configured', { exact: true }).waitFor();

          vi.stubEnv(
            'SECRET_ENCRYPTION_KEY',
            randomBytes(32).toString('base64'),
          );
          vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
          await new ModelCredentialService(
            runtime.repositories.modelCredentials,
          ).set({
            appId: 'default' as AppId,
            providerId: 'anthropic',
            authMode: 'api_key',
            payload: { apiKey: 'console-model-test-key' },
          });
          const [response] = await Promise.all([
            page.waitForResponse(origin + '/ui/api/models'),
            page.reload(),
          ]);
          expect(response.ok()).toBe(true);
          const { models } = await response.json();
          expect(models).toContainEqual({
            id: entry.id,
            displayName: entry.displayName,
            routeLabel: entry.modelRoute.label,
            available: true,
          });
          await model.getByText('Configured', { exact: true }).waitFor();
          await page
            .getByRole('listitem')
            .filter({ has: page.getByText('OpenAI', { exact: true }) })
            .first()
            .getByText('Not configured', { exact: true })
            .waitFor();
          await checkScreen(page, { name: 'console-models', path });
        }),
      120_000,
    );
  },
);
