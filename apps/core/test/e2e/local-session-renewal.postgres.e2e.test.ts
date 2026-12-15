import type { Page } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';

import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  APP_TOKEN,
  BOT,
  openWorkspace,
  showTokenFields,
  workspaceBrowser,
} from './support/workspace-browser.js';

async function save(page: Page) {
  await showTokenFields(page);
  await page.getByLabel('Bot user OAuth token', { exact: true }).fill(BOT);
  await page.getByLabel('App-level token', { exact: true }).fill(APP_TOKEN);
  const submit = page.getByRole('button', { name: 'Connect', exact: true });
  await submit.focus();
  const [response] = await Promise.all([
    page.waitForResponse('**/ui/api/onboarding/slack/connect'),
    page.keyboard.press('Enter'),
  ]);
  return response.status();
}

// Real sign-in and workspace saves require an isolated Postgres schema.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'local sign-in during onboarding',
  () => {
    const fixture = workspaceBrowser();
    it('keeps an open workspace signed in and asks again after an hour away', async () => {
      const { page, origin } = fixture.current;
      const context = page.context();
      await page.clock.install();
      await Promise.all([
        page.waitForResponse('**/ui/api/auth/session/renew'),
        openWorkspace(page, origin),
      ]);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 11 * 60_000);
      // Observe the timer before keyboard or pointer activity can renew the session.
      const [heartbeat] = await Promise.all([
        page.waitForResponse('**/ui/api/auth/session/renew'),
        page.clock.fastForward('11:00'),
      ]);
      expect(heartbeat.status()).toBe(200);
      expect(await save(page)).toBe(200);
      await page.getByText('team-support', { exact: true }).waitFor();
      expect(
        await page
          .getByRole('alert')
          .filter({ hasText: /sign in again/i })
          .count(),
      ).toBe(0);
      await page.close();
      vi.setSystemTime(Date.now() + 61 * 60_000);
      const reopened = await context.newPage();
      await openWorkspace(reopened, origin);
      expect(await save(reopened)).toBe(403);
      await reopened
        .getByRole('alert')
        .filter({ hasText: /sign in again/i })
        .waitFor();
      const [popup] = await Promise.all([
        reopened.waitForEvent('popup'),
        reopened.getByRole('link', { name: /sign in again/i }).click(),
      ]);
      await popup
        .getByRole('button', { name: 'Reauthorize this browser' })
        .waitFor();
      expect(popup.url()).toBe(origin + '/ui/auth/local/reauthorize');
    }, 60000);
  },
);
