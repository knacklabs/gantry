import { expect } from 'vitest';
import type { Page } from 'playwright-core';

export async function scrollPageTo(page: Page, top: number): Promise<void> {
  await page.evaluate((y) => window.scrollTo(0, y), top);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(top);
}

/**
 * Reads the window scroll after the router has rendered the new location.
 * The router scrolls to the top once it renders, which happens after the URL
 * changes, so two frames pass before the read.
 */
export function pageScrollAfterRender(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => resolve(window.scrollY)),
        ),
      ),
  );
}

function pageHeight(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollHeight);
}

/**
 * At each viewport, `open` shows a long page with a tab bar. With the tab bar
 * in the middle of the screen, `switchTab` swaps in a short panel. The page
 * keeps its scroll, the tab bar stays in view, and scrolling back to the top
 * gives the held space back.
 */
export async function expectSwitchKeepsScroll(
  page: Page,
  options: {
    viewports: { width: number; height: number }[];
    open: () => Promise<void>;
    switchTab: () => Promise<void>;
  },
): Promise<void> {
  const tabBar = page.getByRole('tablist');
  for (const viewport of options.viewports) {
    await page.setViewportSize(viewport);
    await options.open();
    const top = await tabBar.evaluate(
      (node) =>
        Math.round(node.getBoundingClientRect().top + window.scrollY) -
        Math.round(window.innerHeight / 2),
    );
    await scrollPageTo(page, top);
    await options.switchTab();
    expect(await pageScrollAfterRender(page)).toBe(top);
    expect(
      await tabBar.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight;
      }),
    ).toBe(true);
    const held = await pageHeight(page);
    await scrollPageTo(page, 0);
    await expect.poll(() => pageHeight(page)).toBeLessThan(held);
  }
}
