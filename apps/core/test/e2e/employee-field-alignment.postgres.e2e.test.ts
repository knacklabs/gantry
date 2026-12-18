import type { Locator } from 'playwright-core';
import { expect, it } from 'vitest';
import { checkScreen } from '../../../../.forge/design/render-check.mjs';
import type { AgentId } from '@core/domain/agent/agent.js';
import type { AppId } from '@core/domain/app/app.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';
import { withSignedInConsole } from '../harness/signed-in-console.js';

function verticalBounds(control: Locator) {
  return control.evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return { top, bottom };
  });
}

// reason: The duplicate name check requires the real employee repository.
it.skipIf(!hasPostgresIntegrationDatabase)(
  'keeps Model aligned with the employee name when a save error appears',
  async () => {
    await withSignedInConsole(async ({ page, runtime, origin }) => {
      const now = new Date().toISOString();
      const existingName = 'Customer research';
      await runtime.repositories.agents.saveAgent({
        id: 'agent:research' as AgentId,
        appId: 'default' as AppId,
        name: existingName,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      const path = origin + '/ui/agents/new';
      await page.goto(path);
      const name = page.getByRole('textbox', { name: 'AI employee name' });
      const model = page.getByRole('combobox', { name: 'Model' });
      await name.fill(existingName);
      await name.press('Tab');
      expect(await model.evaluate((el) => el.matches(':focus'))).toBe(true);
      await page
        .getByRole('button', { name: /Built-in Gantry role/ })
        .first()
        .click();
      await page.getByRole('button', { name: 'Continue & save' }).click();
      await page.getByText('The AI employee could not be created.').waitFor();
      expect(await verticalBounds(model)).toEqual(await verticalBounds(name));
      await checkScreen(page, { name: 'console-new-employee', path });
    });
  },
  60000,
);
