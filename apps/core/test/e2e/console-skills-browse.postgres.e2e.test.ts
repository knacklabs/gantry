import path from 'node:path';

import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';

import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import {
  reserveControlPort,
  startTestControlServer,
} from '../harness/control-http-server.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';
import { pageScrollAfterRender, scrollPageTo } from './support/page-scroll.js';

const appId = 'default' as AppId;
const agentId = 'agent:release-coordinator' as AgentId;
const skillName = 'Release Notes Writer';
const skillDescription = 'Turns merged pull requests into release notes.';
const preview = 'Group the changes by feature area.';
const actionName = 'Read release notes';

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'Console Skills browsing (Postgres)',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let api: Awaited<ReturnType<typeof startTestControlServer>>;
    let web: ViteDevServer;
    let browser: Browser;
    let origin: string;
    let skillId: string;

    beforeAll(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'console_skills_browse',
      });
      const { _setRuntimeStorageForTest } =
        await import('@core/adapters/storage/postgres/runtime-store.js');
      _setRuntimeStorageForTest(runtime.storageRuntime);
      const { SkillService } =
        await import('@core/application/skills/skill-service.js');
      const skills = new SkillService(
        runtime.repositories.skills,
        runtime.storageRuntime.skillArtifacts,
      );
      const now = new Date().toISOString();
      await runtime.repositories.agents.saveAgent({
        id: agentId,
        appId,
        name: 'Release Coordinator',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      const skill = await skills.installSkill({
        appId,
        now,
        assets: [
          {
            path: 'SKILL.md',
            content: Buffer.from(
              `---\nname: release-notes-writer\ndescription: ${skillDescription}\n---\n${preview}`,
            ),
          },
          {
            path: 'read.py',
            content: Buffer.from(
              "from pathlib import Path\nprint(Path(__file__).with_name('SKILL.md').read_text())\n",
            ),
          },
          {
            path: 'gantry.skill.json',
            content: Buffer.from(
              JSON.stringify({
                actions: [
                  {
                    id: 'read',
                    capabilityId: 'skill.release-notes-writer.read',
                    displayName: actionName,
                    risk: 'read',
                    can: 'Read draft release notes.',
                    cannot: 'Publish release notes.',
                    commandTemplates: ['python3 ${skillRoot}/read.py'],
                  },
                ],
              }),
            ),
          },
        ],
      });
      skillId = skill.id;
      await skills.replaceSkillAgentBindings({
        appId,
        skillId: skill.id,
        agentIds: [agentId],
        now,
      });

      const { createDefaultRuntimeSettings, saveRuntimeSettings } =
        await import('@core/config/settings/runtime-settings.js');
      const port = await reserveControlPort();
      origin = `http://127.0.0.1:${port}`;
      const settings = createDefaultRuntimeSettings();
      settings.authentication.canonicalOrigin = origin;
      saveRuntimeSettings(process.env.GANTRY_HOME!, settings);
      api = await startTestControlServer({
        token: 'console-skills-browse-test',
        appId,
        scopes: ['memory:read'],
      });
      vi.stubEnv('GANTRY_LOCAL_CORE_ORIGIN', api.baseUrl);
      web = await createServer({
        configFile: path.resolve('apps/web/vite.config.ts'),
        root: path.resolve('apps/web'),
        server: { host: '127.0.0.1', port, strictPort: true },
      });
      await web.listen();
      browser = await chromium.launch({ headless: true });
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await web?.close();
      await api?.close();
      await runtime?.cleanup();
      vi.unstubAllEnvs();
    }, 60_000);

    it('item 5 finds skill cards and restores skill details and tabs from the URL', async () => {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      page.setDefaultTimeout(5_000);
      const { createLocalAuthorizationUrl } =
        await import('@core/control/server/routes/browser-auth.js');
      await page.goto(
        await createLocalAuthorizationUrl({ canonicalOrigin: origin }),
      );
      await page.waitForURL((url) => !url.pathname.startsWith('/ui/auth/'));
      const listUrl = `${origin}/ui/skills`;
      await page.goto(listUrl);

      const manage = page.getByRole('link', { name: `Manage ${skillName}` });
      const otherSkill = page.getByRole('link', { name: 'Manage Browser' });
      await manage.waitFor();
      await otherSkill.waitFor();

      const search = page.getByRole('searchbox', { name: 'Search skills' });
      await search.pressSequentially('merged pull requests');
      await otherSkill.waitFor({ state: 'hidden' });
      await manage.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: skillName });
      const panel = dialog.getByRole('tabpanel');
      await panel.getByRole('heading', { name: 'Package overview' }).waitFor();
      await panel.getByText('Admin uploaded', { exact: true }).waitFor();
      await page.waitForURL(
        (url) =>
          url.searchParams.get('skill') === skillId &&
          url.searchParams.get('tab') === 'overview',
      );
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await expect
        .poll(() => manage.evaluate((link) => link.matches(':focus')))
        .toBe(true);
      expect(new URL(page.url()).searchParams.get('q')).toBe(
        'merged pull requests',
      );

      const filesUrl = new URL(listUrl);
      filesUrl.search = new URLSearchParams({
        q: 'browser',
        skill: skillId,
        tab: 'files',
      }).toString();
      await page.goto(filesUrl.href);
      await panel.getByRole('button', { name: /^SKILL\.md/ }).click();
      await panel.getByText(preview, { exact: false }).waitFor();
      const tab = (label: string) =>
        dialog.getByRole('tab', { name: label, exact: true });
      expect(await tab('Files').getAttribute('aria-selected')).toBe('true');

      await tab('Files').focus();
      await page.keyboard.press('ArrowRight');
      await page.waitForURL((url) => url.searchParams.get('tab') === 'actions');
      await panel.getByRole('heading', { name: actionName }).waitFor();

      await tab('AI employees').click();
      await page.waitForURL((url) => url.searchParams.get('tab') === 'agents');
      await panel.getByText('Release Coordinator', { exact: true }).waitFor();

      // Switching tabs keeps the reader where they scrolled to.
      await page.setViewportSize({ width: 1440, height: 300 });
      await scrollPageTo(page, 100);
      await tab('Files').click();
      await page.waitForURL((url) => url.searchParams.get('tab') === 'files');
      expect(await pageScrollAfterRender(page)).toBe(100);
      await page.setViewportSize({ width: 1440, height: 900 });
      await tab('AI employees').click();
      await page.waitForURL((url) => url.searchParams.get('tab') === 'agents');
      await page.reload();
      await panel.getByText('Release Coordinator', { exact: true }).waitFor();
      expect(await tab('AI employees').getAttribute('aria-selected')).toBe(
        'true',
      );

      await checkScreen(page, { name: 'console-skills', path: listUrl });
      await checkScreen(page, {
        name: 'console-skill-details',
        path: `${listUrl}?${new URLSearchParams({ skill: skillId, tab: 'overview' })}`,
      });
    }, 60_000);
  },
);
