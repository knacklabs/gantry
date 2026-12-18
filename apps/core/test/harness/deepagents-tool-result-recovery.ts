import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { vi } from 'vitest';

import {
  createIpcAuthEnvelope,
  getIpcResponseSigningPrivateKey,
} from '@core/runtime/ipc-auth.js';
import { parsePermissionIpcRequest } from '@core/runtime/ipc-parsing.js';
import { resolvePermissionIpcDecision } from '@core/runtime/ipc-permission-classifier-decision.js';
import { writePermissionIpcResponse } from '@core/runtime/ipc-interaction-handler.js';

import { runDeepAgentTurn } from '@core/adapters/llm/deepagents-langchain/runner/deep-agent-runner.js';

// The real runner and graph talk only to fake external MCP/model endpoints.
interface GatewayRequest {
  messages: Array<{ role: string; content?: unknown; tool_call_id?: string }>;
  tools: Array<{ function: { name: string } }>;
}
interface Call {
  name: string;
  args: Record<string, unknown>;
  id: string;
}

export async function runToolResultRecoveryScenario(input: {
  result: { content: Array<{ type: string; text: string }>; isError?: boolean };
  calls: Call[];
  skills?: boolean;
  toolRules?: Parameters<typeof runDeepAgentTurn>[0]['agentInput']['toolRules'];
}) {
  const root = fs.mkdtempSync(path.resolve('apps/core/test/recovery-'));
  const requests: GatewayRequest[] = [];
  let permissionWatcher: fs.FSWatcher | undefined;
  let permissionWork = Promise.resolve();
  let permissionError: unknown;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      requests.push(JSON.parse(body) as GatewayRequest);
      const call = input.calls[requests.length - 1];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const delta = call
        ? {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: call.id,
                type: 'function',
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.args),
                },
              },
            ],
          }
        : { role: 'assistant', content: 'Completed after the tool result.' };
      for (const choice of [
        { index: 0, delta, finish_reason: null },
        { index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' },
      ]) {
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-recovery',
            object: 'chat.completion.chunk',
            model: 'gpt-4.1',
            choices: [choice],
          })}\n\n`,
        );
      }
      res.end('data: [DONE]\n\n');
    });
  });
  try {
    const mcpPath = path.join(root, 'server.mjs');
    fs.writeFileSync(
      mcpPath,
      `
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
const server = new McpServer({ name: 'gantry', version: '1' });
server.registerTool('memory_search', { description: 'Search notes.', inputSchema: {} },
  async () => (${JSON.stringify(input.result)}));
await server.connect(new StdioServerTransport());
`,
    );
    vi.stubEnv('HOME', root);
    vi.stubEnv('XDG_CONFIG_HOME', root);
    vi.stubEnv('GANTRY_HOME', root);
    vi.stubEnv('GANTRY_MCP_SERVER_PATH', mcpPath);
    vi.stubEnv('GANTRY_MCP_CONFIG_FILE', '');
    vi.stubEnv('GANTRY_DEEPAGENTS_SHELL_ENABLED', '0');
    vi.stubEnv('GANTRY_DEEPAGENTS_FILESYSTEM_ENABLED', '0');
    const ipcBaseDir = path.join(root, 'ipc');
    const requestsDir = path.join(
      ipcBaseDir,
      'recovery',
      'permission-requests',
    );
    fs.mkdirSync(requestsDir, { recursive: true });
    const auth = createIpcAuthEnvelope('recovery', undefined, {
      appId: 'default',
      agentId: 'agent:recovery',
      origin: { chatJid: 'app:recovery' },
    });
    const signingKey = getIpcResponseSigningPrivateKey(
      'recovery',
      undefined,
      auth.responseKeyId,
    );
    if (!signingKey) throw new Error('No permission response signing key');
    vi.stubEnv('GANTRY_IPC_DIR', ipcBaseDir);
    vi.stubEnv('GANTRY_IPC_AUTH_TOKEN', auth.authToken);
    vi.stubEnv('GANTRY_IPC_RESPONSE_VERIFY_KEY', auth.responseVerifyKey);
    vi.stubEnv('GANTRY_IPC_RESPONSE_KEY_ID', auth.responseKeyId);
    vi.stubEnv('GANTRY_CHAT_JID', 'app:recovery');
    vi.stubEnv('GANTRY_AGENT_ID', 'agent:recovery');
    vi.stubEnv('GANTRY_PERMISSION_MODE', 'ask');
    vi.stubEnv('GANTRY_PERMISSION_LANE', 'interactive');
    const handled = new Set<string>();
    permissionWatcher = fs.watch(requestsDir, () => {
      permissionWork = permissionWork
        .then(async () => {
          for (const file of fs.readdirSync(requestsDir)) {
            if (!file.endsWith('.json') || handled.has(file)) continue;
            handled.add(file);
            const request = parsePermissionIpcRequest(
              JSON.parse(fs.readFileSync(path.join(requestsDir, file), 'utf8')),
              'recovery',
            );
            const decision = await resolvePermissionIpcDecision({
              request,
              sourceAgentFolder: 'recovery',
              deps: {
                conversationRoutes: () => ({
                  'app:recovery': {
                    agentId: 'agent:recovery',
                    folder: 'recovery',
                    agentConfig: { permissionMode: 'ask' },
                  },
                }),
                getPermissionRuntimeSettings: () => ({
                  agents: { recovery: { permissionMode: 'ask' } },
                  permissions: { autoMode: {}, trustedRoots: [] },
                }),
                requestPermissionApproval: async () => {
                  throw new Error(
                    'Memory reads must not prompt for permission',
                  );
                },
              } as never,
            });
            writePermissionIpcResponse(
              ipcBaseDir,
              'recovery',
              {
                ...decision,
                requestId: request.requestId,
                responseNonce: request.responseNonce,
              },
              signingKey,
            );
            fs.unlinkSync(path.join(requestsDir, file));
          }
        })
        .catch((error) => {
          permissionError = error;
        });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('No gateway port');
    const skillContent =
      '---\nname: notes\ndescription: Read notes.\n---\nUse memory_search.';
    const result = await runDeepAgentTurn({
      agentInput: {
        prompt: 'Search notes and read the result.',
        workspaceFolder: 'recovery',
        chatJid: 'app:recovery',
        permissionMode: 'ask',
        allowedTools: [],
        toolRules: input.toolRules,
        modelCredentialEnv: {
          OPENAI_BASE_URL: `http://127.0.0.1:${address.port}/openai`,
          OPENAI_API_KEY: 'gtw_recovery',
        },
        ...(input.skills
          ? {
              deepAgentSkills: {
                sources: ['/skills/'],
                selectedSkillIds: ['notes'],
                skillCount: 1,
                fileCount: 1,
                contentBytes: Buffer.byteLength(skillContent),
                files: {
                  '/skills/notes/SKILL.md': {
                    content: skillContent,
                    mimeType: 'text/markdown',
                    created_at: '2026-01-01T00:00:00Z',
                    modified_at: '2026-01-01T00:00:00Z',
                  },
                },
              },
            }
          : {}),
      },
      provider: 'openai',
      modelId: 'gpt-4.1',
      newSessionId: 'recovery-session',
      includeMemoryContext: false,
      signal: AbortSignal.timeout(25_000),
      emit: () => {},
    });
    await permissionWork;
    if (permissionError) throw permissionError;
    return { result, requests };
  } finally {
    permissionWatcher?.close();
    await permissionWork;
    server.closeAllConnections();
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
}
