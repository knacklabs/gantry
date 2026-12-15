import { randomBytes } from 'node:crypto';
import path from 'node:path';

import {
  chromium,
  type Browser,
  type Page,
  type Cookie,
  type Locator,
} from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  assertOnboardingVisualBaseline,
  createOnboardingVisualPage,
  ONBOARDING_VISUAL_MOTIONS,
  ONBOARDING_VISUAL_THEMES,
  ONBOARDING_VISUAL_VIEWPORTS,
} from './support/onboarding-visual.js';

// Chromium rasterizes the same fonts differently on macOS and the nightly Linux runner.
const isVisualBaselinePlatform =
  process.platform === 'linux' && process.arch === 'x64';

async function expectFullyInView(locator: Locator) {
  const visibleRatio = await locator.evaluate(
    (element) =>
      new Promise<number>((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          resolve(entry.intersectionRatio);
        });
        observer.observe(element);
      }),
  );
  expect(visibleRatio).toBe(1);
}

async function expectReadableText(locator: Locator) {
  const ratio = await locator.evaluate((element) => {
    const luminance = (color: string) => {
      const channels = color
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map(Number)
        .map((value) => {
          const channel = value / 255;
          return channel <= 0.04045
            ? channel / 12.92
            : ((channel + 0.055) / 1.055) ** 2.4;
        });
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    let ancestor: Element | null = element;
    while (ancestor) {
      const background = getComputedStyle(ancestor).backgroundColor;
      if (background !== 'transparent' && !background.endsWith(', 0)')) {
        const values = [
          luminance(getComputedStyle(element).color),
          luminance(background),
        ];
        return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
      }
      ancestor = ancestor.parentElement;
    }
    throw new Error('Expected a painted background for contrast.');
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
}

// Owner boundary: real browser forms, authenticated API and Postgres. Local
// credential preflight makes no upstream model call, so nothing is faked.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'first employee setup (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let origin: string;
    let sessionCookies: Cookie[] | undefined;

    beforeEach(async () => {
      sessionCookies = undefined;
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      vi.stubEnv('SECRET_ENCRYPTION_KEYRING_JSON', '');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'step_one',
      });
      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const { createDefaultRuntimeSettings, saveRuntimeSettings } =
        await import('@core/config/settings/runtime-settings.js');
      const port = await reserveControlPort();
      origin = `http://127.0.0.1:${port}`;
      const settings = createDefaultRuntimeSettings();
      settings.authentication.canonicalOrigin = origin;
      saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
      api = await startTestControlServer({
        token: 'step-one-test',
        appId: 'default',
        scopes: ['memory:read'],
      });
      vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
      web = await createServer({
        configFile: path.resolve('apps/web/vite.config.ts'),
        root: path.resolve('apps/web'),
        server: { host: '127.0.0.1', port, strictPort: true },
      });
      await web.listen();
      browser = await chromium.launch({
        headless: true,
        // Repaint full tiles so prior focus/scroll damage cannot change edge pixels.
        args: ['--disable-partial-raster'],
      });
    }, 60_000);

    afterEach(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    async function signIn(page: Page) {
      page.setDefaultTimeout(10_000);
      if (sessionCookies) await page.context().addCookies(sessionCookies);
      else {
        const { createLocalAuthorizationUrl } =
          await import('@core/control/server/routes/browser-auth.js');
        await page.goto(
          await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
        );
        await page.waitForURL(`${origin}/ui`);
        sessionCookies = await page.context().cookies();
      }
      await page.goto(`${origin}/ui/onboarding`);
    }

    async function enterIdentity(page: Page) {
      await page.getByLabel('Employee name', { exact: true }).fill('Alex');
      await page
        .getByLabel('Job title', { exact: true })
        .fill('Support specialist');
      await page
        .getByRole('button', { name: 'Hire your first employee' })
        .click();
      await page
        .getByRole('heading', { name: 'Create Employee', exact: true })
        .waitFor();
    }

    it('matches the splash and model contract in every viewport, theme and motion preference', async ({
      skip,
    }) => {
      skip(!isVisualBaselinePlatform, 'Pixel baselines use Ubuntu x86-64.');
      for (const viewport of Object.values(ONBOARDING_VISUAL_VIEWPORTS)) {
        for (const theme of ONBOARDING_VISUAL_THEMES) {
          for (const motion of ONBOARDING_VISUAL_MOTIONS) {
            const visual = await createOnboardingVisualPage(browser, origin, {
              viewport,
              theme,
              motion,
            });
            try {
              await signIn(visual.page);
              await visual.page
                .getByLabel('Employee name', { exact: true })
                .waitFor();
              const splashAnimations = await visual.page.evaluate(
                () => document.getAnimations().length,
              );
              expect(splashAnimations > 0).toBe(motion === 'none');
              await assertOnboardingVisualBaseline(visual, {
                screen: 'splash',
                name: 'identity',
              });
              await enterIdentity(visual.page);
              await visual.page
                .getByRole('button', { name: 'Anthropic', exact: true })
                .waitFor();
              await assertOnboardingVisualBaseline(visual, {
                screen: 'model',
                name: 'locked',
              });
              expect(
                await visual.page.evaluate(
                  () => document.documentElement.scrollWidth <= innerWidth,
                ),
              ).toBe(true);
            } finally {
              await visual.context.close();
            }
          }
        }
      }
    }, 240_000);

    it('captures keyboard focus, inline errors, provider selection and validated model states', async ({
      skip,
    }) => {
      skip(!isVisualBaselinePlatform, 'Pixel baselines use Ubuntu x86-64.');
      for (const viewport of [
        ONBOARDING_VISUAL_VIEWPORTS.desktop,
        ONBOARDING_VISUAL_VIEWPORTS.phone,
      ]) {
        for (const theme of ONBOARDING_VISUAL_THEMES) {
          const visual = await createOnboardingVisualPage(browser, origin, {
            viewport,
            theme,
            motion: 'none',
          });
          const page = visual.page;
          try {
            await signIn(page);
            const name = page.getByLabel('Employee name', { exact: true });
            await name.focus();
            expect(
              await name.evaluate(
                (element) => element === document.activeElement,
              ),
            ).toBe(true);
            expect(
              await name.evaluate(
                (element) => getComputedStyle(element).boxShadow,
              ),
            ).not.toBe('none');
            await expectReadableText(page.locator('.splash-content > p'));
            await expectReadableText(
              page.getByRole('button', { name: 'Hire your first employee' }),
            );
            await assertOnboardingVisualBaseline(visual, {
              screen: 'splash',
              name: 'name-focus',
              animationTimeMs: 150,
            });
            // Capture pointer feedback independently of the preceding input focus.
            await page.reload();
            await page
              .getByRole('button', { name: 'Hire your first employee' })
              .hover();
            await assertOnboardingVisualBaseline(visual, {
              screen: 'splash',
              name: 'cta-hover',
              animationTimeMs: 4000,
            });
            await page.mouse.down();
            await assertOnboardingVisualBaseline(visual, {
              screen: 'splash',
              name: 'cta-press',
              animationTimeMs: 4000,
            });
            await page.mouse.up();
            await page
              .getByText('Enter an employee name.', { exact: true })
              .waitFor();
            await assertOnboardingVisualBaseline(visual, {
              screen: 'splash',
              name: 'inline-errors',
            });
            await enterIdentity(page);
            await page
              .getByRole('button', { name: 'Amazon Bedrock', exact: true })
              .click();
            await page
              .getByRole('combobox', {
                name: 'Authentication method',
                exact: true,
              })
              .click();
            await page
              .getByRole('option', { name: 'Bedrock API key', exact: true })
              .click();
            await page
              .getByLabel('AWS region', { exact: true })
              .fill('invalid-region');
            await page
              .getByLabel('Bedrock API key', { exact: true })
              .fill('invalid-configuration-test');
            await page
              .getByRole('button', {
                name: 'Validate configuration',
                exact: true,
              })
              .click();
            await page
              .getByRole('alert')
              .filter({ hasText: 'configuration' })
              .waitFor();
            await assertOnboardingVisualBaseline(visual, {
              screen: 'model',
              name: 'validation-failed',
            });
            await page
              .getByRole('button', { name: 'Anthropic', exact: true })
              .click();
            await page
              .getByRole('combobox', {
                name: 'Authentication method',
                exact: true,
              })
              .click();
            await page
              .getByRole('option', { name: 'API key', exact: true })
              .click();
            await page
              .getByLabel('Anthropic key', { exact: true })
              .fill('sk-ant-visual-configuration-test');
            await page
              .getByRole('button', {
                name: 'Validate configuration',
                exact: true,
              })
              .click();
            await page
              .getByText('Configuration validated', { exact: true })
              .waitFor();
            await page
              .getByRole('combobox', { name: 'Model', exact: true })
              .click();
            await page
              .getByRole('option', { name: 'sonnet', exact: true })
              .click();
            await expectReadableText(
              page.getByText('Configuration validated', { exact: true }),
            );
            await assertOnboardingVisualBaseline(visual, {
              screen: 'model',
              name: 'validated',
            });
            await page
              .getByRole('button', { name: 'Amazon Bedrock', exact: true })
              .click();
            expect(
              await page
                .getByRole('combobox', { name: 'Model', exact: true })
                .isDisabled(),
            ).toBe(true);
            expect(
              await page
                .getByRole('button', {
                  name: 'Create employee and continue',
                  exact: true,
                })
                .isDisabled(),
            ).toBe(true);
          } finally {
            await visual.context.close();
          }
        }
      }
    }, 120_000);

    it('shows selected provider keyboard focus and the complete desktop validation error', async ({
      skip,
    }) => {
      skip(!isVisualBaselinePlatform, 'Pixel baselines use Ubuntu x86-64.');
      for (const viewport of [
        ONBOARDING_VISUAL_VIEWPORTS.desktop,
        ONBOARDING_VISUAL_VIEWPORTS.phone,
      ]) {
        for (const theme of ONBOARDING_VISUAL_THEMES) {
          const visual = await createOnboardingVisualPage(browser, origin, {
            viewport,
            theme,
            motion: 'none',
          });
          const page = visual.page;
          try {
            await signIn(page);
            await enterIdentity(page);
            const selectedProvider = page.getByRole('button', {
              name: 'Anthropic',
              exact: true,
            });
            await page
              .getByLabel('What should it handle?', { exact: true })
              .focus();
            await page.keyboard.press('Tab');
            expect(
              await selectedProvider.evaluate(
                (element) => element === document.activeElement,
              ),
            ).toBe(true);
            const focus = await selectedProvider.evaluate((element) => {
              const style = getComputedStyle(element);
              return {
                style: style.outlineStyle,
                width: parseFloat(style.outlineWidth),
                offset: parseFloat(style.outlineOffset),
              };
            });
            expect(focus.style).not.toBe('none');
            expect(focus.width).toBeGreaterThanOrEqual(2);
            expect(focus.offset).toBeGreaterThanOrEqual(2);
            const providers = page.getByRole('group', {
              name: 'Model provider',
            });
            await expectFullyInView(providers);
            await expectReadableText(selectedProvider);
            await assertOnboardingVisualBaseline(visual, {
              screen: 'model',
              name: 'selected-provider-focus',
              locator: providers,
            });
            if (viewport !== ONBOARDING_VISUAL_VIEWPORTS.desktop) continue;
            await page
              .getByRole('button', { name: 'Amazon Bedrock', exact: true })
              .click();
            await page
              .getByRole('combobox', {
                name: 'Authentication method',
                exact: true,
              })
              .click();
            await page
              .getByRole('option', { name: 'Bedrock API key', exact: true })
              .click();
            await page
              .getByLabel('AWS region', { exact: true })
              .fill('invalid-region');
            await page
              .getByLabel('Bedrock API key', { exact: true })
              .fill('invalid-configuration-test');
            await page
              .getByRole('button', {
                name: 'Validate configuration',
                exact: true,
              })
              .click();
            const failure = page
              .getByRole('alert')
              .filter({ hasText: 'configuration' });
            await failure.waitFor();
            await failure.scrollIntoViewIfNeeded();
            await expectFullyInView(failure);
            await expectReadableText(failure);
            await assertOnboardingVisualBaseline(visual, {
              screen: 'model',
              name: 'validation-failed-in-view',
              locator: failure,
            });
          } finally {
            await visual.context.close();
          }
        }
      }
    }, 120_000);

    it('creates the first employee with a checked model through the screens and resumes after reload', async () => {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await signIn(page);
        await enterIdentity(page);
        await checkScreen(page, {
          name: 'onboarding-model',
          path: `${origin}/ui/onboarding`,
        });
        await page
          .getByRole('heading', { name: 'Create Employee', exact: true })
          .waitFor();
        expect(
          await page
            .getByRole('combobox', { name: 'Model', exact: true })
            .isDisabled(),
        ).toBe(true);
        await page
          .getByLabel('What should it handle?', { exact: true })
          .fill('Help the team answer support questions.');
        await page
          .getByRole('combobox', { name: 'Authentication method', exact: true })
          .click();
        await page
          .getByRole('option', { name: 'API key', exact: true })
          .click();
        await page
          .getByRole('button', { name: 'Validate configuration', exact: true })
          .click();
        await page
          .getByRole('alert')
          .filter({ hasText: 'configuration' })
          .waitFor();
        expect(await page.getByRole('alert').textContent()).toContain(
          'try again',
        );
        const key = page.getByLabel('Anthropic key', { exact: true });
        await key.fill('sk-ant-step-one-browser-test');
        const validate = page.getByRole('button', {
          name: 'Validate configuration',
          exact: true,
        });
        await validate.focus();
        await page.keyboard.press('Enter');
        await page
          .getByText('Configuration validated', { exact: true })
          .waitFor();
        expect(await key.inputValue()).toBe('');
        expect(
          await page
            .getByRole('combobox', { name: 'Model', exact: true })
            .isDisabled(),
        ).toBe(false);
        await page
          .getByRole('combobox', { name: 'Model', exact: true })
          .click();
        await page.getByRole('option', { name: 'sonnet', exact: true }).click();
        expect(await page.locator('body').textContent()).not.toContain(
          'sk-ant-step-one-browser-test',
        );
        expect(
          await page.evaluate(() =>
            JSON.stringify({
              local: { ...localStorage },
              session: { ...sessionStorage },
            }),
          ),
        ).not.toContain('sk-ant-step-one-browser-test');
        const save = page.getByRole('button', {
          name: 'Create employee and continue',
          exact: true,
        });
        const csrf = (await context.cookies()).filter(
          (cookie) => cookie.name === 'gantry_csrf',
        );
        await context.clearCookies({ name: 'gantry_csrf' });
        await save.click();
        const blocked = page.getByRole('alert');
        expect(await blocked.textContent()).toBe(
          'This request could not be verified. Reload the page, then try again.',
        );
        await expectReadableText(blocked);
        expect(
          await page
            .locator('[data-sonner-toast]')
            .filter({ hasText: await blocked.innerText() })
            .isVisible(),
        ).toBe(false);
        await context.addCookies(csrf);
        await save.click();
        await page
          .getByRole('heading', {
            name: 'Give Alex a place to work',
            exact: true,
          })
          .waitFor();
        await page.reload();
        await page
          .getByRole('heading', {
            name: 'Give Alex a place to work',
            exact: true,
          })
          .waitFor();
        const status = await page.request.get(
          `${origin}/ui/api/onboarding/status`,
        );
        const saved = await status.json();
        expect(saved.agent).toMatchObject({
          name: 'Alex',
          jobTitle: 'Support specialist',
          rolePrompt: 'Help the team answer support questions.',
          providerId: 'anthropic',
        });
        expect(saved.step).toBe('workspace');
        const setupId = saved.setup.id;
        await page.getByRole('button', { name: /Create Employee/ }).click();
        await page
          .getByRole('heading', { name: 'Create Employee', exact: true })
          .waitFor();
        expect(
          await page.getByLabel('Anthropic key', { exact: true }).inputValue(),
        ).toBe('');
        const selectedProvider = page.getByRole('button', {
          name: 'Anthropic',
          exact: true,
        });
        await selectedProvider.click();
        expect(
          await page
            .getByRole('combobox', {
              name: 'Authentication method',
              exact: true,
            })
            .textContent(),
        ).toContain('API key');
        await page
          .getByRole('button', { name: 'Validate configuration', exact: true })
          .click();
        await page
          .getByText('Configuration validated', { exact: true })
          .waitFor();
        await selectedProvider.click();
        expect(
          await page
            .getByText('Configuration validated', { exact: true })
            .isVisible(),
        ).toBe(true);
        await page
          .getByRole('button', { name: 'Continue to workspace', exact: true })
          .click();
        await page
          .getByRole('heading', {
            name: 'Give Alex a place to work',
            exact: true,
          })
          .waitFor();
        await page.reload();
        await page
          .getByRole('heading', {
            name: 'Give Alex a place to work',
            exact: true,
          })
          .waitFor();
        expect(
          (
            await (
              await page.request.get(`${origin}/ui/api/onboarding/status`)
            ).json()
          ).setup.id,
        ).toBe(setupId);
      } finally {
        await context.close();
      }
    }, 60_000);
  },
);
