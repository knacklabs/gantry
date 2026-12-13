import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { ensureDeepAgentsCheckpointSchema } from '@core/adapters/llm/deepagents-langchain/checkpoint-setup.js';
import {
  defineSteeringConformance,
  type SteeringAdapterHarness,
} from '@core/runner/steering-conformance.js';
import type { RunnerOutputFrame } from '@core/runner/runner-frame.js';
import { InMemoryInlineRunnerControlPort } from '@core/runtime/agent-inline.js';
import {
  writeCloseFile,
  writeContinuationFile,
} from '@core/runtime/continuation-input.js';

const databaseUrl = process.env.GANTRY_TEST_DATABASE_URL;
// Both entry points persist interactive graph state in a disposable Postgres schema.
for (const lane of ['runner', 'inline'] as const) {
  defineSteeringConformance(
    'DeepAgents steering through the ' + lane,
    // reason: interactive graph checkpoints require a disposable Postgres database.
    { describe: databaseUrl ? describe : describe.skip, it },
    () => harness(lane),
  );
}

async function harness(
  lane: 'runner' | 'inline',
): Promise<SteeringAdapterHarness> {
  // The process entry point starts once on import.
  vi.resetModules();
  const schema = 'steering_' + randomUUID().replaceAll('-', '');
  const checkpoint = { databaseUrl: databaseUrl!, schema };
  await ensureDeepAgentsCheckpointSchema(checkpoint);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steering-'));
  const port = new InMemoryInlineRunnerControlPort();
  const frames: RunnerOutputFrame[] = [];
  const modelInputs: string[] = [];
  const tools = [0, 1].map(() => ({
    started: false,
    finished: false,
    release: Promise.withResolvers<void>(),
  }));
  const first = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const crash = Promise.withResolvers<void>();
  let ended = false;
  const done = () => {
    ended = true;
  };
  const waitForEnd = () => vi.waitUntil(() => ended, { timeout: 8000 });
  let hold = false;
  let count = 0;
  let text = '';
  let sequence = 0;
  let failure: unknown;
  const wait = async (condition: () => boolean) => {
    await vi.waitUntil(
      () => {
        if (failure) throw failure;
        return condition();
      },
      { timeout: 8000 },
    );
  };
  const read = async ({ index }: { index: number }) => {
    const task = tools[index];
    task.started = true;
    await task.release.promise;
    task.finished = true;
    return 'file ' + index;
  };
  const definition = {
    name: 'inspect_file',
    description: 'Read a file.',
    schema: z.object({ index: z.number() }),
  };
  const { SteeringInbox } = await import('@core/runner/steering-inbox.js');
  // Observe unread input returned to the caller, including an interrupted step.
  const closed = vi.spyOn(SteeringInbox.prototype, 'close');
  const sdk = '@langchain' + '/core/';
  const { FakeStreamingChatModel } = await import(sdk + 'utils/testing');
  const { AIMessageChunk } = await import(sdk + 'messages');
  const { tool } = await import(sdk + 'tools');
  class Chat extends FakeStreamingChatModel {
    bindTools() {
      return this;
    }
    async invoke(messages: { content: string }[], options: unknown) {
      modelInputs.push(messages.map((m) => m.content).join('\n'));
      if (hold) {
        await crash.promise;
        throw new Error('Model unavailable before start');
      }
      return super.invoke(messages, options);
    }
    async *_streamResponseChunks(...args: unknown[]) {
      const initial = modelInputs.length === 1;
      if (initial) await first.promise;
      this.chunks = [
        new AIMessageChunk({
          content: initial ? text : 'Done.',
          tool_calls: initial
            ? Array.from({ length: count }, (_, index) => ({
                id: 'file-' + index,
                name: definition.name,
                args: { index },
                type: 'tool_call',
              }))
            : [],
        }),
      ];
      yield* super._streamResponseChunks(...args);
      if (initial && !count) await finish.promise;
    }
  }
  const factory =
    await import('@core/adapters/llm/deepagents-langchain/runner/model-factory.js');
  vi.spyOn(factory, 'buildRunnerModel').mockResolvedValue({
    model: new Chat({}) as never,
    modelId: 'test-model',
    endpointFamily: 'openai',
  });
  const mcp =
    await import('@core/adapters/llm/deepagents-langchain/runner/mcp-tools.js');
  vi.spyOn(mcp, 'connectGantryAndThirdPartyMcpTools').mockResolvedValue({
    tools: [tool(read, definition)],
    gantryOwnedToolNames: new Set([definition.name]),
    close: async () => {},
  });
  const capture = (frame: RunnerOutputFrame) => {
    frames.push(frame);
    if (frame.status === 'error') failure = new Error(frame.error);
  };
  const shown = () => frames.map((frame) => frame.result).join('');
  return {
    async start({ subagent, scheduled }) {
      const input = {
        workspaceFolder: 'main_agent',
        chatJid: 'conversation:test',
        prompt: 'Read the files.',
        compiledSystemPrompt: 'Use the file tool.',
        permissionMode: 'ask',
        isScheduledJob: scheduled,
        parentTaskId: subagent ? 'parent' : undefined,
        modelCredentialEnv: {
          OPENAI_BASE_URL: 'http://127.0.0.1:9999',
          OPENAI_API_KEY: 'gtw_test',
        },
        deepAgentCheckpointer: checkpoint,
      };
      if (lane === 'runner') {
        vi.stubEnv('GANTRY_IPC_INPUT_DIR', dir);
        vi.stubEnv('GANTRY_DEEPAGENTS_MODEL_ID', 'test-model');
        vi.stubEnv('GANTRY_DEEPAGENTS_MODEL_PROVIDER', 'openai');
        const io = await import('@core/runner/runner-frame.js');
        vi.spyOn(io, 'readRunnerStdin').mockResolvedValue(
          JSON.stringify(input),
        );
        vi.spyOn(io, 'writeRunnerFrame').mockImplementation((frame) => {
          capture(frame);
          if (scheduled && (frame.usageEventId || frame.status === 'error'))
            done();
        });
        const { DeepAgentSessionStore } =
          await import('@core/adapters/llm/deepagents-langchain/runner/session-store.js');
        let opened = false;
        const create = DeepAgentSessionStore.prototype.create;
        vi.spyOn(DeepAgentSessionStore.prototype, 'create').mockImplementation(
          async function (id) {
            const saver = await create.call(this, id);
            opened = true;
            const end = saver.end.bind(saver);
            saver.end = async () => {
              try {
                await end();
              } finally {
                done();
              }
            };
            return saver;
          },
        );
        vi.spyOn(process, 'exit').mockImplementation((() => {
          if (!opened) done();
        }) as never);
        await import('@core/adapters/llm/deepagents-langchain/runner/index.js');
      } else {
        const { createDeepAgentsInlineAgentLoopLane } =
          await import('@core/adapters/llm/deepagents-langchain/inline-lane/index.js');
        const run = createDeepAgentsInlineAgentLoopLane(checkpoint);
        void run({
          input,
          controlPort: port,
          signal: new AbortController().signal,
          modelCredentialEnv: input.modelCredentialEnv,
          mcpServers: [],
          egressDenylist: [],
          runtimeDataDir: dir,
          resolvedModel: {
            ok: true,
            value: {
              runnerModel: 'test-model',
              modelEntry: { modelRoute: { id: 'openai' } },
            },
          },
          coreTools: {
            tools: [{ ...definition, inputSchema: definition.schema }],
            execute: async (name: string, args: { index: number }) => ({
              content: [
                {
                  type: 'text',
                  text: name === definition.name ? await read(args) : '',
                },
              ],
            }),
          },
          emitOutput: async (frame: RunnerOutputFrame) => capture(frame),
        } as never)
          .catch((error) => {
            failure = error;
          })
          .finally(done);
      }
      await wait(() => modelInputs.length === 1);
    },
    async startToolBatch(size) {
      count = size;
      first.resolve();
      await wait(() => tools.slice(0, count).every((task) => task.started));
    },
    async send(item) {
      const message = {
        ...item,
        text: 'transport text',
        workspaceFolder: 'main_agent',
        sequence: ++sequence,
      };
      if (lane === 'runner') writeContinuationFile(dir, message);
      else port.writeContinuationInput(message);
    },
    async finishTool(index) {
      tools[index].release.resolve();
      await wait(() => tools[index].finished);
    },
    async emitFinalText(value) {
      text = value;
      first.resolve();
      await wait(() => shown().includes(value));
    },
    async finishAnswer() {
      finish.resolve();
    },
    async waitForNextModelStep() {
      await wait(() => ended);
      expect(shown()).toContain('Done.');
      expect(modelInputs).toHaveLength(2);
    },
    async holdStepConfirmation() {
      hold = true;
    },
    async waitForSteeringContext() {
      await wait(
        () => modelInputs[1]?.includes('Use the other file.') === true,
      );
    },
    async close(reason) {
      if (lane === 'runner') writeCloseFile(dir, reason);
      else port.writeCloseSignal({ reason, workspaceFolder: 'main_agent' });
      await wait(() => closed.mock.calls.some(([value]) => value === reason));
    },
    async crash() {
      crash.resolve();
      await waitForEnd();
      expect(String(failure)).toContain('Model unavailable before start');
    },
    observe() {
      return {
        modelInputs,
        frames,
        shownText: shown(),
        undelivered: closed.mock.results.flatMap((result) => result.value),
      };
    },
    async dispose() {
      first.resolve();
      finish.resolve();
      crash.resolve();
      for (const task of tools) task.release.resolve();
      try {
        await waitForEnd();
      } finally {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        fs.rmSync(dir, { recursive: true, force: true });
        const pool = new pg.Pool({ connectionString: databaseUrl });
        try {
          await pool.query('DROP SCHEMA "' + schema + '" CASCADE');
        } finally {
          await pool.end();
        }
      }
    },
  };
}
