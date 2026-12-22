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
