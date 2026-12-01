import { describe, expect, it } from 'vitest';
import { resolveOnboardingModelChoice } from '@core/application/onboarding/model-choice.js';
import { DEFAULT_AGENT_ENGINE } from '@core/shared/agent-engine.js';

const choice = {
  providerId: 'anthropic',
  authMode: 'api_key',
  modelAlias: 'sonnet',
  agentHarness: 'auto',
};

describe('onboarding model choices', () => {
  it('accepts only supported harness values and compatible models', () => {
    for (const agentHarness of ['auto', DEFAULT_AGENT_ENGINE]) {
      expect(
        resolveOnboardingModelChoice({ ...choice, agentHarness }),
      ).toMatchObject({
        ...choice,
        agentHarness,
      });
    }
    expect(
      resolveOnboardingModelChoice({
        providerId: 'bedrock',
        authMode: 'bedrock_api_key',
        modelAlias: 'bedrock-oss',
        agentHarness: 'deepagents',
      }),
    ).toMatchObject({ providerId: 'bedrock', modelAlias: 'bedrock-oss' });
    for (const patch of [
      { agentHarness: '' },
      { agentHarness: 'unsupported' },
      { agentHarness: null },
      { agentHarness: 'deepagents' },
      { modelAlias: 'unknown' },
      { modelAlias: 'bedrock-oss' },
      { providerId: 'unknown' },
      { authMode: undefined },
      { authMode: 'unknown' },
    ]) {
      expect(() =>
        resolveOnboardingModelChoice({ ...choice, ...patch }),
      ).toThrow(
        'Choose a supported model, authentication method and compatible harness.',
      );
    }
  });

  it('fingerprints every model choice without including extra request fields', () => {
    const original = resolveOnboardingModelChoice(choice);
    expect(
      resolveOnboardingModelChoice({ ...choice, modelAlias: ' SONNET ' })
        .fingerprint,
    ).toBe(original.fingerprint);
    for (const patch of [
      { modelAlias: 'opus' },
      { authMode: 'claude_code_oauth' },
      { agentHarness: DEFAULT_AGENT_ENGINE },
    ]) {
      expect(
        resolveOnboardingModelChoice({ ...choice, ...patch }).fingerprint,
      ).not.toBe(original.fingerprint);
    }
  });
});
