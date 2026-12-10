import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { runDeepAgentTurn } from '@core/adapters/llm/deepagents-langchain/runner/deep-agent-runner.js';

// Fix: an-mcp-tool-error-can-end-the-agent-run. The real runner and graph talk
// only to fake external MCP/model endpoints. No database contract changes here.
interface GatewayRequest {
  messages: Array<{ role: string; content?: unknown; tool_call_id?: string }>;
  tools: Array<{ function: { name: string } }>;
}
interface Call {
  name: string;
  args: Record<string, unknown>;
  id: string;
}

async function runScenario(input: {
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

afterEach(() => vi.unstubAllEnvs());

describe('DeepAgents tool result recovery', () => {
  it.each([false, true])(
    'continues after an MCP tool error with declarative rules %s',
    async (rules) => {
      const { result, requests } = await runScenario({
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'Notes are unavailable. Do not retry. Ask the user for details.',
            },
          ],
        },
        calls: [{ name: 'memory_search', args: {}, id: 'call-error' }],
        ...(rules
          ? {
              toolRules: [
                { tool: 'Bash', action: 'block' as const, reason: 'No shell' },
              ],
            }
          : {}),
      });
      expect(result.text).toBe('Completed after the tool result.');
      expect(requests[1]?.messages).toContainEqual(
        expect.objectContaining({
          role: 'tool',
          tool_call_id: 'call-error',
          content: expect.stringContaining(
            'Notes are unavailable. Do not retry.',
          ),
        }),
      );
    },
  );

  it.each([false, true])(
    'denies reads outside virtual result and skill paths with selected skills %s',
    async (skills) => {
      await expect(
        runScenario({
          skills,
          result: { content: [{ type: 'text', text: 'unused' }] },
          calls: [
            {
              name: 'read_file',
              args: { file_path: '/private/notes' },
              id: 'call-denied',
            },
          ],
        }),
      ).rejects.toThrow(/permission denied/);
    },
  );

  it.each([false, true])(
    'reads a stored large tool result with selected skills %s',
    async (skills) => {
      const lines = Array.from(
        { length: 2000 },
        (_, i) => `Note ${i}: ${'detail '.repeat(10)}`,
      );
      lines[1000] = 'The middle contains the requested receipt: paid in full.';
      const { result, requests } = await runScenario({
        skills,
        result: { content: [{ type: 'text', text: lines.join('\n') }] },
        calls: [
          { name: 'memory_search', args: {}, id: 'call-result' },
          {
            name: 'read_file',
            args: {
              file_path: '/large_tool_results/call-result',
              offset: 1000,
              limit: 1,
            },
            id: 'call-read',
          },
        ],
      });
      const storedMessage = requests[1]?.messages.find(
        (message) => message.tool_call_id === 'call-result',
      );
      expect(storedMessage?.content).toContain(
        '/large_tool_results/call-result',
      );
      expect(storedMessage?.content).not.toContain(lines[1000]);
      expect(requests[2]?.messages).toContainEqual(
        expect.objectContaining({
          role: 'tool',
          tool_call_id: 'call-read',
          content: expect.stringContaining(lines[1000]),
        }),
      );
      expect(result.text).toBe('Completed after the tool result.');
      for (const request of requests) {
        const names = request.tools.map((tool) => tool.function.name);
        expect(names).toContain('read_file');
        for (const name of [
          'task',
          'write_todos',
          'write_file',
          'edit_file',
          'execute',
        ]) {
          expect(names).not.toContain(name);
        }
      }
    },
  );
});
