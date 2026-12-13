import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import path from 'node:path';

import { expect, it, vi } from 'vitest';

import { coordinatePermissionDecision } from '@core/runtime/permission-decision-coordinator.js';
import {
  createIpcAuthEnvelope,
  getIpcResponseSigningPrivateKey,
} from '@core/runtime/ipc-auth.js';
import { writePermissionIpcResponse } from '@core/runtime/ipc-interaction-handler.js';
import { parsePermissionIpcRequest } from '@core/runtime/ipc-parsing.js';

const RUNNER_ENTRY = path.resolve(
  __dirname,
  '../../src/adapters/llm/deepagents-langchain/runner/index.ts',
);
const TSX_BIN = path.resolve(__dirname, '../../../../node_modules/.bin/tsx');

interface FakeGateway {
  baseUrl: string;
  requests: string[];
  close(): Promise<void>;
}

interface RunnerResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

async function startGateway(): Promise<FakeGateway> {
  const requests: string[] = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push(body);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunks =
      requests.length === 1
        ? [
            {
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_gantry_send_message',
                        type: 'function',
                        function: {
                          name: 'send_message',
                          arguments: JSON.stringify({
                            text: 'The report is ready.',
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            },
            {
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
              },
            },
          ]
        : [
            {
              choices: [
                {
                  index: 0,
                  delta: { role: 'assistant', content: 'Done.' },
                  finish_reason: null,
                },
              ],
            },
            {
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              usage: {
                prompt_tokens: 20,
                completion_tokens: 2,
                total_tokens: 22,
              },
            },
          ];
    for (const chunk of chunks) {
      response.write(
        `data: ${JSON.stringify({ id: 'chatcmpl-gantry-gate', object: 'chat.completion.chunk', model: 'gpt-5.5', ...chunk })}\n\n`,
      );
    }
    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Test model gateway did not bind a port.');
  }
  return {
    requests,
    baseUrl: `http://127.0.0.1:${address.port}/openai`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

function runRunner(input: {
  root: string;
  gatewayUrl: string;
  auth: ReturnType<typeof createIpcAuthEnvelope>;
  threadId: string;
}): { process: ReturnType<typeof spawn>; result: Promise<RunnerResult> } {
  const ipcDir = path.join(input.root, 'ipc');
  const workspaceIpcDir = path.join(ipcDir, 'group');
  fs.mkdirSync(workspaceIpcDir, { recursive: true });
  const process = spawn(TSX_BIN, [RUNNER_ENTRY], {
    env: {
      ...globalThis.process.env,
      HOME: input.root,
      XDG_CONFIG_HOME: input.root,
      GANTRY_HOME: input.root,
      GANTRY_DEEPAGENTS_MODEL_ID: 'gpt-5.5',
      GANTRY_DEEPAGENTS_MODEL_PROVIDER: 'openai',
      GANTRY_DEEPAGENTS_CACHE_PROMPT_CONTROL: 'none',
      GANTRY_MCP_SERVER_PATH: path.join(input.root, 'gantry-mcp.mjs'),
      GANTRY_IPC_DIR: ipcDir,
      GANTRY_IPC_AUTH_TOKEN: input.auth.authToken,
      GANTRY_IPC_RESPONSE_VERIFY_KEY: input.auth.responseVerifyKey,
      GANTRY_IPC_RESPONSE_KEY_ID: input.auth.responseKeyId,
      GANTRY_APP_ID: 'default',
      GANTRY_AGENT_ID: 'agent:main_agent',
      GANTRY_CHAT_JID: 'tg:deepagents-gate',
      GANTRY_THREAD_ID: input.threadId,
      GANTRY_JOB_ID: 'job-deepagents-gantry-gate',
      GANTRY_PERMISSION_LANE: 'autonomous',
      GANTRY_PERMISSION_MODE: 'ask',
      GANTRY_WORKSPACE_KEY: 'group',
      GANTRY_AGENT_ACCESS_PRESET: 'full',
      GANTRY_INTERACTIVE_PERMISSION_TIMEOUT_MS: '30000',
      OPENAI_BASE_URL: input.gatewayUrl,
      OPENAI_API_KEY: 'gtw_test_token',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  process.stdout.on('data', (chunk) => (stdout += chunk.toString()));
  process.stderr.on('data', (chunk) => (stderr += chunk.toString()));
  const result = new Promise<RunnerResult>((resolve, reject) => {
    process.on('error', reject);
    process.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
  process.stdin.end(
    JSON.stringify({
      prompt: 'Send the report when it is ready.',
      appId: 'default',
      agentId: 'agent:main_agent',
      workspaceFolder: 'group',
      chatJid: 'tg:deepagents-gate',
      threadId: input.threadId,
      runId: 'run-deepagents-gantry-gate',
      jobId: 'job-deepagents-gantry-gate',
      isScheduledJob: true,
      permissionMode: 'ask',
      allowedTools: ['send_message'],
      modelCredentialEnv: {
        OPENAI_BASE_URL: input.gatewayUrl,
        OPENAI_API_KEY: 'gtw_test_token',
      },
    }),
  );
  return { process, result };
}

async function waitForRequest(directory: string): Promise<string> {
  const files = await vi.waitFor(
    () => {
      const names = fs.existsSync(directory)
        ? fs.readdirSync(directory).filter((name) => name.endsWith('.json'))
        : [];
      if (names.length !== 1)
        throw new Error('Waiting for one permission request.');
      return names;
    },
    { timeout: 25_000 },
  );
  return path.join(directory, files[0]!);
}

it('deepagents-gantry-tool-gate', async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'deepagents-gantry-tool-gate-'),
  );
  // Load the production stdio server from source in the runner's child process.
  const loader = pathToFileURL(
    createRequire(import.meta.url).resolve('tsx/esm'),
  ).href;
  const server = pathToFileURL(
    path.resolve(__dirname, '../../src/runner/mcp/stdio.ts'),
  ).href;
  fs.writeFileSync(
    path.join(root, 'gantry-mcp.mjs'),
    `import ${JSON.stringify(loader)}; await import(${JSON.stringify(server)});`,
  );
  const threadId = 'thread-deepagents-gantry-gate';
  const ipcDir = path.join(root, 'ipc');
  const requestDir = path.join(ipcDir, 'group', 'permission-requests');
  const auth = createIpcAuthEnvelope('group', threadId, {
    appId: 'default',
    agentId: 'agent:main_agent',
  });

  const gateway = await startGateway();
  let child: ReturnType<typeof spawn> | undefined;
  let runnerResult: Promise<RunnerResult> | undefined;
  try {
    const runner = runRunner({
      root,
      gatewayUrl: gateway.baseUrl,
      auth,
      threadId,
    });
    child = runner.process;
    runnerResult = runner.result;

    const rawRequest = JSON.parse(
      fs.readFileSync(await waitForRequest(requestDir), 'utf8'),
    ) as Record<string, unknown>;
    const request = parsePermissionIpcRequest(rawRequest, 'group');
    expect(request.toolName).toBe('mcp__gantry__send_message');
    expect(request.toolInput).toEqual({ text: 'The report is ready.' });
    expect(request.jobId).toBe('job-deepagents-gantry-gate');
    expect(request.invocationId).toBe('call_gantry_send_message');
    expect(gateway.requests).toHaveLength(1);

    const decision = await coordinatePermissionDecision({
      request,
      tail: async () => {
        throw new Error(
          'A scheduled self-message should pass the host birthright rule.',
        );
      },
    });
    const privateKey = getIpcResponseSigningPrivateKey(
      'group',
      threadId,
      auth.responseKeyId,
    );
    writePermissionIpcResponse(
      ipcDir,
      'group',
      {
        ...decision,
        requestId: request.requestId,
        responseNonce: request.responseNonce,
      },
      privateKey,
    );

    await vi.waitFor(
      () => {
        if (child?.exitCode == null)
          throw new Error('Runner did not exit after permission.');
      },
      { timeout: 20000 },
    );
    const result = await runnerResult;
    expect(result.code, result.stderr).toBe(0);
    expect(gateway.requests[1]).toContain('Scheduled job message suppressed.');
    expect(result.stdout).toContain('Done.');
  } finally {
    child?.kill();
    await runnerResult?.catch(() => undefined);
    await gateway.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
