import { describe, expect, it } from 'vitest';

import { PromptProfileService } from '@core/application/agents/prompt-profile-service.js';

describe('prompt-profile-service', () => {
  it('compiles a custom role snapshot without replacing protected runtime guidance', async () => {
    const prompt = await new PromptProfileService().compileSystemPrompt({
      agentFolder: 'custom-role',
      roleSnapshot: {
        displayName: 'Concise writer',
        prompt: 'Write concise release notes.',
      },
    });

    expect(prompt).toContain('Write concise release notes.');
    expect(prompt).toContain('# Gantry Runtime Rules');
    expect(prompt).toContain('# Operating guidance');
  });

  it('compiled full-access prompt instructs declaring job tool requirements', async () => {
    const prompt = await new PromptProfileService().compileSystemPrompt({
      agentFolder: 'job-creator',
      accessPreset: 'full',
    });

    expect(prompt).toContain(
      'When creating a scheduled job, declare every tool the task will need in scheduler_upsert_job access_requirements at creation. Prefer reviewed semantic-capability IDs',
    );
  });

  it('system prompt tells the agent to give chat users only a neutral line on access gaps', async () => {
    const prompt = await new PromptProfileService().compileSystemPrompt({
      agentFolder: 'gap-agent',
      accessPreset: 'full',
    });

    expect(prompt).toContain(
      'Never tell the chat user to ask an admin, approver or owner, or to change setup or settings.',
    );
    expect(prompt).toContain(
      'tell the user only that you cannot do that yet and the team has been told',
    );
  });
});
