import { expect } from 'vitest';
import type { Locator } from 'playwright-core';

/** A control is on screen and not clipped by the window or a scrolling parent. */
export async function expectFullyVisible(control: Locator) {
  expect(await control.isVisible(), control.toString()).toBe(true);
  await expect
    .poll(
      () =>
        control.evaluate(
          (el) =>
            new Promise<number>((resolve) => {
              const observer = new IntersectionObserver(([entry]) => {
                observer.disconnect();
                resolve(entry.intersectionRatio);
              });
              observer.observe(el);
            }),
        ),
      { message: control.toString() },
    )
    .toBe(1);
}
