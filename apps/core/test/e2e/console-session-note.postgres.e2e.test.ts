import type { Page, Route } from 'playwright-core';
import { describe, expect, it } from 'vitest';

import { toasts, waitForToast } from '../harness/console-toasts.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

function sidebar(page: Page) {
  return page.getByRole('complementary', { name: 'Primary navigation' });
}

function note(page: Page, title: string) {
  return sidebar(page).getByRole('status').filter({ hasText: title });
}

async function withoutSession(route: Route) {
  const response = await route.fetch({ headers: { cookie: '' } });
  await route.fulfill({ response });
}

// The browser clock takes jumps of up to about 24 days, and a session lasts longer.
async function jumpTo(page: Page, time: number) {
  for (;;) {
    const remaining = time - (await page.evaluate(() => Date.now()));
    if (remaining <= 0) return;
    await page.clock.fastForward(Math.min(remaining, 2 ** 30));
  }
}

const paths = {
  local: {
    signIn: '/ui/auth/local?reason=session-expired',
    renew: '/ui/auth/local/reauthorize',
  },
  hosted: {
    signIn: '/ui/auth/sign-in',
    renew: '/ui/auth/reauthenticate',
  },
} as const;

// reason: The console needs a real session in an isolated Postgres schema.
describe.skipIf(!hasPostgresIntegrationDatabase)('Console sign-in note', () => {
  it('shows a sign-in note in the sidebar when the session has ended or ends soon, in the expanded and collapsed sidebar and at iPad width', async () => {
    await withSignedInConsole(async ({ page, origin }) => {
      const questions = origin + '/ui/api/questions';
      await page.clock.install();
      await page.goto(origin + '/ui/overview');
      const shell = sidebar(page);
      await shell.waitFor();
      expect(await note(page, '').count()).toBe(0);

      // A background data request that finds the session ended shows the note
      // and the page stays open.
      await page.route(questions, withoutSession);
      await page.clock.fastForward(61_000);
      const signedOut = note(page, "You're signed out");
      await signedOut.waitFor();
      expect(page.url()).toBe(origin + '/ui/overview');
      await signedOut.getByText('This page stays open.').waitFor();
      const link = signedOut.getByRole('link', { name: 'Sign in again' });
      expect(await link.getAttribute('href')).toBe(paths.local.signIn);
      expect(await link.getAttribute('target')).toBe('_blank');

      // At iPad width the note stays inside the sidebar.
      await page.setViewportSize({ width: 768, height: 1024 });
      const [noteBox, shellBox] = await Promise.all([
        signedOut.boundingBox(),
        shell.boundingBox(),
      ]);
      expect(noteBox!.x).toBeGreaterThanOrEqual(shellBox!.x);
      expect(noteBox!.x + noteBox!.width).toBeLessThanOrEqual(
        shellBox!.x + shellBox!.width,
      );
      await page.setViewportSize({ width: 1440, height: 900 });

      // Collapsed, only the icon shows, with the same words as its name and tooltip.
      await shell.getByRole('button', { name: 'Collapse navigation' }).click();
      const icon = shell.getByRole('link', {
        name: "You're signed out. Sign in again",
      });
      await icon.waitFor();
      expect(await icon.getAttribute('href')).toBe(paths.local.signIn);
      expect(await icon.getAttribute('target')).toBe('_blank');
      const iconBox = await icon.boundingBox();
      const peopleBox = await shell
        .getByRole('link', { name: 'People', exact: true })
        .boundingBox();
      expect([iconBox!.width, iconBox!.height]).toEqual([peopleBox!.width, 38]);
      await icon.hover();
      await page
        .getByRole('tooltip')
        .filter({ hasText: "You're signed out. Sign in again" })
        .waitFor();

      // Coming back signed in clears the note and says so once.
      await page.unroute(questions, withoutSession);
      await page.evaluate(() =>
        document.dispatchEvent(new Event('visibilitychange')),
      );
      await icon.waitFor({ state: 'detached' });
      await waitForToast(page, 'Signed in again', 'success');
      expect(await toasts(page, 'Signed in again').count()).toBe(1);
      await shell.getByRole('button', { name: 'Expand navigation' }).click();

      // A session that ended from inactivity shows after the next check.
      await page.clock.fastForward(61_000);
      await page.context().clearCookies();
      await page.evaluate(() =>
        document.dispatchEvent(new Event('visibilitychange')),
      );
      await note(page, "You're signed out").waitFor();
    });
  }, 90_000);

  it('shows the session ends soon note, then the signed out note, with the sign-in links of each mode', async () => {
    for (const mode of ['local', 'hosted'] as const) {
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
        await page.clock.install();
        await page.goto(origin + '/ui/overview');
        const shell = sidebar(page);
        await shell.waitFor();
        expect(await note(page, '').count()).toBe(0);

        const expiresAt = await page.evaluate(async () => {
          const response = await fetch('/ui/api/auth/session');
          return Date.parse((await response.json()).absoluteExpiresAt);
        });
        await jumpTo(page, expiresAt - 4 * 60_000);
        const endsSoon = note(page, 'Session ends soon');
        await endsSoon.waitFor();
        const renew = endsSoon.getByRole('link', { name: 'Sign in again' });
        expect(await renew.getAttribute('href')).toBe(paths[mode].renew);
        expect(await renew.getAttribute('target')).toBe('_blank');

        await jumpTo(page, expiresAt + 1_000);
        const ended = note(page, "You're signed out");
        await ended.waitFor();
        const signIn = ended.getByRole('link', { name: 'Sign in again' });
        expect(await signIn.getAttribute('href')).toBe(paths[mode].signIn);
        expect(await note(page, 'Session ends soon').count()).toBe(0);
      });
    }
  }, 120_000);
});
