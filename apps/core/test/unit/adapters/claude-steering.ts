import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi, type Mock } from 'vitest';

import { runClaudeInlineAgentLoopLane } from '@core/adapters/llm/anthropic-claude-agent/inline-lane/index.js';
import { InMemoryInlineRunnerControlPort } from '@core/runtime/agent-inline.js';
import type { RunnerOutputFrame } from '@core/runner/runner-frame.js';
import type { SteeringInput } from '@core/runner/steering-inbox.js';
import {
  defineSteeringConformance,
  type SteeringAdapterHarness,
} from '@core/runner/steering-conformance.js';

export function registerClaudeSteeringTests(
  query: Mock,
  laneInput: (
    options: Record<string, unknown>,
  ) => Parameters<typeof runClaudeInlineAgentLoopLane>[0],
) {
  for (const lane of ['runner', 'inline'] as const) {
    const createHarness = async (
      background = false,
    ): Promise<SteeringAdapterHarness> => {
      const root = mkdtempSync(join(tmpdir(), 'claude-steering-'));
      const controlPort = new InMemoryInlineRunnerControlPort();
      const frames: RunnerOutputFrame[] = [];
      const sent: SteeringInput[] = [];
      const modelInputs: string[] = [];
      let tools: {
        tool_name: string;
        tool_use_id: string;
        tool_input: object;
        tool_response?: string;
      }[] = [];
      let child = false;
      let run: Promise<unknown> | undefined;
      let failure: unknown;
      let iterator: AsyncIterator<{ message: { content: string } }>;
      let batchHook: (
        input: object,
      ) => Promise<{ hookSpecificOutput?: { additionalContext: string } }>;
      let event = Promise.withResolvers<object | null>();
      let ready = Promise.withResolvers<void>();
      const crash = new Error('SDK disconnected');
      const wait = async <T>(promise: Promise<T>) => {
        let timer: ReturnType<typeof setTimeout>;
        try {
          return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error('Claude stream stalled')),
                3000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timer!);
        }
      };
      const emit = async (message: object) => {
        ready = Promise.withResolvers<void>();
        event.resolve(message);
        await wait(ready.promise);
      };
      async function readPrompt() {
        const next = await wait(iterator.next());
        expect(next.done).toBeFalsy();
        modelInputs.push(next.value.message.content);
      }
      query.mockImplementationOnce(({ prompt, options }) => ({
        async interrupt() {},
        async *[Symbol.asyncIterator]() {
          iterator = prompt[Symbol.asyncIterator]();
          batchHook = options.hooks.PostToolBatch[0].hooks[0];
          await readPrompt();
          while (true) {
            ready.resolve();
            const next = await event.promise;
            if (!next) return;
            event = Promise.withResolvers<object | null>();
            yield next;
          }
        },
      }));
      const assistant = (content: object[]) =>
        emit({
          type: 'assistant',
          parent_tool_use_id: child ? 'parent' : null,
          message: { content },
        });
      return {
        async start({ subagent, scheduled }) {
          child = subagent;
          const input = {
            prompt: 'initial',
            workspaceFolder: 'team',
            chatJid: 'conversation:test',
            compiledSystemPrompt: 'system',
            permissionMode: 'ask' as const,
            isScheduledJob: scheduled,
            parentTaskId: background ? 'parent' : undefined,
          };
          if (lane === 'runner') {
            vi.resetModules();
            for (const key of [
              'HOME',
              'XDG_CONFIG_HOME',
              'GANTRY_WORKSPACE_GROUP_DIR',
              'GANTRY_WORKSPACE_EXTRA_DIR',
              'GANTRY_IPC_DIR',
              'GANTRY_IPC_INPUT_DIR',
            ])
              vi.stubEnv(key, root);
            const { runQuery } =
              await import('@core/adapters/llm/anthropic-claude-agent/runner/query-loop.js');
            vi.spyOn(console, 'log').mockImplementation((line) => {
              if (typeof line === 'string' && line.startsWith('{'))
                frames.push(JSON.parse(line));
            });
            run = runQuery(
              input.prompt,
              join(root, 'mcp.js'),
              input,
              {},
              undefined,
              undefined,
              undefined,
              { enableIpcFollowups: !scheduled },
            );
          } else {
            run = runClaudeInlineAgentLoopLane(
              laneInput({
                input,
                controlPort,
                runtimeDataDir: root,
                emitOutput: async (frame: RunnerOutputFrame) => {
                  frames.push(frame);
                },
              }),
            );
          }
          run = run.catch((error) => {
            failure = error;
            ready.reject(error);
          });
          await wait(ready.promise);
        },
        async startToolBatch(count) {
          tools = Array.from({ length: count }, (_, i) => ({
            tool_name: 'Read',
            tool_input: {},
            tool_use_id: 'read-' + i,
          }));
          await assistant(
            tools.map((t) => ({
              type: 'tool_use',
              id: t.tool_use_id,
              name: t.tool_name,
              input: t.tool_input,
            })),
          );
        },
        async send(input) {
          sent.push(input);
          const message = {
            ...input,
            text: input.renderedText,
            sequence: sent.length,
            workspaceFolder: 'team',
          };
          if (lane === 'inline') controlPort.writeContinuationInput(message);
          else
            writeFileSync(
              join(root, sent.length + '.json'),
              JSON.stringify({ type: 'message', ...message }),
            );
        },
        async finishTool(index) {
          tools[index].tool_response = 'ok';
          await emit({
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: tools[index].tool_use_id,
                  content: 'ok',
                },
              ],
            },
          });
          if (tools.every((tool) => tool.tool_response)) {
            const output = await batchHook({
              hook_event_name: 'PostToolBatch',
              tool_calls: tools,
              ...(child ? { agent_id: 'child' } : {}),
            });
            if (output.hookSpecificOutput)
              modelInputs.push(output.hookSpecificOutput.additionalContext);
          }
        },
        async emitFinalText(text) {
          await emit({
            type: 'stream_event',
            parent_tool_use_id: null,
            event: {
              type: 'content_block_delta',
              delta: { type: 'text_delta', text },
            },
          });
        },
        async finishAnswer() {
          await emit({
            type: 'result',
            subtype: 'success',
            result: 'finished',
          });
          await readPrompt();
        },
        async waitForNextModelStep() {
          await assistant([{ type: 'text', text: 'next' }]);
        },
        // The SDK iterator stays suspended until the next explicit emit.
        async holdStepConfirmation() {},
        async waitForSteeringContext() {
          expect(modelInputs.length).toBeGreaterThan(1);
        },
        async close(reason) {
          if (lane === 'inline')
            controlPort.writeCloseSignal({ workspaceFolder: 'team', reason });
          else writeFileSync(join(root, '_close'), JSON.stringify({ reason }));
          expect((await wait(iterator.next())).done).toBe(true);
        },
        async crash() {
          event.reject(crash);
          await wait(run!);
          expect(failure).toBe(crash);
        },
        observe() {
          const ids = frames.flatMap(
            (frame) => frame.deliveredCommandIds ?? [],
          );
          return {
            modelInputs,
            frames,
            shownText: frames.map((frame) => frame.result).join(''),
            undelivered: sent.filter((item) => !ids.includes(item.commandId)),
          };
        },
        async dispose() {
          event.resolve(null);
          try {
            if (run) await wait(run);
            if (failure && failure !== crash) throw failure;
          } finally {
            vi.restoreAllMocks();
            vi.unstubAllEnvs();
            rmSync(root, { recursive: true, force: true });
          }
        },
      };
    };
    defineSteeringConformance(
      'Claude ' + lane,
      { describe, it },
      createHarness,
    );
    it(
      'Claude ' + lane + ' leaves mid-work messages out of background tasks',
      async () => {
        const h = await createHarness(true);
        try {
          await h.start({ subagent: false, scheduled: false });
          await h.startToolBatch(1);
          await h.send({
            commandId: 'correction',
            renderedText: 'Check staging',
            messages: [{ messageId: 'update', providerRef: null }],
          });
          await h.finishTool(0);
          await h.waitForNextModelStep();
          const { modelInputs, frames } = h.observe();
          expect(modelInputs).toEqual(['initial']);
          expect(
            frames.flatMap((frame) => frame.deliveredCommandIds ?? []),
          ).toEqual([]);
        } finally {
          await h.dispose();
        }
      },
    );
  }
}
