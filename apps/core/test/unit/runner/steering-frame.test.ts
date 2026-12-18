import { describe, expect, it, vi } from 'vitest';
import { writeRunnerFrame } from '@core/runner/runner-frame.js';
import type { MessageSendOptions } from '@core/domain/types.js';

describe('shared steering output protocol', () => {
  it('serializes confirmed command ids and the fallback reply target', () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      writeRunnerFrame({
        status: 'success',
        result: null,
        deliveredCommandIds: ['command-1'],
      });
      writeRunnerFrame({
        status: 'success',
        result: null,
        continuedByFollowup: true,
        followupReplyTarget: {
          messageId: 'message-1',
          providerRef: 'native-1',
        } satisfies MessageSendOptions['replyTo'],
      });
      const lines = output.mock.calls.map(([line]) => line);
      expect(lines[0]).toBe('---GANTRY_OUTPUT_START---');
      expect(JSON.parse(lines[1])).toEqual({
        status: 'success',
        result: null,
        deliveredCommandIds: ['command-1'],
      });
      expect(lines[2]).toBe('---GANTRY_OUTPUT_END---');
      const fallback = JSON.parse(lines[4]);
      expect(fallback.followupReplyTarget).toEqual({
        messageId: 'message-1',
        providerRef: 'native-1',
      });
      expect(fallback.continuedByFollowup).toBe(true);
    } finally {
      output.mockRestore();
    }
  });
});
