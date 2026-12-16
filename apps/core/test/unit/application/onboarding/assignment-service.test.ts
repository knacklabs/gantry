import { describe, expect, it, vi } from 'vitest';
import {
  OnboardingAssignmentService,
  type OnboardingAssignmentInput,
  type OnboardingAssignmentStore,
} from '@core/application/onboarding/assignment-service.js';

const context = {
  appId: 'app',
  actorId: 'admin',
  idempotencyKey: 'request',
};

function channel(externalConversationId: string) {
  return { externalConversationId, replyUserIds: [] };
}

const invalidChannelLists: Array<
  [string, OnboardingAssignmentInput['channels']]
> = [
  ['an empty channel list', []],
  ['a blank conversation id', [channel('  ')]],
  ['an invalid reply id', [{ ...channel('C1'), replyUserIds: ['not a user'] }]],
  [
    'more than ten channels',
    Array.from({ length: 11 }, (_, i) => channel(`C${i}`)),
  ],
  ['a duplicate conversation after trimming', [channel(' C1 '), channel('C1')]],
  [
    'a non-string conversation id',
    [
      { externalConversationId: 123, replyUserIds: [] },
    ] as unknown as OnboardingAssignmentInput['channels'],
  ],
  [
    'an invalid approver id',
    [{ ...channel('C1'), approverUserId: 'not a user' }],
  ],
];

describe('onboarding assignment command validation', () => {
  it.each(invalidChannelLists)(
    'rejects %s before saving',
    async (_description, channels) => {
      const save = vi.fn<OnboardingAssignmentStore['save']>();
      const service = new OnboardingAssignmentService({ save });

      await expect(
        service.save(context, {
          setupId: 'setup',
          expectedVersion: 1,
          channels,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
      expect(save).not.toHaveBeenCalled();
    },
  );

  it('trims conversation ids and keeps channel order while sorting distinct reply ids', async () => {
    const save = vi
      .fn<OnboardingAssignmentStore['save']>()
      .mockResolvedValue({ setupId: 'setup', setupVersion: 2 });
    const service = new OnboardingAssignmentService({ save });

    await service.save(context, {
      setupId: 'setup',
      expectedVersion: 1,
      channels: [
        {
          externalConversationId: ' C1 ',
          approverUserId: ' UAPPROVER ',
          replyUserIds: ['UREPLY2', 'UREPLY1', 'UREPLY2'],
        },
        {
          externalConversationId: 'C2',
          replyUserIds: ['UZ', 'UA'],
        },
      ],
    });

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ...context,
        setupId: 'setup',
        expectedVersion: 1,
        channels: [
          {
            externalConversationId: 'C1',
            approverUserId: 'UAPPROVER',
            replyUserIds: ['UREPLY1', 'UREPLY2'],
          },
          {
            externalConversationId: 'C2',
            replyUserIds: ['UA', 'UZ'],
          },
        ],
      }),
    );
  });
});
