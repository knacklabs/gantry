import { afterEach, describe, expect, it, vi } from 'vitest';

import { runToolResultRecoveryScenario } from '../harness/deepagents-tool-result-recovery.js';

afterEach(() => vi.unstubAllEnvs());

describe('DeepAgents tool result recovery', () => {
  it.each([false, true])(
    'continues after an MCP tool error with declarative rules %s',
    async (rules) => {
      const { result, requests } = await runToolResultRecoveryScenario({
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
        runToolResultRecoveryScenario({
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
});
