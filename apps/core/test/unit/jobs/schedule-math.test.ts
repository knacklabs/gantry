import { afterEach, describe, expect, it, vi } from 'vitest';

import { computeNextJobRun } from '@core/jobs/schedule-math.js';

vi.mock('@core/config/index.js', () => ({ TIMEZONE: 'Asia/Kolkata' }));

const cron = { schedule_type: 'cron', schedule_value: '*/5 * * * *' };

afterEach(() => {
  vi.useRealTimers();
});

describe('cron next-run calculation', () => {
  it('skips elapsed slots when a job finishes late', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-02T10:12:00.000Z'));

    expect(computeNextJobRun(cron, '2026-05-02T10:00:00.000Z')).toBe(
      '2026-05-02T10:15:00.000Z',
    );
  });

  it('returns a strictly future slot when the clock is on a cron boundary', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-02T10:10:00.000Z'));

    expect(computeNextJobRun(cron, '2026-05-02T10:00:00.000Z')).toBe(
      '2026-05-02T10:15:00.000Z',
    );
  });

  it('skips missed slots in the reported Asia/Kolkata schedule', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-02T12:59:00.000Z'));

    expect(
      computeNextJobRun(
        {
          schedule_type: 'cron',
          schedule_value: '5 8,10,12,14,16,18,20,22 * * *',
        },
        '2026-05-02T10:35:00.000Z',
      ),
    ).toBe('2026-05-02T14:35:00.000Z');
  });

  it('preserves a scheduled slot in the future as the anchor', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-02T10:12:00.000Z'));

    expect(computeNextJobRun(cron, '2026-05-02T10:20:00.000Z')).toBe(
      '2026-05-02T10:25:00.000Z',
    );
  });
});
