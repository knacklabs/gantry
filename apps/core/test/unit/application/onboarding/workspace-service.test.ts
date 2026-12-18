import { describe, expect, it, vi } from 'vitest';
import {
  OnboardingWorkspaceService,
  type OnboardingWorkspaceStore,
} from '@core/application/onboarding/workspace-service.js';

// The Postgres suite owns orchestration. This matrix owns rejecting malformed commands
// before any store (and therefore credentials or provider effects) can be reached.
describe('onboarding workspace command validation', () => {
  it('rejects malformed mutation identity, version, credentials and paging', () => {
    const unreachable = () => {
      throw new Error('Malformed command reached storage');
    };
    const store: OnboardingWorkspaceStore = {
      connect: unreachable,
      discover: unreachable,
      join: unreachable,
    };
    const service = new OnboardingWorkspaceService(store);
    const context = {
      appId: 'app',
      actorId: 'admin',
      idempotencyKey: 'request',
    };
    const connect = {
      setupId: 'setup',
      expectedVersion: 1,
      appToken: 'xapp-test',
      botToken: 'xoxb-test',
    };
    const invalid = { code: 'INVALID_REQUEST' };
    for (const patch of [
      { appId: '' },
      { actorId: '' },
      { idempotencyKey: '' },
      { idempotencyKey: 'x'.repeat(201) },
    ]) {
      expect(() =>
        service.connect({ ...context, ...patch }, connect),
      ).toThrowError(expect.objectContaining(invalid));
    }
    for (const patch of [
      { setupId: '' },
      { expectedVersion: 0 },
      { expectedVersion: 1.5 },
      { appToken: ' ' },
      { botToken: ' ' },
    ]) {
      expect(() =>
        service.connect(context, { ...connect, ...patch }),
      ).toThrowError(expect.objectContaining(invalid));
    }
    for (const query of ['x'.repeat(81), 123 as never]) {
      expect(() =>
        service.discover({ appId: 'app', providerAccountId: 'account', query }),
      ).toThrowError(expect.objectContaining(invalid));
    }
    for (const limit of [0, -1, 1.5, 101, Number.NaN]) {
      expect(() =>
        service.discover({ appId: 'app', providerAccountId: 'account', limit }),
      ).toThrowError(expect.objectContaining(invalid));
    }
    expect(() =>
      service.discover({
        appId: 'app',
        providerAccountId: 'account',
        cursor: 'x'.repeat(1001),
      }),
    ).toThrowError(expect.objectContaining(invalid));
    for (const externalConversationId of [
      '',
      'C123',
      'C12345678?x=1',
      'https://slack.com/channel',
    ]) {
      expect(() =>
        service.join(context, {
          setupId: 'setup',
          expectedVersion: 1,
          providerAccountId: 'account',
          externalConversationId,
        }),
      ).toThrowError(expect.objectContaining(invalid));
    }
  });

  it.each([
    ['  #eng ', 'eng'],
    ['   ', undefined],
    [' # ', undefined],
    ['x'.repeat(80), 'x'.repeat(80)],
  ] as const)(
    'normalizes the Slack channel search %j',
    async (query, expected) => {
      const discover = vi
        .fn<OnboardingWorkspaceStore['discover']>()
        .mockResolvedValue({ items: [], nextCursor: null });
      const service = new OnboardingWorkspaceService({
        connect: vi.fn(),
        discover,
        join: vi.fn(),
      });
      await service.discover({
        appId: 'app',
        providerAccountId: 'account',
        query,
      });
      expect(discover.mock.calls[0]![0].query).toBe(expected);
    },
  );
});
