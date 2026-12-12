import { describe, expect, it, vi } from 'vitest';
import { GantryModelGatewayBroker } from '@core/adapters/llm/anthropic-claude-agent/gantry-model-gateway.js';
import { buildRunnerModel } from '@core/adapters/llm/deepagents-langchain/runner/model-factory.js';
import { resolveModelSelectionForWorkload } from '@core/shared/model-catalog.js';
import { OnboardingModelService } from '@core/application/onboarding/model-validation.js';
import { preflightModelProvider } from '@core/adapters/llm/model-provider-preflight.js';
import type { AppId } from '@core/domain/app/app.js';
import type { ModelCredential } from '@core/domain/model-credentials/model-credentials.js';
import type { ModelCredentialRepository } from '@core/domain/ports/repositories.js';

const noSetup = {
  getByAppId: async () => null,
  updateChoices: async () => null,
};

const appId = 'app' as AppId;
const choice = {
  providerId: 'anthropic',
  authMode: 'api_key',
  modelAlias: 'sonnet',
  agentHarness: 'auto',
};

function fixture(initial: ModelCredential | null = null) {
  let stored = initial;
  const repository: ModelCredentialRepository = {
    getModelCredential: async () => stored,
    listModelCredentials: async () => (stored ? [stored] : []),
    upsertModelCredential: async (input) => {
      stored = {
        ...input,
        id: 'credential' as ModelCredential['id'],
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      };
      const { payload: _payload, ...metadata } = stored;
      return metadata;
    },
    disableModelCredential: async () => null,
    deleteModelCredential: async () => null,
  };
  const service = new OnboardingModelService(
    repository,
    (input) =>
      preflightModelProvider({
        ...input,
        runtimeHome: '',
        settings: { credentialBroker: { mode: 'gantry' } },
      }),
    noSetup,
  );
  return { service, repository };
}

describe('onboarding model configuration check', () => {
  it('unlocks aliases only after the main preflight passes and returns no secret', async () => {
    const { service, repository } = fixture();
    expect(
      await service.check({ appId, choice, credentialWritesAllowed: true }),
    ).toMatchObject({ status: 'fail', aliases: [] });
    const checked = await service.check({
      appId,
      choice,
      credentialWritesAllowed: true,
      credentialPayload: { apiKey: 'candidate-secret' },
    });
    expect(checked).toMatchObject({
      status: 'pass',
      aliases: expect.arrayContaining(['sonnet']),
    });
    expect(JSON.stringify(checked)).not.toContain('candidate-secret');
    expect(
      await repository.getModelCredential({ appId, providerId: 'anthropic' }),
    ).toMatchObject({ payload: { apiKey: 'candidate-secret' } });
    const writes = vi.spyOn(repository, 'upsertModelCredential');
    expect(
      await service.check({
        appId,
        choice,
        credentialWritesAllowed: true,
        credentialPayload: { apiKey: 'candidate-secret' },
      }),
    ).toEqual(checked);
    expect(writes).not.toHaveBeenCalled();
    const again = await service.check({
      appId,
      choice,
      credentialWritesAllowed: false,
    });
    expect(again).toEqual(checked);
  });

  it('keeps the prior healthy credential when the main preflight fails', async () => {
    const { service, repository } = fixture();
    await service.check({
      appId,
      choice,
      credentialWritesAllowed: true,
      credentialPayload: { apiKey: 'healthy-secret' },
    });
    const before = await repository.getModelCredential({
      appId,
      providerId: 'anthropic',
    });
    if (!before) throw new Error('The healthy credential must be stored');
    for (const stored of [
      null,
      { ...before, status: 'disabled' as const },
      { ...before, authMode: 'claude_code_oauth' },
    ]) {
      const blocked = fixture(stored);
      const writes = vi.spyOn(blocked.repository, 'upsertModelCredential');
      expect(
        await blocked.service.check({
          appId,
          choice,
          credentialWritesAllowed: false,
        }),
      ).toMatchObject({ status: 'deployment-deferred', aliases: [] });
      expect(writes).not.toHaveBeenCalled();
      expect(
        await blocked.repository.getModelCredential({
          appId,
          providerId: 'anthropic',
        }),
      ).toEqual(stored);
    }
    const failing = new OnboardingModelService(
      repository,
      (input) =>
        preflightModelProvider({
          ...input,
          runtimeHome: '',
          settings: { credentialBroker: { mode: 'none' } },
        }),
      noSetup,
    );
    expect(
      await failing.check({ appId, choice, credentialWritesAllowed: false }),
    ).toMatchObject({ status: 'fail', aliases: [] });
    expect(
      await failing.check({
        appId,
        choice,
        credentialWritesAllowed: true,
        credentialPayload: { apiKey: 'replacement-secret' },
      }),
    ).toMatchObject({ status: 'fail', aliases: [] });
    expect(
      await repository.getModelCredential({ appId, providerId: 'anthropic' }),
    ).toEqual(before);
    expect(
      await failing.check({
        appId,
        choice,
        credentialWritesAllowed: false,
        credentialPayload: { apiKey: 'replacement-secret' },
      }),
    ).toMatchObject({ status: 'deployment-deferred', aliases: [] });
    expect(
      await repository.getModelCredential({ appId, providerId: 'anthropic' }),
    ).toEqual(before);
  });
});

