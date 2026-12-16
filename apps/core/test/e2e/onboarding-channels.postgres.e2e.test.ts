import { describe, expect, it } from 'vitest';
import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  connectWorkspace,
  workspaceBrowser,
} from './support/workspace-browser.js';

// reason: These journeys need the real Postgres setup and browser session.
describe.skipIf(!hasPostgresIntegrationDatabase)('Assign Work channels', () => {
  const fixture = workspaceBrowser();

  async function openChannels() {
    const { page, origin, slack } = fixture.current;
    slack.joined = true;
    await connectWorkspace(page);
    await page.goto(`${origin}/ui/onboarding`);
    await page.getByRole('heading', { name: 'Put Alex to work' }).waitFor();
    const box = page.getByRole('region', { name: 'Slack channel list' });
    const pills = box.getByRole('button');
    await expect.poll(() => pills.count(), { timeout: 10000 }).toBe(20);
    return { page, box, pills, slack };
  }

  it('searches Slack channels as pills, loads more as the pill area scrolls and keeps selections on refresh', async () => {
    const { page, box, pills, slack } = await openChannels();
    async function capture(state: string) {
      for (const [width, height] of [
        [1440, 900],
        [375, 812],
      ]) {
        await page.setViewportSize({ width, height });
        await page.screenshot({
          path: `.forge/screens/assignment-${state}-${width}.png`,
        });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    const gate = Promise.withResolvers<void>();
    slack.secondPageGate = gate.promise;
    try {
      await box.press('End');
      await box
        .getByRole('status', { name: 'Loading Slack channels' })
        .waitFor();
      expect(await box.getAttribute('aria-busy')).toBe('true');
      const placeholders = box.locator('[data-slot="skeleton"]');
      expect(await placeholders.count()).toBe(3);
      expect(
        await placeholders.evaluateAll((items) =>
          items.every((item) => {
            const bounds = item
              .closest('[role="region"]')!
              .getBoundingClientRect();
            const rect = item.getBoundingClientRect();
            return (
              rect.height > 0 &&
              rect.top >= bounds.top &&
              rect.bottom <= bounds.bottom
            );
          }),
        ),
      ).toBe(true);
      await capture('loading');
    } finally {
      gate.resolve();
    }
    await expect.poll(() => pills.count()).toBe(30);
    expect(
      await page.locator('.onboarding-content').evaluate((el) => el.scrollTop),
    ).toBe(0);
    const selected = box.getByRole('button', { name: /team-support/ });
    await selected.press('Space');
    await page.getByRole('combobox', { name: 'Approver' }).waitFor();
    await capture('full');
    const search = page.getByRole('searchbox', {
      name: 'Search Slack channels',
    });
    await search.fill('project-11');
    const result = box.getByRole('button', { name: /project-11/ });
    await result.waitFor();
    expect(await result.isDisabled()).toBe(true);
    expect(await pills.first().getAttribute('aria-pressed')).toBe('true');
    expect(await pills.count()).toBe(2);
    const refresh = page.getByRole('button', { name: 'Refresh channels' });
    expect(await refresh.locator('svg').isVisible()).toBe(true);
    slack.pages = slack.pages.slice(0, 2);
    await refresh.click();
    await box.getByText('No matching channels. Try another name.').waitFor();
    expect(await selected.getAttribute('aria-pressed')).toBe('true');
    expect(await search.inputValue()).toBe('project-11');
    await checkScreen(page, {
      name: 'onboarding-assignment',
      path: page.url(),
      phone: true,
    });
  }, 90000);

  it('fits Assign Work in the window with the pill area scrolling inside', async () => {
    const { page, box, pills } = await openChannels();
    await box.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect.poll(() => pills.count()).toBe(30);
    await box.getByRole('button', { name: /team-support/ }).click();
    await page.getByRole('combobox', { name: 'Approver' }).click();
    await page.getByRole('option', { name: 'Alex Morgan' }).click();
    await page.getByLabel('Selected people').check();
    await page.getByRole('checkbox', { name: 'Alex Morgan' }).waitFor();
    for (const [width, height] of [
      [1440, 900],
      [1920, 1000],
    ]) {
      await page.setViewportSize({ width, height });
      expect(
        await page
          .locator('.onboarding-content')
          .evaluate((el) => el.scrollHeight <= el.clientHeight),
      ).toBe(true);
      expect(
        await box.evaluate((el) => el.scrollHeight > el.clientHeight),
      ).toBe(true);
      for (const control of [
        page.getByRole('heading', { name: 'Put Alex to work' }),
        page.getByRole('button', { name: 'Continue', exact: true }),
      ]) {
        const rect = await control.boundingBox();
        expect(rect).not.toBeNull();
        expect(rect!.x).toBeGreaterThanOrEqual(0);
        expect(rect!.y).toBeGreaterThanOrEqual(0);
        expect(rect!.x + rect!.width).toBeLessThanOrEqual(width);
        expect(rect!.y + rect!.height).toBeLessThanOrEqual(height);
      }
    }
  }, 60000);
});
