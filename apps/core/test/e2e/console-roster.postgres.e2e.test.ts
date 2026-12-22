import { expect, it } from 'vitest';
import { withSignedInConsole } from '../harness/signed-in-console.js';
import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import type {
  ProviderAccountId,
  ProviderId,
} from '@core/domain/provider/provider.js';
import {
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

async function seedRoster(runtime: PostgresIntegrationRuntime) {
  const appId = 'default' as AppId;
  const now = new Date().toISOString();
  const firstAgentId = 'agent:roster-1' as AgentId;
  const lastAgent = {
    id: 'agent:roster-last' as AgentId,
    name: 'Zulu roster employee',
  };
  // The API serves at most 100 employees per page.
  for (let number = 1; number <= 100; number += 1) {
    await runtime.repositories.agents.saveAgent({
      id: `agent:roster-${number}` as AgentId,
      appId,
      name: `Roster employee ${String(number).padStart(3, '0')}`,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
  }
  await runtime.repositories.agents.saveAgent({
    ...lastAgent,
    appId,
    status: 'disabled',
    createdAt: now,
    updatedAt: now,
  });
  const offboardedName = 'Yarrow roster employee';
  await runtime.repositories.agents.saveAgent({
    id: 'agent:roster-offboarded' as AgentId,
    appId,
    name: offboardedName,
    status: 'offboarded',
    createdAt: now,
    updatedAt: now,
  });
  const providerId = 'slack' as ProviderId;
  const providerAccountId =
    'channel-providerAccount:roster:slack' as ProviderAccountId;
  await runtime.repositories.providerAccounts.saveProviderAccount({
    id: providerAccountId,
    appId,
    agentId: firstAgentId,
    providerId,
    externalIdentityRef: { kind: 'provider_account', value: 'T-roster' },
    label: 'Roster workspace',
    status: 'active',
    config: {},
    runtimeSecretRefs: {},
    createdAt: now,
    updatedAt: now,
  });
  const personName = 'Roster workspace member';
  const people = new PostgresPersonIdentityRepository(runtime.service.db);
  await people.resolveIdentity({
    appId,
    provider: providerId,
    providerAccountId,
    externalUserId: 'U-roster',
    displayName: personName,
    evidenceType: 'provider_user',
    createIfMissing: true,
  });
  return { lastAgent, offboardedName, personName };
}

// reason: the Console reads its employee directory from Postgres.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Roster reaches every employee',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      const { lastAgent, offboardedName, personName } =
        await seedRoster(runtime);
      await page.goto(`${origin}/ui/overview`);
      const rosterPages: URLSearchParams[] = [];
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.pathname === '/ui/api/agents')
          rosterPages.push(url.searchParams);
      });
      await page.getByRole('link', { name: /^Roster/ }).click();

      const lastEmployee = page.getByRole('link', {
        name: new RegExp(lastAgent.name),
      });
      const region = page.getByRole('region', { name: 'Roster', exact: true });
      const pager = page.getByRole('navigation', {
        name: 'Roster pagination',
      });
      await region.getByText('Roster employee 001').waitFor();
      await page
        .getByRole('heading', { name: 'Roster', exact: true })
        .waitFor();
      const table = page.getByRole('table');
      expect(await table.getByRole('columnheader').allTextContents()).toEqual([
        'Employee',
        'Works in',
        'Status',
        'Today',
      ]);
      // The two server reads now supply multiple independently sized display pages.
      const links = table.getByRole('link');
      expect(await links.count()).toBe(10);
      const working = table.getByRole('row', { name: /Roster employee 001/ });
      await working.getByRole('cell', { name: /Slack/ }).waitFor();
      await working.getByRole('cell', { name: 'On shift' }).waitFor();
      await page.getByRole('combobox', { name: 'Rows per page' }).click();
      await page.getByRole('option', { name: '50' }).click();

      for (const height of [1100, 1300]) {
        await page.setViewportSize({ width: 1440, height });
        await expect
          .poll(async () => {
            const bounds = await region.evaluate((node) => ({
              bottom: node.getBoundingClientRect().bottom,
              pageBottom: parseFloat(
                getComputedStyle(node.closest('main')!).paddingBottom,
              ),
            }));
            const pagerHeight = await pager.evaluate(
              (node) => node.offsetHeight,
            );
            return Math.abs(
              height - bounds.bottom - pagerHeight - bounds.pageBottom,
            );
          })
          .toBeLessThan(4);
      }

      const header = region.getByRole('columnheader', { name: 'Employee' });
      const frameHeight = await region.evaluate((node) => node.clientHeight);
      const minimumHeight = () =>
        region.evaluate(() => {
          const rootStyle = getComputedStyle(document.documentElement);
          const rem = parseFloat(rootStyle.fontSize);
          const row = parseFloat(
            rootStyle.getPropertyValue('--table-row-height'),
          );
          const heading = parseFloat(
            rootStyle.getPropertyValue('--table-header-height'),
          );
          return Math.floor(rem * (10 * row + heading));
        });
      expect(frameHeight).toBeGreaterThanOrEqual(await minimumHeight());
      await region.focus();
      const headerTop = await header.evaluate(
        (node) => node.getBoundingClientRect().top,
      );
      const pagerTop = await pager.evaluate(
        (node) => node.getBoundingClientRect().top,
      );
      await page.keyboard.press('End');
      await expect
        .poll(() => region.evaluate((node) => node.scrollTop))
        .toBeGreaterThan(0);
      await expect
        .poll(async () =>
          Math.abs(
            (await header.evaluate(
              (node) => node.getBoundingClientRect().top,
            )) - headerTop,
          ),
        )
        .toBeLessThanOrEqual(1);
      expect(
        await pager.evaluate((node) => node.getBoundingClientRect().top),
      ).toBe(pagerTop);
      const next = page.getByRole('button', { name: 'Next page' });
      const names: string[] = [];
      for (let number = 1; number <= 3; number++) {
        if (number > 1) await next.click();
        await page.getByText('Page ' + number + ' of 3').waitFor();
        if (number < 3) expect(await links.count()).toBe(50);
        expect(await table.getByText(personName, { exact: true }).count()).toBe(
          0,
        );
        names.push(
          ...(await links.allInnerTexts()).map((text) => text.split('\n')[0]),
        );
      }
      expect(
        rosterPages.map((params) => [
          params.get('page'),
          params.get('pageSize'),
        ]),
      ).toEqual([
        ['1', '100'],
        ['2', '100'],
      ]);
      expect(await region.evaluate((node) => node.clientHeight)).toBe(
        frameHeight,
      );
      expect(names).toEqual([
        'Default Agent',
        ...Array.from(
          { length: 100 },
          (_, i) => 'Roster employee ' + String(i + 1).padStart(3, '0'),
        ),
        offboardedName,
        lastAgent.name,
      ]);
      expect(await next.isDisabled()).toBe(true);
      await page.setViewportSize({ width: 375, height: 620 });
      await expect
        .poll(() => region.evaluate((node) => node.clientHeight))
        .toBeGreaterThanOrEqual(await minimumHeight());
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        ),
      ).toBe(0);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect
        .poll(() =>
          pager.evaluate((node) => {
            const bounds = node.getBoundingClientRect();
            return bounds.top >= 0 && bounds.bottom <= window.innerHeight;
          }),
        )
        .toBe(true);
      const paused = table.getByRole('row', {
        name: new RegExp(lastAgent.name),
      });
      await paused.getByRole('cell', { name: /Not assigned/ }).waitFor();
      await paused.getByRole('cell', { name: 'Paused' }).waitFor();
      await table
        .getByRole('row', { name: new RegExp(offboardedName) })
        .getByRole('cell', { name: 'Offboarded', exact: true })
        .waitFor();

      await lastEmployee.click();
      await page.waitForURL(
        `${origin}/ui/agents/${encodeURIComponent(lastAgent.id)}?tab=overview`,
      );
      await page
        .getByRole('heading', { name: lastAgent.name, exact: true })
        .waitFor();
      await checkScreen(page, {
        name: 'console-roster',
        path: `${origin}/ui/agents`,
      });
    }),
  90_000,
);

// reason: the Console reads its employee directory from Postgres.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Roster search narrows employees by name or channel',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      const { lastAgent } = await seedRoster(runtime);
      await page.goto(`${origin}/ui/agents`);
      const table = page.getByRole('table', { name: 'Roster' });
      await table.getByText('Roster employee 001').waitFor();
      const search = page.getByRole('textbox', { name: 'Search AI employees' });
      const names = () =>
        table
          .getByRole('link')
          .allInnerTexts()
          .then((texts) => texts.map((text) => text.split('\n')[0]));

      await search.fill('zulu');
      await expect.poll(names).toEqual([lastAgent.name]);

      await search.fill('slack');
      await expect.poll(names).toEqual(['Roster employee 001']);

      await search.fill('no such employee');
      await page.getByText('No AI employees match this search.').waitFor();
      expect(await table.count()).toBe(0);
      expect(await page.getByText('No AI employees yet.').count()).toBe(0);

      await search.fill('');
      await table.getByText('Roster employee 001').waitFor();
      expect(await table.getByRole('link').count()).toBe(10);
    }),
  90_000,
);
