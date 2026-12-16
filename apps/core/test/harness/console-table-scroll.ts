import type { Locator } from 'playwright-core';
import { expect } from 'vitest';

export async function checkTableScroll(
  region: Locator,
  pager: Locator,
  lastRow: Locator,
) {
  const page = region.page();
  const original = page.viewportSize()!;
  const height = () => region.evaluate((node) => node.clientHeight);
  const top = (element: Locator) =>
    element.evaluate((node) => node.getBoundingClientRect().top);
  const bottom = (element: Locator) =>
    element.evaluate((node) => node.getBoundingClientRect().bottom);

  // The dialog can report intermediate heights during a resize.
  async function resize(viewportHeight: number) {
    const before = await height();
    await page.setViewportSize({ width: 1440, height: viewportHeight });
    let previous = before;
    await expect
      .poll(async () => {
        const current = await height();
        const settled = current !== before && current === previous;
        previous = current;
        return settled;
      })
      .toBe(true);
    return previous;
  }
  const tallHeight = await resize(1400);
  expect(await resize(1600)).toBeCloseTo(tallHeight + 200, 0);

  await resize(760);
  await region.focus();
  const pagerTop = await top(pager);
  expect(pagerTop).toBeGreaterThanOrEqual(await bottom(region));
  expect(await bottom(lastRow)).toBeGreaterThan(await bottom(region));

  await region.press('End');
  await expect
    .poll(() => region.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  await expect
    .poll(() => bottom(lastRow))
    .toBeLessThanOrEqual((await bottom(region)) + 1);
  expect(await top(lastRow)).toBeGreaterThan(await top(region));
  expect(await top(pager)).toBeCloseTo(pagerTop, 0);
  await page.setViewportSize(original);
}
