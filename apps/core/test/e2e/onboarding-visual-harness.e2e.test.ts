import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  assertOnboardingVisualBaseline,
  createOnboardingVisualPage,
  freezeOnboardingVisual,
  ONBOARDING_VISUAL_MOTIONS,
  ONBOARDING_VISUAL_THEMES,
  ONBOARDING_VISUAL_VIEWPORTS,
} from './support/onboarding-visual.js';

describe('onboarding visual harness', () => {
  let server: Server;
  let browser: Browser;
  let baselineRoot: string;
  let origin: string;
  let packagedFont: Buffer;

  beforeAll(async () => {
    vi.stubEnv('GANTRY_UPDATE_ONBOARDING_BASELINES', '0');
    packagedFont = await readFile(
      path.resolve(
        'node_modules/@fontsource/dm-sans/files/dm-sans-latin-400-normal.woff2',
      ),
    );
    server = createServer((request, response) => {
      if (request.url === '/styles.css') {
        response.writeHead(200, { 'content-type': 'text/css' });
        response.end(`
          @font-face {
            font-family: 'Harness Local';
            src: url('/dm-sans.woff2') format('woff2');
            font-weight: 400;
          }
          @keyframes harness-pulse {
            from { transform: translateX(0); }
            to { transform: translateX(10px); }
          }
          #canvas {
            width: 200px;
            height: 120px;
            background: rgb(240, 240, 240);
          }
          #accent {
            width: 40px;
            height: 40px;
            background: rgb(20, 80, 160);
            animation: harness-pulse 2000ms linear infinite alternate;
          }
          #label { font: 15px 'Harness Local'; }
        `);
        return;
      }
      if (request.url === '/dm-sans.woff2') {
        response.writeHead(200, { 'content-type': 'font/woff2' });
        response.end(packagedFont);
        return;
      }
      if (request.url === '/mark.svg') {
        response.writeHead(200, { 'content-type': 'image/svg+xml' });
        response.end(
          '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#14936d"/></svg>',
        );
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html>
        <html><head><link rel="stylesheet" href="/styles.css"></head>
        <body><main id="canvas">
          <div id="accent"></div>
          <p id="label">Offline typography</p>
          <img id="local-icon" src="/mark.svg">
        </main>
        <img id="remote-asset" src="https://example.invalid/remote.png"></body></html>`);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error(
        'The onboarding visual test server did not bind a TCP port.',
      );
    }
    origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ headless: true });
    baselineRoot = await mkdtemp(
      path.join(os.tmpdir(), 'gantry-onboarding-visual-'),
    );
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    await new Promise<void>((resolve, reject) => {
      if (!server?.listening) return resolve();
      server.close((error) => (error ? reject(error) : resolve()));
    });
    if (baselineRoot) await rm(baselineRoot, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }, 30_000);

  it('renders stable PNGs, blocks remote assets, and requires opt-in for baseline updates', async () => {
    for (const theme of ONBOARDING_VISUAL_THEMES) {
      for (const motion of ONBOARDING_VISUAL_MOTIONS) {
        const matrixPage = await createOnboardingVisualPage(browser, origin, {
          viewport: ONBOARDING_VISUAL_VIEWPORTS.phone,
          theme,
          motion,
        });
        try {
          await matrixPage.page.goto(origin);
          const state = await matrixPage.page.evaluate(() => ({
            preferences: JSON.parse(
              localStorage.getItem('gantry.ui.preferences.v1') ?? 'null',
            ) as { theme: string; reduceMotion: boolean } | null,
            dark: matchMedia('(prefers-color-scheme: dark)').matches,
            reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
          }));
          expect(state.preferences?.theme).toBe(theme);
          expect(state.preferences?.reduceMotion).toBe(motion === 'saved');
          expect(state.dark).toBe(theme === 'dark');
          expect(state.reduced).toBe(motion === 'system');
        } finally {
          await matrixPage.context.close();
        }
      }
    }

    const visual = await createOnboardingVisualPage(browser, origin, {
      viewport: ONBOARDING_VISUAL_VIEWPORTS.phone,
      theme: 'light',
      motion: 'none',
    });
    try {
      await visual.page.goto(origin);
      await visual.page.waitForFunction(() => {
        const icon = document.querySelector<HTMLImageElement>('#local-icon');
        const remote =
          document.querySelector<HTMLImageElement>('#remote-asset');
        return icon?.naturalWidth === 8 && remote?.complete === true;
      });
      await visual.page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            const socket = new WebSocket('wss://example.invalid/stream');
            socket.addEventListener('close', () => resolve(), { once: true });
          }),
      );
      expect(visual.blockedRequests).toEqual([
        'https://example.invalid/remote.png',
        'wss://example.invalid/stream',
      ]);
      const caseDetails = {
        screen: 'harness-check',
        name: 'pulse-at-750ms',
        baselineRoot,
        animationTimeMs: 750,
      };
      await expect(
        assertOnboardingVisualBaseline(visual, caseDetails),
      ).rejects.toThrow('page requested external assets');
      await visual.page.locator('#remote-asset').evaluate((element) => {
        element.remove();
      });
      visual.blockedRequests.length = 0;
      expect(
        await visual.page
          .locator('#canvas')
          .evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe('rgb(240, 240, 240)');

      await expect(
        assertOnboardingVisualBaseline(visual, caseDetails),
      ).rejects.toThrow('Reviewed onboarding baseline is missing');
      expect(
        await visual.page
          .locator('#accent')
          .evaluate(
            (element) =>
              new DOMMatrixReadOnly(getComputedStyle(element).transform).m41,
          ),
      ).toBe(3.75);
      expect(
        await visual.page.evaluate(() =>
          document.fonts.check('15px "Harness Local"'),
        ),
      ).toBe(true);

      const previousUpdate = process.env.GANTRY_UPDATE_ONBOARDING_BASELINES;
      process.env.GANTRY_UPDATE_ONBOARDING_BASELINES = '1';
      try {
        await assertOnboardingVisualBaseline(visual, caseDetails);
      } finally {
        if (previousUpdate === undefined) {
          delete process.env.GANTRY_UPDATE_ONBOARDING_BASELINES;
        } else {
          process.env.GANTRY_UPDATE_ONBOARDING_BASELINES = previousUpdate;
        }
      }

      await assertOnboardingVisualBaseline(visual, caseDetails);
      await freezeOnboardingVisual(visual.page);
      expect(
        await visual.page
          .locator('#accent')
          .evaluate((element) => getComputedStyle(element).transform),
      ).toBe('none');
      await assertOnboardingVisualBaseline(visual, caseDetails);
      await visual.page.locator('#accent').evaluate((element) => {
        (element as HTMLElement).style.backgroundColor = 'rgb(200, 30, 40)';
      });
      await expect(
        assertOnboardingVisualBaseline(visual, caseDetails),
      ).rejects.toThrow('differs from its reviewed PNG baseline');
    } finally {
      await visual.context.close();
    }
  }, 30_000);
});
