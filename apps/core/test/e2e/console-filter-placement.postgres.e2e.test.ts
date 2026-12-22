import { expect, it } from 'vitest';
import type { Locator, Page } from 'playwright-core';

import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import { OwnerAttentionService } from '@core/application/attention/owner-attention-service.js';
import type { AppId } from '@core/domain/app/app.js';
import { AppMemoryService } from '@core/memory/app-memory-service.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  seedHistoryAccount,
  withSignedInConsole,
} from '../harness/signed-in-console.js';

type Box = { left: number; right: number; top: number; bottom: number } & {
  height: number;
};

type FilterPage = {
  path: string;
  /** Dropdown names, left to right. */
  dropdowns: string[];
  /** The button, or the badge on Waiting on you, that sits right of the dropdowns. */
  neighbour?: { button: string } | { badge: true };
  /** The first body content under the header. */
  body: (page: Page) => Locator;
  /** Table pages also fill the screen without page scroll. */
  table?: string;
  /** Checked down to iPad width (768px) only, not at phone width. */
  tablet?: true;
};

const filterPages: FilterPage[] = [
  {
    path: '/ui/mcp-servers',
    dropdowns: ['Status'],
    neighbour: { button: 'Connect MCP server' },
    body: (page) =>
      page.locator('main').getByRole('list').filter({ hasText: 'Manage' }),
  },
  {
    path: '/ui/runtime/models',
    dropdowns: ['Provider'],
    body: (page) => page.getByRole('region', { name: 'Models' }),
    table: 'Models',
  },
  {
    path: '/ui/jobs',
    dropdowns: ['Status'],
    body: (page) => page.getByRole('region', { name: 'Jobs' }),
    table: 'Jobs',
  },
  {
    path: '/ui/people',
    dropdowns: ['Role', 'Channel provider'],
    body: (page) => page.getByRole('region', { name: 'People' }),
    table: 'People',
  },
  {
    path: '/ui/interactions',
    dropdowns: ['Show'],
    neighbour: { badge: true },
    body: (page) => page.getByRole('region', { name: 'Waiting on you' }),
    table: 'Waiting on you',
  },
  {
    path: '/ui/chat',
    tablet: true,
    dropdowns: ['Status', 'AI employee'],
    neighbour: { button: 'New chat' },
    body: (page) => page.getByRole('heading', { name: 'Sessions' }),
  },
  {
    path: '/ui/providers',
    tablet: true,
    dropdowns: ['Status'],
    body: (page) => page.locator('main').getByRole('list').first(),
  },
  {
    path: '/ui/diagnostics',
    tablet: true,
    dropdowns: ['Status'],
    neighbour: { button: 'Refresh' },
    body: (page) => page.getByRole('heading', { name: 'System health' }),
  },
  {
    path: '/ui/memory',
    tablet: true,
    dropdowns: ['Kind'],
    body: (page) =>
      page.getByRole('heading', {
        name: 'Recent memories shared across the workspace',
      }),
  },
];

const box = (locator: Locator) =>
  locator.evaluate((node) => {
    const { left, right, top, bottom, height } = node.getBoundingClientRect();
    return { left, right, top, bottom, height };
  }) as Promise<Box>;

