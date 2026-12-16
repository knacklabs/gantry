import type { Locator } from 'playwright-core';
import { expect, it } from 'vitest';

import { PostgresAuthenticationRepository } from '@core/adapters/storage/postgres/repositories/authentication-repository.postgres.js';
import { PostgresPersonIdentityRepository } from '@core/adapters/storage/postgres/repositories/person-identity-repository.postgres.js';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import type {
  ProviderAccountId,
  ProviderId,
} from '@core/domain/provider/provider.js';
import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

// reason: this browser flow reads and writes isolated signed-in Postgres data.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Independent table controls',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      await page.goto(origin + '/ui/channel-accounts');
      await page.getByText('No channel accounts connected').waitFor();
      expect(
        await page.getByRole('button', { name: 'Next page' }).isDisabled(),
      ).toBe(true);

      const appId = 'default' as AppId;
      const now = new Date().toISOString();
      const accountNames = Array.from(
        { length: 12 },
        (_, index) => `Local account ${String(index + 1).padStart(2, '0')}`,
      );

      for (const [index, label] of accountNames.entries()) {
        const agentId = `local-table-agent-${index + 1}` as AgentId;
        await runtime.repositories.agents.saveAgent({
          id: agentId,
          appId,
          name: `Local table employee ${String(index + 1).padStart(2, '0')}`,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        await runtime.repositories.providerAccounts.saveProviderAccount({
          id: `local-table-account-${index + 1}` as ProviderAccountId,
          appId,
          agentId,
          providerId: 'slack' as ProviderId,
          label,
          status: 'active',
          config: {},
          runtimeSecretRefs: {},
          createdAt: now,
          updatedAt: now,
        });
      }

      const authentication = new PostgresAuthenticationRepository(
        runtime.service.db,
      );
      const identityRepository = new PostgresPersonIdentityRepository(
        runtime.service.db,
      );
      const expiry = new Date(Date.now() + 86_400_000).toISOString();
      const invitationEmails = Array.from(
        { length: 12 },
        (_, index) =>
          `local-table-${String(index + 1).padStart(2, '0')}@example.test`,
      );
      for (const [index, invitedEmail] of invitationEmails.entries()) {
        await authentication.createInvitation({
          appId,
          tokenHash: `local-table-invitation-hash-${index + 1}`,
          invitedEmail,
          role: 'viewer',
          expiresAt: expiry,
          now,
        });
      }

      const grantNames = Array.from(
        { length: 11 },
        (_, index) =>
          `Local access person ${String(index + 1).padStart(2, '0')}`,
      );
      for (const [index, displayName] of grantNames.entries()) {
        const { personId } = await identityRepository.resolveIdentity({
          appId,
          provider: 'app',
          externalUserId: `local-table-access-${index + 1}`,
          displayName,
          evidenceType: 'web_user',
          createIfMissing: true,
        });
        if (!personId) throw new Error('The seeded access person has no id.');
        await authentication.createDomainViewerGrant({
          appId,
          userId: personId,
          now,
        });
      }

      const accessGate = Promise.withResolvers<void>();
      await page.route(
        (url) => url.pathname === '/ui/api/auth/access',
        async (route) => {
          await accessGate.promise;
          await route.continue();
        },
        { times: 1 },
      );
      try {
        const accessRequest = page.waitForRequest(
          (request) =>
            request.method() === 'GET' &&
            new URL(request.url()).pathname === '/ui/api/auth/access',
        );
        await page.goto(`${origin}/ui/settings/authentication-access`);
        await accessRequest;
        const busy = page.getByRole('status', {
          name: 'Loading Console access',
        });
        await busy.getByText('Loading Console access').waitFor();
        await busy.locator('[data-slot="skeleton"]').first().waitFor();
        expect(await busy.getAttribute('aria-busy')).toBe('true');
        expect(
          await page
            .getByText('No Console access grants', { exact: true })
            .count(),
        ).toBe(0);
      } finally {
        accessGate.resolve();
      }
      await page
        .getByText('Loading Console access', { exact: true })
        .waitFor({ state: 'hidden' });
      await page
        .getByRole('heading', { name: 'Authentication & Access', exact: true })
        .waitFor();

      await page.getByRole('tab', { name: 'Hosted' }).click();
      const invitations = page.getByRole('region', { name: 'Invitations' });
      const grants = page.getByRole('region', { name: 'Access grants' });
      const invitationPager = page.getByRole('navigation', {
        name: 'Invitations pagination',
      });
      const grantPager = page.getByRole('navigation', {
        name: 'Access grants pagination',
      });
      const firstCells = (region: Locator) =>
        region.locator('tbody tr td:first-child').allTextContents();
      const firstInvites = await firstCells(invitations);
      expect(firstInvites).toHaveLength(10);
      await invitationPager.getByRole('button', { name: 'Page 2' }).click();
      const lastInvites = await firstCells(invitations);
      expect(lastInvites).toHaveLength(2);
      expect(new Set([...firstInvites, ...lastInvites])).toEqual(
        new Set(invitationEmails),
      );

      const firstGrants = await firstCells(grants);
      expect(firstGrants).toHaveLength(10);
      await grantPager.getByRole('button', { name: 'Page 2' }).click();
      const lastGrants = await firstCells(grants);
      expect(lastGrants).toHaveLength(2);
      expect([...firstGrants, ...lastGrants]).toEqual(
        expect.arrayContaining(grantNames),
      );
      expect(await firstCells(invitations)).toEqual(lastInvites);

      await invitationPager
        .getByRole('combobox', { name: 'Rows per page' })
        .click();
      await page.getByRole('option', { name: '25', exact: true }).click();

      expect(await firstCells(invitations)).toEqual(
        expect.arrayContaining(invitationEmails),
      );
      expect(await invitationPager.innerText()).toContain('Page 1 of 1');
      expect(await firstCells(grants)).toEqual(lastGrants);
      await checkScreen(page, {
        name: 'console-authentication-access',
        path: `${origin}/ui/settings/authentication-access`,
      });

      await page.goto(`${origin}/ui/channel-accounts`);
      const accounts = page.getByRole('region', {
        name: 'Configured accounts',
      });
      const accountPager = page.getByRole('navigation', {
        name: 'Configured accounts pagination',
      });
      await accounts.getByRole('table').waitFor();
      const accountLabels = async () =>
        (await accounts.locator('tbody tr td:first-child').allInnerTexts()).map(
          (text) => text.split('\n')[0],
        );
      const firstAccounts = await accountLabels();
      expect(firstAccounts).toHaveLength(10);
      await accountPager.getByRole('button', { name: 'Next page' }).click();
      const lastAccounts = await accountLabels();
      expect(lastAccounts).toHaveLength(2);
      expect(new Set([...firstAccounts, ...lastAccounts])).toEqual(
        new Set(accountNames),
      );
      for (const label of lastAccounts) {
        const number = accountNames.indexOf(label!) + 1;
        const row = accounts.getByRole('row').filter({ hasText: label! });
        expect(
          await row.getByRole('link', { name: 'Manage' }).getAttribute('href'),
        ).toBe('/ui/channel-accounts/local-table-account-' + number);
        expect(
          await row
            .getByRole('link', { name: /Local table employee/ })
            .getAttribute('href'),
        ).toBe('/ui/agents/local-table-agent-' + number + '?tab=overview');
      }
      await accountPager.getByRole('button', { name: 'Previous page' }).click();
      expect(await accountLabels()).toEqual(firstAccounts);
      await checkScreen(page, {
        name: 'console-channel-accounts',
        path: `${origin}/ui/channel-accounts`,
      });

      await page.goto(`${origin}/ui/chat/vendor-research?inspector=thread`);
      const comparison = page.getByRole('region', {
        name: 'Shortlist comparison',
      });
      const comparisonPager = page.getByRole('navigation', {
        name: 'Shortlist comparison pagination',
      });
      await comparison.getByText('Northstar', { exact: true }).waitFor();
      expect(await comparison.locator('tbody tr').count()).toBe(3);
      await comparison.getByText('Included', { exact: true }).waitFor();
      expect(
        await comparisonPager
          .getByRole('button', { name: 'Next page' })
          .isDisabled(),
      ).toBe(true);
      await checkScreen(page, {
        name: 'console-chat-table-preview',
        path: `${origin}/ui/chat/vendor-research?inspector=thread`,
      });
    }),
  60_000,
);
