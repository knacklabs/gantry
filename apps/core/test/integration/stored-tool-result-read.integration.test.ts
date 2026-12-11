import { afterEach, describe, expect, it, vi } from 'vitest';

import { runToolResultRecoveryScenario } from '../harness/deepagents-tool-result-recovery.js';

// Fix: deepagents-stores-a-large-tool-result-bu.
// Assert the actual model HTTP content blocks, including the requested page.
afterEach(() => vi.unstubAllEnvs());

describe('Stored tool result reads', () => {
  it.each([false, true])(
    'reads a stored large tool result with selected skills %s',
    async (skills) => {
      const lines = Array.from(
        { length: 2000 },
        (_, i) => `Note ${i}: ${'detail '.repeat(10)}`,
      );
      lines[1000] = 'The middle contains the requested receipt: paid in full.';
      const { result, requests } = await runToolResultRecoveryScenario({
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
          content: expect.arrayContaining([
            expect.objectContaining({
              type: 'text',
              text: expect.stringContaining(lines[1000]),
            }),
          ]),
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
