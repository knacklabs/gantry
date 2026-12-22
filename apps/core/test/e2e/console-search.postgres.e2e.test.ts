import { expect, it } from 'vitest';

import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

// reason: the signed-in Console and People directory require Postgres.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'Search follows the active page',
  () =>
    withSignedInConsole(
      async ({ page, api, origin }) => {
        for (const displayName of ['Sam Lee', 'Kim Lane']) {
          const response = await fetch(api.baseUrl + '/v1/identity/resolve', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${api.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              provider: 'app',
              externalUserId: displayName,
              displayName,
              evidenceType: 'web_user',
              createIfMissing: true,
            }),
          });
          expect(await response.json()).toMatchObject({ status: 'created' });
        }

        const banner = page.getByRole('banner');
        const theme = banner.getByRole('button', {
          name: /Switch to .* theme/,
        });
        async function searchFor(title: string, label: string) {
          await banner
            .getByRole('heading', { name: title, level: 1, exact: true })
            .waitFor();
          expect(await page.getByRole('heading', { level: 1 }).count()).toBe(1);
          const field = banner.getByLabel(label, { exact: true });
          await field.waitFor();
          const box = await field.boundingBox();
          const toggle = await theme.boundingBox();
          if (!box || !toggle) throw new Error('Missing top bar controls');
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(toggle.x);
          expect(Math.abs(box.y - toggle.y)).toBeLessThan(box.height);
          expect(box.height).toBe(toggle.height);
          return field;
        }

        await page.goto(origin + '/ui/people');
        const search = await searchFor('People', 'Search people');
        const role = page.getByRole('combobox', { name: 'Role' });
        const sam = page.getByText('Sam Lee', { exact: true });
        const kim = page.getByText('Kim Lane', { exact: true });
        await sam.waitFor();
        await role.click();
        await page.getByRole('option', { name: 'Member', exact: true }).click();
        await search.fill('Sam');
        await kim.waitFor();
        await search.press('Enter');
        await kim.waitFor({ state: 'hidden' });
        await sam.waitFor();
        expect(
          await search.evaluate((el) => el === document.activeElement),
        ).toBe(true);
        await search.press('Tab');
        expect(
          await theme.evaluate((el) => el === document.activeElement),
        ).toBe(true);

        await page.getByRole('link', { name: /Model providers/ }).click();
        const live = await searchFor('Model providers', 'Search providers');
        expect(await live.inputValue()).toBe('');
        await page
          .getByRole('main')
          .getByText('OpenAI', { exact: true })
          .first()
          .waitFor();
        await live.fill('absent-provider');
        await page
          .getByText('No model providers match these filters.')
          .waitFor();
        await page.goBack();
        await sam.waitFor();
        expect(await search.inputValue()).toBe('Sam');
        expect(await role.innerText()).toBe('Member');
        expect(await kim.isVisible()).toBe(false);

        await page.getByRole('link', { name: 'Overview', exact: true }).click();
        await banner.getByRole('heading', { name: 'Overview' }).waitFor();
        expect(await banner.getByLabel(/^Search /).count()).toBe(0);
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goBack();
        await searchFor('People', 'Search people');
        await search.fill('Kim');
        await banner
          .getByRole('button', { name: 'Search', exact: true })
          .click();
        await kim.waitFor();
        await sam.waitFor({ state: 'hidden' });
        await banner.getByRole('button', { name: 'Open navigation' }).waitFor();
        await banner
          .getByRole('button', { name: 'Enter full screen' })
          .waitFor();

        for (const [path, title, label] of [
          ['conversations', 'Conversations', 'Search conversations'],
          ['jobs', 'Jobs', 'Search jobs'],
          ['chat', 'Chat', 'Search sessions'],
          ['mcp-servers', 'MCP servers', 'Search servers'],
          ['skills', 'Skills', 'Search skills'],
          ['roles', 'Role library', 'Search custom roles'],
        ] as const) {
          await page.goto(origin + '/ui/' + path);
          await searchFor(title, label);
        }
      },
      undefined,
      ['identity:resolve', 'people:admin'],
    ),
  90_000,
);
