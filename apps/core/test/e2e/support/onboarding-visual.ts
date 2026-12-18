import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
  Browser,
  BrowserContext,
  Page,
  Locator,
  ViewportSize,
} from 'playwright-core';

export const ONBOARDING_VISUAL_VIEWPORTS = {
  wide: { width: 1920, height: 956 },
  desktop: { width: 1469, height: 800 },
  compactDesktop: { width: 1280, height: 800 },
  tablet: { width: 1024, height: 768 },
  portraitTablet: { width: 768, height: 1024 },
  phone: { width: 375, height: 812 },
} satisfies Record<string, ViewportSize>;

export const ONBOARDING_VISUAL_THEMES = ['light', 'dark'] as const;
export const ONBOARDING_VISUAL_MOTIONS = ['none', 'system', 'saved'] as const;

export type OnboardingVisualTheme = (typeof ONBOARDING_VISUAL_THEMES)[number];
export type OnboardingVisualMotion = (typeof ONBOARDING_VISUAL_MOTIONS)[number];

export type OnboardingVisualPage = {
  context: BrowserContext;
  page: Page;
  blockedRequests: string[];
  viewport: ViewportSize;
  theme: OnboardingVisualTheme;
  motion: OnboardingVisualMotion;
};

export async function createOnboardingVisualPage(
  browser: Browser,
  origin: string,
  options: {
    viewport: ViewportSize;
    theme: OnboardingVisualTheme;
    motion: OnboardingVisualMotion;
  },
): Promise<OnboardingVisualPage> {
  const expectedOrigin = new URL(origin).origin;
  const context = await browser.newContext({
    deviceScaleFactor: 1,
    locale: 'en-GB',
    timezoneId: 'UTC',
    viewport: options.viewport,
    colorScheme: options.theme,
    reducedMotion: options.motion === 'system' ? 'reduce' : 'no-preference',
    serviceWorkers: 'block',
  });
  const blockedRequests: string[] = [];
  await context.route('**/*', async (route) => {
    const requested = new URL(route.request().url());
    if (
      (requested.protocol === 'http:' || requested.protocol === 'https:') &&
      requested.origin !== expectedOrigin
    ) {
      blockedRequests.push(requested.href);
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });
  await context.routeWebSocket('**/*', async (route) => {
    if (new URL(route.url()).origin !== expectedOrigin.replace(/^http/, 'ws')) {
      blockedRequests.push(route.url());
      await route.close();
      return;
    }
    route.connectToServer();
  });

  const page = await context.newPage();
  await page.addInitScript(
    ({ theme, reduceMotion }) => {
      localStorage.setItem(
        'gantry.ui.preferences.v1',
        JSON.stringify({ theme, reduceMotion }),
      );
    },
    { theme: options.theme, reduceMotion: options.motion === 'saved' },
  );
  return {
    context,
    page,
    blockedRequests,
    viewport: options.viewport,
    theme: options.theme,
    motion: options.motion,
  };
}

export async function waitForOnboardingVisualReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

export async function freezeOnboardingVisual(
  page: Page,
  animationTimeMs?: number,
): Promise<void> {
  const animationStyle =
    animationTimeMs === undefined
      ? `
        *, *::before, *::after {
          animation: none !important;
          transition: none !important;
          scroll-behavior: auto !important;
          caret-color: transparent !important;
        }
      `
      : `
      *, *::before, *::after {
        animation-play-state: paused !important;
        scroll-behavior: auto !important;
        caret-color: transparent !important;
      }
    `;
  await page.evaluate((content) => {
    document.querySelector('style[data-onboarding-visual-freeze]')?.remove();
    const style = document.createElement('style');
    style.dataset.onboardingVisualFreeze = '';
    style.textContent = content;
    document.head.appendChild(style);
  }, animationStyle);
  if (animationTimeMs === undefined) return;
  await page.evaluate((timeMs) => {
    for (const animation of document.getAnimations()) {
      animation.pause();
      animation.currentTime = timeMs;
    }
  }, animationTimeMs);
}

export async function assertOnboardingVisualBaseline(
  visual: OnboardingVisualPage,
  options: {
    screen: string;
    name: string;
    baselineRoot?: string;
    animationTimeMs?: number;
    locator?: Locator;
    mask?: Locator[];
    fullPage?: boolean;
  },
): Promise<void> {
  const name = [
    options.name,
    `${visual.viewport.width}x${visual.viewport.height}`,
    visual.theme,
    visual.motion,
    options.animationTimeMs === undefined
      ? 'static'
      : `frame-${options.animationTimeMs}ms`,
  ].join('-');
  const baselinePath = resolveBaselinePath({
    screen: options.screen,
    name,
    baselineRoot: options.baselineRoot,
  });
  const { page } = visual;
  await waitForOnboardingVisualReady(page);
  await freezeOnboardingVisual(page, options.animationTimeMs);
  await options.locator?.scrollIntoViewIfNeeded();
  const bounds = await options.locator?.boundingBox();
  if (options.locator && !bounds)
    throw new Error('Expected a visible capture target.');
  // Include the two-pixel focus outline and its two-pixel offset.
  const outlinePadding = 4;
  const actual = await page.screenshot({
    clip: bounds
      ? {
          x: bounds.x - outlinePadding,
          y: bounds.y - outlinePadding,
          width: bounds.width + outlinePadding * 2,
          height: bounds.height + outlinePadding * 2,
        }
      : undefined,
    type: 'png',
    animations: options.locator ? 'disabled' : 'allow',
    caret: 'hide',
    scale: 'css',
    mask: options.mask,
    fullPage: options.fullPage,
  });
  // Font and image requests can start while the screenshot waits for readiness.
  if (visual.blockedRequests.length > 0) {
    throw new Error(
      'Onboarding screenshot capture is blocked because the page requested external assets.',
    );
  }

  if (process.env.GANTRY_UPDATE_ONBOARDING_BASELINES === '1') {
    await mkdir(path.dirname(baselinePath), { recursive: true });
    await writeFile(baselinePath, actual);
    return;
  }

  let expected: Buffer;
  try {
    expected = await readFile(baselinePath);
  } catch (error) {
    if (isMissingFile(error)) {
      throw new Error(
        `Reviewed onboarding baseline is missing at ${baselinePath}. ` +
          'Review the rendered screen, then opt in with ' +
          'GANTRY_UPDATE_ONBOARDING_BASELINES=1 to create it.',
        { cause: error },
      );
    }
    throw error;
  }

  if (!actual.equals(expected)) {
    throw new Error(
      `Onboarding screenshot ${options.screen}/${name} differs from its reviewed PNG baseline.`,
    );
  }
}

function resolveBaselinePath(options: {
  screen: string;
  name: string;
  baselineRoot?: string;
}): string {
  for (const part of [options.screen, options.name]) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(part)) {
      throw new Error(`Invalid onboarding visual baseline name: ${part}`);
    }
  }
  const root =
    options.baselineRoot ??
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../../web/visual-baselines',
    );
  return path.join(root, options.screen, `${options.name}.png`);
}

function isMissingFile(error: unknown): error is NodeJS.ErrnoException {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}
