import { describe, expect, it } from 'vitest';

import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  ensureConfiguredAgent,
  type RuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import type { AgentId } from '@core/domain/agent/agent.js';

import {
  toastRegion,
  toasts,
  waitForToast,
} from '../harness/console-toasts.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

const employeeId = 'agent:toast-settings';

function configure(settings: RuntimeSettings) {
  ensureConfiguredAgent(settings, {
    agentId: 'toast-settings',
    agentFolder: 'toast-settings',
    agentName: 'Support coordinator',
  });
}

// reason: The console needs a real session in an isolated Postgres schema.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console connection toasts',
  () => {
    it('shows one toast when an action is tried offline or signed out, and keeps the page and the typed change', async () => {
      await withSignedInConsole(async ({ page, origin, runtime, settings }) => {
        await new SettingsDesiredStateService({
          ops: runtime.ops,
          repositories: runtime.repositories,
          clock: { now: () => new Date().toISOString() },
        }).reconcile(settings);
        const url = `${origin}/ui/agents/${encodeURIComponent(employeeId)}?tab=settings`;
        const visits: string[] = [];
        page.on('request', (request) => {
          if (
            request.isNavigationRequest() &&
            request.url().includes('/ui/auth/')
          )
            visits.push(request.url());
        });
        await page.goto(url);
        const name = page.getByRole('textbox', { name: 'AI employee name' });
        await name.fill('Renamed coordinator');
        const save = page.getByRole('button', { name: 'Save changes' });
        const connection = toasts(page, /offline|Can't reach/);
        const unchanged = async () => {
          // The shared toast reports it, so the page shows no alert of its own.
          expect(await page.getByRole('main').getByRole('alert').count()).toBe(
            0,
          );
          expect(page.url()).toBe(url);
          expect(await name.inputValue()).toBe('Renamed coordinator');
        };

        await page.context().setOffline(true);
        await waitForToast(page, "You're offline", 'offline');
        await save.click();
        await waitForToast(page, "Your change wasn't saved", 'offline');
        expect(await connection.count()).toBe(1);
        expect(await toasts(page).count()).toBe(1);
        await unchanged();

        await page.context().setOffline(false);
        await waitForToast(page, 'Back online', 'success');
        await expect.poll(() => connection.count()).toBe(0);

        await page.context().clearCookies();
        await save.click();
        const signedOut = await waitForToast(
          page,
          "You're signed out",
          'signed-out',
        );
        await signedOut.getByRole('button', { name: 'Sign in' }).waitFor();
        expect(await toasts(page, "You're signed out").count()).toBe(1);
        await unchanged();
        expect(visits).toEqual([]);
        const stored = await runtime.repositories.agents.getAgent(
          employeeId as AgentId,
        );
        expect(stored?.name).toBe('Support coordinator');
      }, configure);
    }, 90_000);

    it('shows a not-connected toast at bottom right when a chat action needs a live Gantry connection', async () => {
      await withSignedInConsole(async ({ page, origin }) => {
        await page.goto(`${origin}/ui/chat`);
        const newChat = page.getByRole('button', { name: 'New chat' });
        for (const viewport of [
          { width: 1440, height: 900 },
          { width: 375, height: 812 },
        ]) {
          await page.setViewportSize(viewport);
          await newChat.waitFor();
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          const pageHeight = () =>
            page.evaluate(() => document.documentElement.scrollHeight);
          const before = await pageHeight();
          await newChat.click();
          const toast = await waitForToast(
            page,
            'Not connected to Gantry',
            'info',
          );
          expect(await toasts(page).count()).toBe(1);
          // Sonner animates the toast in, so wait until it has settled in the corner.
          await expect
            .poll(async () => {
              const box = await toast.evaluate((element) => {
                const rect = element.getBoundingClientRect();
                return {
                  right: window.innerWidth - rect.right,
                  bottom: window.innerHeight - rect.bottom,
                };
              });
              return [box.right, box.bottom].every(
                (inset) => inset >= 0 && inset <= 24,
              );
            })
            .toBe(true);
          expect(await pageHeight()).toBe(before);
          await toastRegion(page)
            .getByRole('button', { name: 'Close toast' })
            .click();
          // Sonner keeps a closed toast for a moment, and raising the same toast then fails.
          await expect
            .poll(() => page.locator('[data-sonner-toast]').count())
            .toBe(0);
        }
      });
    }, 90_000);
  },
);