const overlaps = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// reason: the signed-in console requires an isolated Postgres database.
it.skipIf(!hasPostgresIntegrationDatabase)(
  "puts every page's filter dropdowns at the top right beside its button, without a visible label, and keeps the page from scrolling where a table fills the screen",
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      const appId = 'default' as AppId;
      const now = new Date().toISOString();
      await seedHistoryAccount(runtime, now);

      // One server for the card grid, one job and one person for the tables.
      const csrf = (await page.context().cookies()).find(
        (cookie) => cookie.name === 'gantry_csrf',
      )?.value;
      if (!csrf)
        throw new Error('The Console sign-in did not set a CSRF cookie.');
      const server = await page.request.post(origin + '/ui/api/mcp-servers', {
        headers: { origin, 'x-csrf-token': csrf },
        data: {
          name: 'cedar',
          transport: 'http',
          config: { transport: 'http', url: 'https://1.1.1.1/mcp' },
        },
      });
      expect(server.status(), await server.text()).toBe(201);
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
      await new PostgresPersonIdentityRepository(
        runtime.service.db,
      ).resolveIdentity({
        appId,
        provider: 'app',
        externalUserId: 'dispatch',
        displayName: 'Sam Lee',
        evidenceType: 'web_user',
        createIfMissing: true,
      });
      // Memory shows its list only when a shared memory exists.
      await new AppMemoryService(runtime.service.db).save({
        appId,
        agentId: 'agent:reader',
        subjectType: 'common',
        isAdminWrite: true,
        key: 'delivery',
        value: 'Send the weekly report on Friday.',
        kind: 'decision',
        confidence: 0.875,
      });
      // Waiting on you shows its table only when something is waiting.
      await runtime.repositories.agents.saveAgent({
        id: 'agent:cedar' as never,
        appId,
        name: 'Cedar',
        status: 'active',
        createdAt: now as never,
        updatedAt: now as never,
      });
      const attention = new OwnerAttentionService(() => runtime.repositories);
      await attention.record({
        appId,
        agentId: 'agent:cedar',
        event: {
          kind: 'credential_missing',
          login: 'model',
          providerId: 'openai',
        },
      });
      await attention.record({
        appId,
        agentId: 'agent:cedar',
        event: { kind: 'internal_error', toolName: 'request_access' },
        now: new Date(Date.now() - 60_000).toISOString(),
      });

      /** Opens a page and returns its dropdown, neighbour and header boxes. */
      async function open(spec: FilterPage) {
        await page.goto(origin + spec.path);
        const header = page.locator('main header');
        await spec.body(page).first().waitFor();
        const dropdowns = spec.dropdowns.map((name) => ({
          name,
          trigger: header.getByRole('combobox', { name }),
        }));
        for (const { name, trigger } of dropdowns) {
          // A dropdown left in the page body would not be inside the header.
          await trigger.waitFor();
          expect(await trigger.count(), name).toBe(1);
        }
        const { neighbour } = spec;
        const right = !neighbour
          ? undefined
          : 'button' in neighbour
            ? header.getByRole('button', { name: neighbour.button })
            : header.locator('[data-slot=badge]');
        return { header, dropdowns, right };
      }

      await page.setViewportSize({ width: 1440, height: 900 });
      for (const spec of filterPages) {
        const { header, dropdowns, right } = await open(spec);
        const label = spec.path;
        const headerBox = await box(header);
        const bodyTop = (await box(spec.body(page).first())).top;
        const boxes = await Promise.all(dropdowns.map((d) => box(d.trigger)));
        const rightBox = right ? await box(right) : undefined;

        // Left to right, each control ends before the next and sits within 24px of it.
        [...boxes, ...(rightBox ? [rightBox] : [])].forEach(
          (next, index, all) => {
            if (index === 0) return;
            const before = all[index - 1]!;
            expect(before.right, label).toBeLessThanOrEqual(next.left);
            expect(next.left - before.right, label).toBeLessThan(24);
          },
        );
        for (const dropdown of boxes) {
          expect(dropdown.bottom, label).toBeLessThan(bodyTop);
          if (rightBox && spec.neighbour && 'button' in spec.neighbour) {
            expect(
              Math.abs(dropdown.height - rightBox.height),
              label,
            ).toBeLessThan(2);
            expect(Math.abs(dropdown.top - rightBox.top), label).toBeLessThan(
              2,
            );
          }
        }
        if (!spec.neighbour) {
          expect(
            Math.abs(headerBox.right - boxes.at(-1)!.right),
            label,
          ).toBeLessThan(2);
        }

        // The visible label is hidden; the dropdown keeps it as its name.
        for (const { name } of dropdowns) {
          const hidden = page
            .locator('label')
            .filter({ hasText: new RegExp(`^${name}$`) });
          expect((await box(hidden.first())).height, label).toBeLessThanOrEqual(
            1,
          );
          expect(
            await page.getByRole('combobox', { name }).count(),
            label,
          ).toBe(1);
        }

        if (spec.table) {
          const region = page.getByRole('region', { name: spec.table });
          const pager = page.getByRole('navigation', {
            name: `${spec.table} pagination`,
          });
          // The table takes the height the dropdowns used to take.
          await expect
            .poll(async () =>
              Math.abs(
                900 -
                  (await box(region)).bottom -
                  // Models shows every row, so it has no pager.
                  ((await pager.count())
                    ? await pager.evaluate((node) => node.offsetHeight)
                    : 0),
              ),
            )
            .toBeLessThan(36);
          expect(
            await page.evaluate(
              () =>
                document.documentElement.scrollHeight -
                document.documentElement.clientHeight,
            ),
            label,
          ).toBe(0);
        }
      }

      // The dropdowns and the button wrap without leaving the screen.
      async function fitsWithin(width: number, specs: FilterPage[]) {
        for (const spec of specs) {
          const { dropdowns, right } = await open(spec);
          const label = `${spec.path} at ${width}px`;
          const controls = await Promise.all(
            [...dropdowns.map((d) => d.trigger), ...(right ? [right] : [])].map(
              box,
            ),
          );
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
            label,
          ).toBeLessThanOrEqual(width);
          controls.forEach((control, index) => {
            expect(control.left, label).toBeGreaterThanOrEqual(0);
            expect(control.right, label).toBeLessThanOrEqual(width);
            controls.slice(index + 1).forEach((other) => {
              expect(overlaps(control, other), label).toBe(false);
            });
          });
        }
      }
      await page.setViewportSize({ width: 375, height: 812 });
      await fitsWithin(
        375,
        filterPages.filter((spec) => !spec.tablet),
      );
      await page.setViewportSize({ width: 768, height: 1024 });
      await fitsWithin(
        768,
        filterPages.filter((spec) => spec.tablet),
      );
    }),
  240_000,
);
