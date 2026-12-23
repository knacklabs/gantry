import { describe, expect, it } from 'vitest';

import { createWorkingStepRecorder } from '@core/runtime/working-steps.js';

const activity = (
  tool: string,
  phase: string,
  id: string,
  extra: Record<string, unknown> = {},
) => ({
  eventType: 'tool.activity',
  correlationId: id,
  payload: { tool, phase, invocationId: id, ...extra },
});

describe('working steps', () => {
  it('turns tool activity into plain step labels with their latest status and never copies tool input', () => {
    const recorder = createWorkingStepRecorder();
    recorder.record([
      activity('mcp__deepwiki__read_wiki_structure', 'sdk_tool_request', 'p1'),
      activity('mcp__deepwiki__read_wiki_structure', 'success', 'private-1'),
      activity('mcp__gantry__list_tasks', 'success', 'g1'),
      activity('mcp__google_drive__search_files', 'success', 'd1'),
      activity('request_access', 'permission_wait', 'r1', {
        reason: 'needs ~/.ssh',
      }),
      activity('request_access', 'deny', 'r1'),
      activity('RunCommand(cat ~/.ssh/id_rsa)', 'failure', 'c1', {
        detail: 'secret detail text',
      }),
    ]);
    recorder.record(
      Array.from({ length: 30 }, (_, n) =>
        activity(`tool_${n}`, 'success', `extra-${n}`),
      ),
    );

    const steps = recorder.take() ?? [];

    expect(steps.slice(0, 5)).toEqual([
      { label: 'Read wiki structure', status: 'done' },
      { label: 'List tasks', status: 'done' },
      { label: 'Search files', status: 'done' },
      { label: 'Request access', status: 'refused' },
      { label: 'Run Command', status: 'failed' },
    ]);
    expect(steps).toHaveLength(30);
    const text = JSON.stringify(steps);
    expect(text).not.toContain('ssh');
    expect(text).not.toContain('secret detail text');
    expect(recorder.take()).toBeUndefined();
  });
});
