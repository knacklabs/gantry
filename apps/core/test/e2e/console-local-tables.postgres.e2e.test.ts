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
import { waitForToast } from '../harness/console-toasts.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

// reason: this browser flow reads and writes isolated signed-in Postgres data.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Independent table controls',
  () =>
    withSignedInConsole(async ({ page, runtime, origin }) => {
      async function openEmptyList(
        path: string,
        endpoint: string,
        label: string,
        ...empty: string[]
      ) {
        const gate = Promise.withResolvers<void>();
        const request = page.waitForRequest(origin + endpoint);
        await page.route(
          origin + endpoint,
          async (route) => {
            await gate.promise;
            await route.continue();
          },
          { times: 1 },
        );
        const busy = page.getByRole('status', { name: label });
        try {
          await page.goto(origin + path);
          await request;
          const loading = busy.getByText(label, { exact: true });
          await loading.waitFor();
          expect(await busy.getAttribute('aria-busy')).toBe('true');
          // Check the painted placeholders, excluding the label and panel border.
          const shot = await busy.screenshot({
            animations: 'disabled',
            scale: 'css',
          });
          const panel = await busy.boundingBox();
          const text = await loading.boundingBox();
          const placeholders = await page.evaluate(
            async ({ png, top, bottom }) => {
              const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
              const image = await createImageBitmap(
                new Blob([bytes], { type: 'image/png' }),
              );
              const { width, height } = image;
              const context = new OffscreenCanvas(width, height).getContext(
                '2d',
              )!;
              context.drawImage(image, 0, 0);
              const pixels = context.getImageData(0, 0, width, height).data;
              // Require a solid patch at least 20 by 5 CSS pixels in each band.
              return [
                [4, Math.floor(top)],
                [Math.ceil(bottom), height - 4],
              ].map(([start, end]) => {
                let rows = 0;
                for (let y = start; y < end; y++) {
                  const offset = y * width * 4;
                  const background = offset + 4 * 12;
                  let run = 0;
                  for (let x = 13; x < width - 12; x++) {
                    const pixel = offset + x * 4;
                    const difference =
                      Math.abs(pixels[pixel] - pixels[background]) +
                      Math.abs(pixels[pixel + 1] - pixels[background + 1]) +
                      Math.abs(pixels[pixel + 2] - pixels[background + 2]);
                    run = difference >= 12 ? run + 1 : 0;
                    if (run >= 20) break;
                  }
                  rows = run >= 20 ? rows + 1 : 0;
                  if (rows >= 5) return true;
                }
                return false;
              });
            },
            {
              png: shot.toString('base64'),
              top: text!.y - panel!.y,
              bottom: text!.y + text!.height - panel!.y,
            },
          );
          expect(placeholders).toEqual([true, true]);
          for (const message of empty) {
            expect(
              await page.getByText(message, { exact: true }).isVisible(),
            ).toBe(false);
          }
        } finally {
          gate.resolve();
        }
        await busy.waitFor({ state: 'hidden' });
      }

      async function checkSinglePage(pager: Locator) {
        const size = pager.getByRole('combobox', { name: 'Rows per page' });
        await size.waitFor();
        expect(await size.isEnabled()).toBe(true);
        expect(await size.innerText()).toContain('10');
        for (const name of ['Previous page', 'Page 1', 'Next page']) {
          const button = pager.getByRole('button', { name, exact: true });
          await button.waitFor();
          expect(await button.isDisabled()).toBe(true);
          if (name === 'Page 1')
            expect(await button.getAttribute('aria-current')).toBe('page');
        }
      }

      const emptyAccounts = 'No channel accounts connected';
      await openEmptyList(
        '/ui/channel-accounts',
        '/ui/api/channel-accounts',
        'Loading channel accounts',
        emptyAccounts,
      );
      await page.getByText(emptyAccounts).waitFor();
      const accountPager = page.getByRole('navigation', {
        name: 'Configured accounts pagination',
      });
      await checkSinglePage(accountPager);

      const emptyInvites = 'No pending invitations';
      await openEmptyList(
        '/ui/settings/authentication-access',
        '/ui/api/auth/access',
        'Loading Console access',
        emptyInvites,
        'No Console access grants',
      );
      await page
        .getByRole('heading', { name: 'Authentication & Access', exact: true })
        .waitFor();
      await page.getByRole('tab', { name: 'Hosted' }).click();
      await page.getByText(emptyInvites).waitFor();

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

      await page.goto(origin + '/ui/settings/authentication-access');
      await page.getByRole('tab', { name: 'Hosted' }).click();
      const invitations = page.getByRole('region', { name: 'Invitations' });
      const grants = page.getByRole('region', { name: 'Access grants' });
      const invitationPager = page.getByRole('navigation', {
        name: 'Invitations pagination',
      });
      const grantPager = page.getByRole('navigation', {
        name: 'Access grants pagination',
      });
      const visibleNames = async (region: Locator, pattern: RegExp) =>
        (await region.getByRole('row', { name: pattern }).allInnerTexts()).map(
          (text) => text.match(pattern)![0],
        );
      const emails = () =>
        visibleNames(invitations, /local-table-\d+@example\.test/);
      const people = () =>
        visibleNames(grants, /Local console|Local access person \d+/);
      const firstInvites = await emails();
      expect(firstInvites).toHaveLength(10);
      await invitationPager.getByRole('button', { name: 'Page 2' }).click();
      const lastInvites = await emails();
      expect(lastInvites).toHaveLength(2);
      expect(new Set([...firstInvites, ...lastInvites])).toEqual(
        new Set(invitationEmails),
      );

      const firstGrants = await people();
      expect(firstGrants).toHaveLength(10);
      await grantPager.getByRole('button', { name: 'Page 2' }).click();
      const lastGrants = await people();
      expect(lastGrants).toHaveLength(2);
      expect([...firstGrants, ...lastGrants]).toEqual(
        expect.arrayContaining(grantNames),
      );
      expect(await emails()).toEqual(lastInvites);

      await invitationPager
        .getByRole('combobox', { name: 'Rows per page' })
        .click();
      await page.getByRole('option', { name: '25', exact: true }).click();

      expect(await emails()).toEqual(expect.arrayContaining(invitationEmails));
      expect(await invitationPager.innerText()).toContain('Page 1 of 1');
      expect(await people()).toEqual(lastGrants);
      // Interrupt just the invitations read after a real grant change.
      const person = grants.getByRole('row', {
        name: new RegExp(lastGrants[0]!),
      });
      await page.route(
        origin + '/ui/api/auth/invitations',
        (route) => route.abort(),
        { times: 1 },
      );
      await person.getByRole('button', { name: 'Disable' }).click();
      await waitForToast(
        page,
        /Console access could not be refreshed/,
        'error',
      );
      await person.getByRole('button', { name: 'Restore' }).waitFor();
      expect(await emails()).toEqual(expect.arrayContaining(invitationEmails));
      await checkScreen(page, {
        name: 'console-authentication-access',
        path: `${origin}/ui/settings/authentication-access`,
      });

      await page.goto(`${origin}/ui/channel-accounts`);
      const accounts = page.getByRole('region', {
        name: 'Configured accounts',
      });
      await accounts.getByRole('table').waitFor();
      const accountLabels = () => visibleNames(accounts, /Local account \d+/);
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
      for (const name of ['Regions', 'Support', 'Migration']) {
        await comparison.getByRole('row', { name: new RegExp(name) }).waitFor();
      }
      await comparison.getByText('Included', { exact: true }).waitFor();
      await checkSinglePage(comparisonPager);
      await checkScreen(page, {
        name: 'console-chat-table-preview',
        path: `${origin}/ui/chat/vendor-research?inspector=thread`,
      });
    }),
  60_000,
);
