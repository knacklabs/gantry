import { expect, it } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import type { AppId } from '@core/domain/app/app.js';
import type { ConversationId } from '@core/domain/conversation/conversation.js';
import type { ProviderAccountId } from '@core/domain/provider/provider.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  seedHistoryAccount,
  withSignedInConsole,
} from '../harness/signed-in-console.js';

// reason: the signed-in console and its detail pages require isolated Postgres.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'item 1 aligns console pages and details at 1240px and fits them on a phone',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      const now = new Date().toISOString();
      const appId = 'default' as AppId;
      await seedHistoryAccount(runtime, now);
      const conversationId = 'conversation:history:Dispatch' as ConversationId;
      await runtime.repositories.conversations.saveConversation({
        id: conversationId,
        appId,
        providerAccountId: 'history' as ProviderAccountId,
        kind: 'channel',
        title: 'Dispatch',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      const { personId } = await new PostgresPersonIdentityRepository(
        runtime.service.db,
      ).resolveIdentity({
        appId,
        provider: 'app',
        externalUserId: 'dispatch',
        displayName: 'Sam Lee',
        evidenceType: 'web_user',
        createIfMissing: true,
      });
      if (!personId) throw new Error('Dispatch contact was not created');
      await runtime.ops.upsertJob({
        id: 'stock',
        name: 'Count stock',
        prompt: 'Count stock',
        schedule_type: 'cron',
        schedule_value: '0 9 * * *',
        workspace_key: 'warehouse',
        execution_context: {
          conversationJid: 'app:warehouse',
          threadId: null,
          workspaceKey: 'warehouse',
        },
      });

      const detailTitles: Record<string, string> = {
        [`conversations/${encodeURIComponent(conversationId)}`]: 'Dispatch',
        [`agents/${encodeURIComponent('agent:reader')}`]: 'History reader',
        [`people/${encodeURIComponent(personId)}`]: 'Sam Lee',
        'channel-accounts/history': 'History workspace',
        'chat/weekly-support-review': 'Weekly support review',
        'jobs/stock': 'Count stock',
        'jobs/missing': 'Job not found',
      };
      const routes = [
        'overview',
        'interactions',
        'conversations',
        `conversations/${encodeURIComponent(conversationId)}`,
        'agents',
        `agents/${encodeURIComponent('agent:reader')}`,
        'skills',
        'people',
        `people/${encodeURIComponent(personId)}`,
        'providers',
        'mcp-servers',
        'diagnostics',
        'memory',
        'channel-accounts',
        'channel-accounts/history',
        'roles',
        'profile',
        'settings/authentication-access',
        'chat',
        'chat/weekly-support-review',
        'jobs',
        'jobs/stock',
        'jobs/missing',
        'runtime/models',
        'runtime/guardrails',
        'activity',
        'runtime/capacity',
        'runtime/memory',
      ];
      const container = page.locator('[data-slot="page-container"]');
      for (const viewport of [
        { width: 1920, height: 1000 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(viewport);
        let first: { x: number; width: number; gap: string } | undefined;
        for (const route of routes) {
          const path = `${origin}/ui/${route}`;
          await page.goto(path);
          // The banner owns the title now. Wait separately for the page body.
          await container.waitFor();
          const title = page.getByRole('banner').getByRole('heading', {
            level: 1,
            name: detailTitles[route] ?? /.+/,
            exact: true,
          });
          await title.waitFor({ timeout: 10_000 });
          if (detailTitles[route]) {
            expect(
              await title.locator('[aria-current="page"]').textContent(),
              route,
            ).toBe(detailTitles[route]);
          }
          if (route === 'jobs/missing') {
            await container
              .getByText('Job not found', { exact: true })
              .waitFor();
          }
          expect(
            await page.getByRole('heading', { level: 1 }).count(),
            route,
          ).toBe(1);
          await page.evaluate(() => document.fonts.ready);
          const box = await container.boundingBox();
          if (!box) throw new Error(`Missing page on ${route}`);
          const gap = await container.evaluate(
            (el) => getComputedStyle(el).rowGap,
          );
          first ??= { ...box, gap };
          expect(gap, route).toBe(first.gap);
          expect(box.x, route).toBe(first.x);
          expect(box.width, route).toBe(
            viewport.width === 1920 ? 1240 : first.width,
          );
          expect(box.x + box.width, route).toBeLessThanOrEqual(viewport.width);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
            route,
          ).toBeLessThanOrEqual(viewport.width);
        }
      }
      for (const route of routes) {
        await checkScreen(page, {
          name: `console-width-${route}`,
          path: `${origin}/ui/${route}`,
        });
      }
    }),
  240_000,
);
