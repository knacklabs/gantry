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
  'console pages and details fill the full content area on wide screens and fit a phone',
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

      const titles = {
        overview: 'Overview',
        interactions: 'Waiting on you',
        conversations: 'Conversations',
        [`conversations/${encodeURIComponent(conversationId)}`]: 'Dispatch',
        agents: 'Roster',
        [`agents/${encodeURIComponent('agent:reader')}`]: 'History reader',
        skills: 'Skills',
        people: 'People',
        [`people/${encodeURIComponent(personId)}`]: 'Sam Lee',
        providers: 'Model providers',
        'mcp-servers': 'MCP servers',
        diagnostics: 'Diagnostics',
        memory: 'What I remember',
        'channel-accounts': 'Channel accounts',
        'channel-accounts/history': 'History workspace',
        roles: 'Role library',
        profile: 'Profile',
        'settings/authentication-access': 'Authentication & Access',
        chat: 'Chat',
        'chat/weekly-support-review': 'Weekly support review',
        jobs: 'Jobs',
        'jobs/stock': 'Count stock',
        'jobs/missing': 'Job not found',
        'runtime/models': 'Models',
        'runtime/guardrails': 'Guardrails',
        activity: 'Activity',
        'runtime/capacity': 'Capacity',
        'runtime/memory': 'Memory engine',
      };
      // Only detail pages have a parent link, so only they show a breadcrumb.
      const detailPrefixes = [
        'agents/',
        'people/',
        'channel-accounts/',
        'conversations/',
        'jobs/',
      ];
      const container = page.locator('[data-slot="page-container"]');
      for (const viewport of [
        { width: 1920, height: 1000 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(viewport);
        let first: { x: number; width: number; gap: string } | undefined;
        for (const [route, expectedTitle] of Object.entries(titles)) {
          const path = `${origin}/ui/${route}`;
          await page.goto(path);
          // The banner owns the title now. Wait separately for the page body.
          await container.waitFor();
          const title = page.getByRole('banner').getByRole('heading', {
            level: 1,
            name: expectedTitle,
            exact: true,
          });
          await title.waitFor({ timeout: 10_000 });
          if (detailPrefixes.some((prefix) => route.startsWith(prefix))) {
            expect(
              await title.locator('[aria-current="page"]').textContent(),
              route,
            ).toBe(expectedTitle);
          }
          if (route === 'jobs/missing') {
            await container
              .getByText('Return to Jobs to choose an available job.', {
                exact: true,
              })
              .waitFor();
            expect(
              await container.getByText(expectedTitle, { exact: true }).count(),
            ).toBe(0);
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
          if (viewport.width === 1920) {
            const available = await container.evaluate((el) => {
              const parent = el.parentElement;
              if (!parent) throw new Error('Page container has no parent');
              const style = getComputedStyle(parent);
              return (
                parent.clientWidth -
                parseFloat(style.paddingLeft) -
                parseFloat(style.paddingRight)
              );
            });
            expect(box.width, route).toBeGreaterThan(1240);
            expect(box.width, route).toBeCloseTo(available, 0);
            const proseWidths = await container
              .locator(':scope > header p')
              .evaluateAll((nodes) =>
                nodes.map((node) => node.getBoundingClientRect().width),
              );
            for (const width of proseWidths) {
              expect(width, route).toBeLessThanOrEqual(768);
            }
          } else {
            expect(box.width, route).toBe(first.width);
          }
          expect(box.x + box.width, route).toBeLessThanOrEqual(viewport.width);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
            route,
          ).toBeLessThanOrEqual(viewport.width);
        }
      }
      for (const route of Object.keys(titles)) {
        await checkScreen(page, {
          name: `console-width-${route}`,
          path: `${origin}/ui/${route}`,
        });
      }
    }),
  240_000,
);
