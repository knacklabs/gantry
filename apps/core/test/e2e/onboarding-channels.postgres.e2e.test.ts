import { mkdir } from 'node:fs/promises';
import type { Locator, Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import {
  captureAssignmentState,
  APP,
  connectWorkspace,
  workspaceBrowser,
} from './support/workspace-browser.js';

// reason: These journeys need the real Postgres setup and browser session.
describe.skipIf(!hasPostgresIntegrationDatabase)('Assign Work channels', () => {
  const fixture = workspaceBrowser();
  const channelBox = (page: Page) =>
    page.getByRole('region', { name: 'Slack channel list' });

  async function capture(page: Page, state: string) {
    await mkdir('.forge/screens', { recursive: true });
    const box = channelBox(page);
    for (const [width, height] of [
      [1440, 900],
      [375, 812],
    ]) {
      await page.setViewportSize({ width, height });
      await box.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      if (state !== 'loading')
        await box.evaluate((el) => {
          el.scrollTop = 0;
        });
      await page.screenshot({
        path: `.forge/screens/assignment-${state}-${width}.png`,
      });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  async function expectFullyVisible(control: Locator) {
    expect(await control.isVisible(), control.toString()).toBe(true);
    const ratio = await control.evaluate(
      (el) =>
        new Promise<number>((resolve) => {
          const observer = new IntersectionObserver(([entry]) => {
            observer.disconnect();
            resolve(entry.intersectionRatio);
          });
          observer.observe(el);
        }),
    );
    expect(ratio, control.toString()).toBe(1);
  }

  async function openChannels(joined = true) {
    const { page, origin, slack } = fixture.current;
    slack.joined = joined;
    await connectWorkspace(page);
    const box = page.getByRole('region', { name: 'Slack channel list' });
    const initial = Promise.withResolvers<void>();
    slack.firstPageGate = initial.promise;
    try {
      await page.goto(`${origin}/ui/onboarding`);
      await page.getByRole('heading', { name: 'Put Alex to work' }).waitFor();
      await box
        .getByRole('status', { name: 'Loading Slack channels' })
        .waitFor();
      const skeletons = box.locator('[data-slot="skeleton"]');
      expect(await skeletons.count()).toBe(8);
      for (const pill of await skeletons.all()) await expectFullyVisible(pill);
    } finally {
      initial.resolve();
    }
    const pills = box.getByRole('button');
    await expect.poll(() => pills.count(), { timeout: 10000 }).toBe(20);
    return { page, box, pills, slack };
  }

  it('searches Slack channels as pills, loads more as the pill area scrolls and keeps selections on refresh', async () => {
    const { page, box, pills, slack } = await openChannels();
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
      for (const pill of await placeholders.all())
        await expectFullyVisible(pill);
      await capture(page, 'loading');
    } finally {
      gate.resolve();
    }
    await expect.poll(() => pills.count()).toBe(30);
    expect(
      await page.locator('.onboarding-content').evaluate((el) => el.scrollTop),
    ).toBe(0);
    expect(
      await box.getByRole('button', { name: /private-project/ }).count(),
    ).toBe(0);
    await page
      .getByText(
        /Private channels appear here.*\/invite @Alex.*Refresh channels/,
      )
      .waitFor();
    const selected = box.getByRole('button', {
      name: /Public channel team-support Joined/,
    });
    await selected.press('Space');
    await page.getByRole('combobox', { name: 'Approver' }).waitFor();
    await capture(page, 'full');
    const search = page.getByRole('searchbox', {
      name: 'Search Slack channels',
    });
    await page.context().setOffline(true);
    try {
      await search.fill('project-11');
      await page
        .getByText('You’re offline. Reconnect to load Slack channels.')
        .waitFor();
    } finally {
      await page.context().setOffline(false);
    }
    const result = box.getByRole('button', { name: /project-11/ });
    await result.waitFor();
    // T3 lets a person select a channel before joining it.
    expect(await result.isEnabled()).toBe(true);
    expect(await pills.first().getAttribute('aria-pressed')).toBe('true');
    expect(await pills.count()).toBe(2);
    const refresh = page.getByRole('button', { name: 'Refresh channels' });
    expect(await refresh.locator('svg').isVisible()).toBe(true);
    slack.pages = slack.pages.slice(0, 2);
    await refresh.click();
    await box.getByText('No matching channels. Try another name.').waitFor();
    expect(await selected.getAttribute('aria-pressed')).toBe('true');
    expect(await search.inputValue()).toBe('project-11');
    // Leave more Slack pages after three searches with no additional results.
    slack.pages.push(
      [{ id: 'CPROJECT11', name: 'project-11-renamed' }],
      ...Array.from({ length: 20 }, () => []),
    );
    await refresh.click();
    const renamed = box.getByRole('button', { name: /project-11-renamed/ });
    await renamed.waitFor();
    await box.getByRole('button', { name: 'Keep searching' }).waitFor();
    expect(await renamed.isVisible()).toBe(true);
    expect(await selected.getAttribute('aria-pressed')).toBe('true');
    expect(await box.textContent()).toContain(
      'Search paused. There are more channels to check.',
    );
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
    await page.getByRole('radio', { name: 'Selected people' }).check();
    await page.getByRole('checkbox', { name: 'Alex Morgan' }).waitFor();
    const settings = page.getByRole('region', {
      name: 'Channel settings',
      exact: true,
    });
    const supportRow = settings.getByRole('button', { name: /team-support/ });
    const sameForAll = settings.getByRole('switch', {
      name: 'Same for all channels',
      exact: true,
    });
    expect(await supportRow.getAttribute('aria-expanded')).toBe('true');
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
        page.getByRole('searchbox', { name: 'Search Slack channels' }),
        box,
        settings.getByRole('heading', { name: 'Channel settings' }),
        supportRow,
        sameForAll,
        page.getByRole('combobox', { name: 'Approver' }),
        page.getByRole('radio', { name: 'Selected people' }),
        page.getByLabel('Search loaded members'),
        page.locator('.assignment-members'),
        page.getByRole('checkbox', { name: 'Alex Morgan' }),
        page.getByRole('button', { name: 'Back', exact: true }),
        page.getByRole('button', { name: 'Continue', exact: true }),
      ]) {
        await expectFullyVisible(control);
      }
    }
  }, 60000);

  it('joins selected public channels in one batch and retries the ones that failed', async () => {
    const { page, slack, calls, runtime } = fixture.current;
    const box = channelBox(page);
    const { pills } = await openChannels(false);
    await box.press('End');
    await expect.poll(() => pills.count()).toBe(30);
    const before = await new PostgresOnboardingSetupRepository(
      runtime.service.db,
    ).getByAppId(APP);
    expect(before).not.toBeNull();

    const support = box.getByRole('button', { name: /team-support/ });
    const project = box.getByRole('button', { name: /project-1\b/ });
    await support.click();
    await project.click();
    await capture(page, 'several-selected');
    slack.failJoin.add('CPROJECT1');
    const join = page.getByRole('button', {
      name: 'Join selected channels (2)',
    });
    const failure = page.waitForResponse(
      (res) =>
        res.url().endsWith('/onboarding/slack/channels/join') && !res.ok(),
    );
    await join.click();

    await box.getByRole('button', { name: /team-support.*Joined/ }).waitFor();
    const failed = box.getByRole('button', { name: /project-1.*Failed/ });
    await failed.waitFor();
    const description = await failed.getAttribute('aria-describedby');
    expect(description).toBeTruthy();
    const failureMessage = page.locator(`[id="${description!.split(' ')[0]}"]`);
    await failureMessage.waitFor();
    const { error } = await (await failure).json();
    expect(error.message).toContain('retry');
    expect(await failureMessage.textContent()).toBe(error.message);
    await page
      .getByRole('status')
      .filter({ hasText: /1 joined, 1 failed/i })
      .waitFor();

    await capture(page, 'mixed-results');
    await page.setViewportSize({ width: 375, height: 812 });
    // A clipped screen-reader description still passes Playwright's visibility check.
    await expectFullyVisible(failureMessage);
    expect((await failureMessage.boundingBox())?.height).toBeGreaterThanOrEqual(
      12,
    );
    await page.setViewportSize({ width: 1440, height: 900 });

    slack.failJoin.delete('CPROJECT1');
    await page.getByRole('button', { name: /Join selected channels/ }).click();
    await box.getByRole('button', { name: /project-1.*Joined/ }).waitFor();
    expect(
      calls.filter((url) => url.pathname === '/api/conversations.join'),
    ).toHaveLength(3);
    const after = await new PostgresOnboardingSetupRepository(
      runtime.service.db,
    ).getByAppId(APP);
    expect(after?.version).toBe(before?.version);

    slack.joined = false;
    await page.getByRole('button', { name: 'Refresh channels' }).click();
    await expect.poll(() => support.innerText()).not.toContain('Joined');
    expect(await support.getAttribute('aria-pressed')).toBe('true');
    expect(await project.innerText()).toContain('Joined');
    await page
      .getByRole('button', { name: 'Join selected channels (1)' })
      .press('Enter');
    await expect.poll(() => support.innerText()).toContain('Joined');
    expect(slack.joined).toBe(true);

    for (let i = 0; i < 9; i++)
      await box
        .getByRole('button', { name: new RegExp('team-' + i + '$') })
        .click();
    await page
      .getByRole('status')
      .filter({ hasText: 'Choose up to 10 channels.' })
      .waitFor();
    expect(await box.getByRole('button', { pressed: true }).count()).toBe(10);
    expect(
      await box
        .getByRole('button', { name: /team-8$/ })
        .getAttribute('aria-pressed'),
    ).toBe('false');
  }, 60_000);

  it('shows a private channel after the bot is invited and Refresh channels is pressed', async () => {
    const { page, slack, calls } = fixture.current;
    const box = channelBox(page);
    await openChannels();
    const tip = page.getByText(
      /Private channels appear here.*\/invite @Alex.*Refresh channels/,
    );
    await tip.waitFor();
    await capture(page, 'private-tip');
    expect(
      await box.getByRole('button', { name: /private-project/ }).count(),
    ).toBe(0);

    slack.privateJoined = true;
    await page.getByRole('button', { name: 'Refresh channels' }).click();
    const privatePill = box.getByRole('button', { name: /private-project/ });
    await privatePill.waitFor();
    expect(await privatePill.getAttribute('aria-pressed')).toBe('false');
    await privatePill.click();
    await page.context().setOffline(true);
    try {
      await page
        .getByRole('button', { name: 'Join selected channels (1)' })
        .click();
      await expect.poll(() => privatePill.innerText()).toContain('Failed');
      await box.getByText(/Please retry/).waitFor();
    } finally {
      await page.context().setOffline(false);
    }
    await page
      .getByRole('button', { name: 'Join selected channels (1)' })
      .waitFor();
    await page.getByRole('button', { name: /Join selected channels/ }).click();
    await box
      .getByRole('button', { name: /private-project.*Joined/ })
      .waitFor();
    expect(
      calls.filter(
        (url) =>
          url.pathname === '/api/conversations.info' &&
          url.searchParams.get('channel') === 'GPRIVATE1',
      ).length,
    ).toBeGreaterThan(0);
    expect(
      calls.filter((url) => url.pathname === '/api/conversations.join'),
    ).toHaveLength(0);
  }, 60_000);

  it('joins a private channel on its own once the bot is invited', async () => {
    const { page, slack, calls, callTimes } = fixture.current;
    const box = channelBox(page);
    await openChannels();
    slack.privateJoined = true;
    await page.getByRole('button', { name: 'Refresh channels' }).click();
    const privatePill = box.getByRole('button', { name: /private-project/ });
    await privatePill.waitFor();
    await privatePill.click();
    slack.privateJoined = false;
    await page.getByRole('button', { name: /Join selected channels/ }).click();
    const waitingPill = box.getByRole('button', {
      name: /private-project.*Waiting for invite… checking/,
    });
    await waitingPill.waitFor();
    const continueButton = page.getByRole('button', {
      name: 'Continue',
      exact: true,
    });
    expect(await continueButton.isDisabled()).toBe(true);

    await capture(page, 'waiting-invite');
    slack.rateLimitOnce = 'GPRIVATE1';
    await expect
      .poll(() => slack.rateLimitOnce, { timeout: 8000 })
      .toBeUndefined();
    const privateInfo = () =>
      callTimes.filter(
        (_, index) =>
          calls[index].pathname === '/api/conversations.info' &&
          calls[index].searchParams.get('channel') === 'GPRIVATE1',
      );
    await expect
      .poll(() => privateInfo().length, { timeout: 12_000 })
      .toBeGreaterThanOrEqual(3);
    const [, rateLimitedAt, nextCheckAt] = privateInfo();
    expect(nextCheckAt - rateLimitedAt).toBeGreaterThanOrEqual(3000);

    slack.privateJoined = true;
    await expect
      .poll(
        async () =>
          box.getByRole('button', { name: /private-project.*Joined/ }).count(),
        { timeout: 20_000 },
      )
      .toBe(1);
    await page.getByRole('combobox', { name: 'Approver' }).click();
    await page.getByRole('option', { name: 'Alex Morgan' }).click();
    await expect.poll(() => continueButton.isEnabled()).toBe(true);

    const infoCountAfterJoin = privateInfo().length;
    const deadline = Date.now() + 6000;
    await expect
      .poll(
        () =>
          privateInfo().length !== infoCountAfterJoin || Date.now() >= deadline,
        { timeout: 7500 },
      )
      .toBe(true);
    expect(privateInfo()).toHaveLength(infoCountAfterJoin);
  }, 60_000);

  it('connects without the Users permission and the approver list explains how to add it', async () => {
    const { page, slack, calls } = fixture.current;
    slack.usersPermission = false;
    slack.members.push('UBOT12345', 'UOTHERBOT');
    const { box, pills } = await openChannels(false);
    await box.press('End');
    await expect.poll(() => pills.count()).toBe(30);
    const settings = page.getByRole('region', { name: 'Channel settings' });
    const hint = page
      .getByRole('note')
      .filter({ hasText: 'Slack is not sharing names with Gantry yet' });
    const approver = page.getByRole('combobox', {
      name: 'Approver',
      exact: true,
    });
    for (const name of [/team-support/, /project-1\b/]) {
      await box.getByRole('button', { name }).click();
      await page
        .getByRole('button', { name: 'Join selected channels (1)' })
        .click();
      await settings.getByRole('button', { name }).click();
      await hint.waitFor();
      expect(await hint.getByRole('listitem').allInnerTexts()).toEqual([
        "Open your Slack app's settings and go to OAuth & Permissions.",
        'Under Bot Token Scopes, add users:read (the Users permission).',
        'Click Reinstall to Workspace, then come back and press Check again.',
      ]);
      const link = hint.getByRole('link', { name: 'Open Slack app settings' });
      expect(await link.getAttribute('href')).toBe(
        'https://api.slack.com/apps',
      );
      expect(await link.getAttribute('target')).toBe('_blank');
      expect(await link.getAttribute('rel')).toBe('noreferrer');
      await approver.click();
      const options = page.getByRole('option', {
        name: 'Slack member',
        exact: true,
      });
      await options.first().waitFor();
      expect(await options.count()).toBe(slack.members.length - 1);
      expect(await page.getByRole('option').count()).toBe(
        await options.count(),
      );
      for (const id of slack.members) {
        expect(await options.getByText(id, { exact: true }).count()).toBe(
          id === 'UBOT12345' ? 0 : 1,
        );
      }
      await options.filter({ hasText: 'UAPPROVER' }).click();
    }
    await captureAssignmentState(page, 'users-permission-note', hint);
    await page.getByRole('radio', { name: 'Selected people' }).check();
    const bot = page.getByRole('checkbox', { name: 'UOTHERBOT' });
    await bot.check();
    const project = settings.getByRole('button', { name: /project-1\b/ });
    expect(await project.textContent()).toContain('2 people');
    slack.usersPermission = true;
    await page
      .getByRole('button', { name: 'Check again', exact: true })
      .click();
    await hint.waitFor({ state: 'hidden' });
    await expect
      .poll(() => project.textContent())
      .toContain('Alex Morgan · 1 person');
    expect(await bot.count()).toBe(0);
    for (const name of [/project-1\b/, /team-support/]) {
      await settings.getByRole('button', { name }).click();
      await approver.click();
      await page
        .getByRole('option', { name: 'Alex Morgan', exact: true })
        .waitFor();
      expect(await hint.count()).toBe(0);
      await page.keyboard.press('Escape');
    }
    expect(
      calls.filter((url) => url.pathname === '/api/users.list'),
    ).toHaveLength(2);
  }, 60_000);
});
