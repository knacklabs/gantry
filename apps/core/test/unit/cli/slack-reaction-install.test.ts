import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as prompts from '@clack/prompts';
import { runSlackStep } from '@core/cli/setup-flow-slack-step.js';
import { restoreDraft } from '@core/cli/setup-flow-state.js';
import {
  SLACK_FEATURE_BOT_SCOPES,
  SLACK_REQUIRED_BOT_SCOPES,
  slackInstallScopes,
} from '@core/cli/slack-install-scopes.js';

vi.mock('@clack/prompts', () => ({
  note: vi.fn(),
  password: vi.fn(async () => Symbol('cancel')),
  isCancel: (value: unknown) => typeof value === 'symbol',
}));

// Fix: slack-installs-do-not-request-permission
describe('Slack reaction installation', () => {
  it('shows optional reaction access in first-run setup before token entry', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gantry-slack-setup-'));
    try {
      const draft = restoreDraft(root, null);
      draft.primaryProvider = 'slack';
      await expect(runSlackStep(draft)).resolves.toEqual({ type: 'resume' });
      expect(prompts.note).toHaveBeenCalledWith(
        expect.stringMatching(/Optional bot scopes: [^\n]*reactions:write/),
        'Slack app setup',
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('requests reaction access and explains that it is optional', () => {
    expect(slackInstallScopes.text()).toContain('reactions:write');
    expect(slackInstallScopes.setupNote()).toMatch(
      /Optional bot scopes: [^\n]*reactions:write/,
    );
    expect(slackInstallScopes.setupNote()).toMatch(/reinstall the app/);
  });

  it('accepts messaging access without reactions and gives reauthorization advice', () => {
    const scopes = [
      ...SLACK_REQUIRED_BOT_SCOPES,
      ...SLACK_FEATURE_BOT_SCOPES.filter(
        (scope) => scope !== 'reactions:write',
      ),
    ].join(',');
    expect(
      slackInstallScopes.validateHeader(
        new Headers({ 'x-oauth-scopes': scopes }),
        { team_id: 'T1' },
      ),
    ).toBeUndefined();
    expect(slackInstallScopes.featureWarning(scopes)).toContain(
      'reactions:write',
    );
    expect(slackInstallScopes.featureWarning(scopes)).toContain('reinstall');
    expect(
      slackInstallScopes.featureWarning(`${scopes},reactions:write`),
    ).toBeUndefined();
  });
});
