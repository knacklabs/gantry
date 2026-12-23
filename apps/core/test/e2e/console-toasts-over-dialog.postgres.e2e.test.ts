import { describe, expect, it } from 'vitest';

import { toasts, waitForToast } from '../harness/console-toasts.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

// reason: The console needs a real session in an isolated Postgres schema.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console toasts over a dialog',
  () => {
    it('lets the action and close buttons of a toast respond while a dialog is open, and keeps the dialog open', async () => {
      await withSignedInConsole(async ({ page, origin }) => {
        await page.goto(`${origin}/ui/providers`);
        const row = page.getByRole('listitem').filter({
          has: page.getByText('OpenAI', { exact: true }),
        });
        await row.getByRole('button', { name: 'Add credential' }).click();
        const dialog = page.getByRole('dialog', {
          name: 'Add OpenAI credential',
        });
        await dialog.getByLabel('OpenAI key').fill('sk-test-over-dialog');

        // A save that needs a new sign-in raises a toast with an action while the dialog is open.
        await page.context().clearCookies();
        const save = dialog.getByRole('button', { name: 'Save credential' });
        await save.click();
        let toast = await waitForToast(page, "You're signed out", 'signed-out');

        // The action opens the sign-in page and then ends the toast.
        const popup = page.waitForEvent('popup');
        await toast.getByRole('button', { name: 'Sign in' }).click();
        expect((await popup).url()).toContain('/ui/auth/');
        await expect
          .poll(() => page.locator('[data-sonner-toast]').count())
          .toBe(0);
        expect(await dialog.isVisible()).toBe(true);

        // Trying the save again raises the toast again, now closed with its close button.
        await save.click();
        toast = await waitForToast(page, "You're signed out", 'signed-out');
        await toast.getByRole('button', { name: 'Close toast' }).click();
        await expect.poll(() => toasts(page).count()).toBe(0);
        expect(await dialog.isVisible()).toBe(true);
        expect(await dialog.getByLabel('OpenAI key').inputValue()).toBe(
          'sk-test-over-dialog',
        );
      });
    }, 90_000);
  },
);
