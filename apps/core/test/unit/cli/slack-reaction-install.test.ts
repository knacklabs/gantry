import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as prompts from '@clack/prompts';
import { runSlackStep } from '@core/cli/setup-flow-slack-step.js';
import { restoreDraft } from '@core/cli/setup-flow-state.js';
import {
  SLACK_ASSISTANT_BOT_SCOPES,
  SLACK_FEATURE_BOT_SCOPES,
  SLACK_PEOPLE_BOT_SCOPES,
  SLACK_REQUIRED_BOT_SCOPES,
  slackInstallScopes,
} from '@core/cli/slack-install-scopes.js';

vi.mock('@clack/prompts', () => ({
  note: vi.fn(),
  password: vi.fn(async () => Symbol('cancel')),
  isCancel: (value: unknown) => typeof value === 'symbol',
}));

// Fix: slack-installs-do-not-request-permission
describe('Slack optional permissions', () => {
  it('shows optional reaction access in first-run setup before token entry', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gantry-slack-setup-'));
    try {
      const draft = restoreDraft(root, null);
      draft.primaryProvider = 'slack';
      await expect(runSlackStep(draft)).resolves.toEqual({ type: 'resume' });
      expect(prompts.note).toHaveBeenCalledWith(
        expect.stringMatching(
          /Optional bot scopes: [^\n]*reactions:write[^\n]*users:read/,
        ),
        'Slack app setup',
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('requests reaction access and explains that it is optional', () => {
    expect(slackInstallScopes.text()).toContain('reactions:write');
    expect(slackInstallScopes.text()).toContain('users:read');
    expect(slackInstallScopes.setupNote()).toMatch(
      /Optional bot scopes: [^\n]*reactions:write[^\n]*users:read/,
    );
    expect(slackInstallScopes.setupNote()).toMatch(/reinstall the app/);
  });

  it('keeps existing installs working when optional permissions are missing', () => {
    const scopesWithPeople = [
      ...SLACK_REQUIRED_BOT_SCOPES,
      ...SLACK_FEATURE_BOT_SCOPES.filter(
        (scope) => scope !== 'reactions:write',
      ),
      ...SLACK_PEOPLE_BOT_SCOPES,
      ...SLACK_ASSISTANT_BOT_SCOPES,
    ].join(',');
    expect(
      slackInstallScopes.validateHeader(
        new Headers({ 'x-oauth-scopes': scopesWithPeople }),
        { team_id: 'T1' },
      ),
    ).toBeUndefined();
    expect(slackInstallScopes.featureWarning(scopesWithPeople)).toContain(
      'reactions:write',
    );
    expect(slackInstallScopes.featureWarning(scopesWithPeople)).toContain(
      'reinstall',
    );
    expect(
      slackInstallScopes.featureWarning(`${scopesWithPeople},reactions:write`),
    ).toBeUndefined();
  });
});