describe('checked Bedrock model runtime', () => {
  it('finishes a streamed tool call and surfaces an upstream error through the current gateway', async () => {
    const { service, repository } = fixture();
    const checked = await service.check({
      appId,
      credentialWritesAllowed: true,
      choice: {
        providerId: 'bedrock',
        authMode: 'bedrock_api_key',
        modelAlias: 'bedrock-oss',
        agentHarness: 'auto',
      },
      credentialPayload: { region: 'us-east-1', apiKey: 'bedrock-secret' },
    });
    expect(checked.status).toBe('pass');
    const selection = resolveModelSelectionForWorkload('bedrock-oss', 'chat');
    if (!selection.ok) throw new Error('Bedrock model must resolve');
    const broker = new GantryModelGatewayBroker(repository);
    const realFetch = globalThis.fetch;
    let rejectUpstream = false;
    const requests: Record<string, unknown>[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url, init) => {
        const parsed = new URL(url instanceof Request ? url.url : String(url));
        if (parsed.hostname === '127.0.0.1') return realFetch(url, init);
        expect(parsed.href).toBe(
          'https://bedrock-mantle.us-east-1.api.aws/v1/chat/completions',
        );
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        if (rejectUpstream)
          return new Response(
            JSON.stringify({
              error: {
                message: 'Unsupported parameter: tool_choice',
                type: 'invalid_request_error',
              },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          );
        const frames = [
          {
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_echo',
                      type: 'function',
                      function: { name: 'echo', arguments: '{"value":"ok"}' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
        ]
          .map(
            (frame) =>
              'data: ' +
              JSON.stringify({
                id: 'chatcmpl-check',
                object: 'chat.completion.chunk',
                created: 1,
                model: selection.runnerModel,
                ...frame,
              }) +
              '\n\n',
          )
          .join('');
        return new Response(frames + 'data: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        });
      });
    try {
      const injection = await broker.getInjection({
        binding: {
          profile: 'gantry',
          purpose: 'model_runtime',
          appId,
          modelRouteId: 'bedrock',
        },
      });
      const runner = await buildRunnerModel({
        provider: 'bedrock',
        modelId: selection.runnerModel,
        gatewayBaseUrl: injection.env.OPENAI_BASE_URL!,
        gatewayToken: injection.env.OPENAI_API_KEY!,
      });
      const model = runner.model.bindTools!(
        [
          {
            name: 'echo',
            description: 'Echo a value',
            schema: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value'],
            },
          },
        ],
        { tool_choice: 'auto' },
      );
      const chunks = [];
      for await (const chunk of await model.stream('Call echo with ok.'))
        chunks.push(chunk);
      expect(chunks.flatMap((chunk) => chunk.tool_calls ?? [])).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'echo', args: { value: 'ok' } }),
        ]),
      );
      expect(requests[0]).toMatchObject({
        model: selection.runnerModel,
        stream: true,
        tool_choice: 'auto',
      });
      rejectUpstream = true;
      await expect(
        (async () => {
          for await (const _chunk of await model.stream('Call echo with ok.')) {
            /* drain the provider stream */
          }
        })(),
      ).rejects.toThrow('Unsupported parameter: tool_choice');
    } finally {
      fetchSpy.mockRestore();
      await broker.close();
    }
  });
});
