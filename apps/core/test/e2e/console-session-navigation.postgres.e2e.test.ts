import type { Page, Route } from 'playwright-core';
import { describe, expect, it } from 'vitest';

import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

function sidebar(page: Page) {
  return page.getByRole('complementary', { name: 'Primary navigation' });
}

async function withoutSession(route: Route) {
  const response = await route.fetch({ headers: { cookie: '' } });
  await route.fulfill({ response });
}

// reason: The console needs a real session in an isolated Postgres schema.
describe.skipIf(!hasPostgresIntegrationDatabase)('Console sessions', () => {
  it('Session checks keep the console visible', async () => {
    await withSignedInConsole(async ({ page, origin }) => {
      const session = origin + '/ui/api/auth/session';
      const initial = Promise.withResolvers<void>();
      const navigation = Promise.withResolvers<void>();
      let gate = initial;
      await page.route(session, async (route) => {
        await gate.promise;
        await route.continue();
      });
      const preparing = 'Preparing your console';
      const shell = sidebar(page);
      try {
        const entry = page.waitForRequest(session);
        await page.goto(origin + '/ui/overview');
        await entry;
        await page.getByText(preparing, { exact: true }).waitFor();
        expect(await shell.isVisible()).toBe(false);
        const renewal = page.waitForResponse(session + '/renew');
        initial.resolve();
        await shell.waitFor();
        expect((await renewal).ok()).toBe(true);

        const overview = page.getByRole('heading', {
          name: 'Overview',
          exact: true,
        });
        await overview.waitFor();
        const interruptions = await shell.evaluateHandle((element, title) => {
          const events: string[] = [];
          new MutationObserver((records) => {
            for (const record of records) {
              for (const node of record.addedNodes) {
                if (node.textContent?.includes(title)) events.push(title);
              }
              for (const node of record.removedNodes) {
                if (node.contains(element)) events.push('Navigation removed');
              }
            }
          }).observe(document.body, { childList: true, subtree: true });
          return events;
        }, preparing);

        gate = navigation;
        const check = page.waitForRequest(session);
        await shell.getByRole('link', { name: 'People', exact: true }).click();
        expect((await check).method()).toBe('GET');
        await page.waitForURL(origin + '/ui/people');
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
        expect(await shell.isVisible()).toBe(true);
        expect(await overview.isVisible()).toBe(true);
        navigation.resolve();
        await page
          .getByRole('heading', { name: 'People', exact: true })
          .waitFor();

        // Losing a background renewal must leave the next visibility refresh usable.
        const renew = session + '/renew';
        await page.route(renew, withoutSession, { times: 1 });
        for (const status of [403, 200]) {
          const refreshed = page.waitForResponse(renew);
          await page.evaluate(() =>
            document.dispatchEvent(new Event('visibilitychange')),
          );
          expect((await refreshed).status()).toBe(status);
        }
        expect(await shell.isVisible()).toBe(true);
        expect(await interruptions.jsonValue()).toEqual([]);
      } finally {
        initial.resolve();
        navigation.resolve();
      }
    });
  }, 60_000);

  it('Expired sessions return to sign-in', async () => {
    for (const mode of ['local', 'hosted']) {
      await withSignedInConsole(async ({ page, origin }) => {
        const session = origin + '/ui/api/auth/session';
        if (mode === 'hosted') {
          await page.route(session, async (route) => {
            const response = await route.fetch();
            await route.fulfill({
              response,
              json: { ...(await response.json()), mode },
            });
          });
        }
        const local = mode === 'local';
        const destination =
          origin +
          (local
            ? '/ui/auth/local?reason=session-expired'
            : '/ui/auth/sign-in');
        const title = local ? 'Authorize this browser' : 'Sign in to Gantry';
        const visits: string[] = [];
        page.on('request', (request) => {
          if (
            request.isNavigationRequest() &&
            request.url().includes('/ui/auth/')
          )
            visits.push(request.url());
        });
        await page.goto(origin + '/ui/overview');
        const shell = sidebar(page);
        await shell.waitFor();
        // A navigation checks the session first. With no session it goes to sign-in.
        await page.context().clearCookies();
        visits.length = 0;
        const denied = page.waitForResponse(session);
        await shell
          .getByRole('link', { name: 'People', exact: true })
          .press('Enter');
        const response = await denied;
        expect(response.request().method()).toBe('GET');
        expect(response.status()).toBe(401);
        await page.waitForURL(destination);
        await page.getByText(title, { exact: true }).waitFor();
        expect(await shell.isVisible()).toBe(false);
        expect(
          await page
            .getByRole('heading', { name: 'People', exact: true })
            .isVisible(),
        ).toBe(false);
        expect(visits).toEqual([destination]);
      });
    }
  }, 90_000);

  it('a data request that finds the session ended keeps the page open', async () => {
    await withSignedInConsole(async ({ page, origin }) => {
      const people = origin + '/ui/api/people';
      const visits: string[] = [];
      page.on('request', (request) => {
        if (
          request.isNavigationRequest() &&
          request.url().includes('/ui/auth/')
        )
          visits.push(request.url());
      });
      await page.goto(origin + '/ui/overview');
      const shell = sidebar(page);
      await shell.waitFor();
      // Only the data request loses its cookie, after a successful route check.
      await page.route(people, withoutSession, { times: 1 });
      const denied = page.waitForResponse(people);
      await shell
        .getByRole('link', { name: 'People', exact: true })
        .press('Enter');
      expect((await denied).status()).toBe(401);
      const loadError = page
        .getByRole('main')
        .getByText('People could not be loaded', { exact: true });
      await loadError.waitFor();
      await page.getByRole('button', { name: 'Retry' }).waitFor();
      expect(page.url()).toBe(origin + '/ui/people');
      expect(await shell.isVisible()).toBe(true);
      expect(visits).toEqual([]);
    });
  }, 60_000);
});
