import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { vi } from 'vitest';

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
    return { result, requests };
  } finally {
    server.closeAllConnections();
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
}
