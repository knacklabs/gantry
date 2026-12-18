import type { OnboardingStatusResponse } from '../../api';
import type { Selection } from '../../channels/use-join-channels';

export type ChannelSettings = {
  approver: string;
  restricted: boolean;
  replyIds: string[];
};

export function validApprover({ approver }: ChannelSettings) {
  return /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(approver);
}

export function restoredSettings(
  conversations: OnboardingStatusResponse['conversations'],
): Record<string, ChannelSettings> {
  return Object.fromEntries(
    conversations.map((item) => [
      item.externalConversationId,
      {
        approver: item.approverExternalUserId ?? '',
        restricted: item.replyAllowedExternalUserIds.length > 0,
        replyIds: item.replyAllowedExternalUserIds,
      },
    ]),
  );
}

export function sameSettings(rows: ChannelSettings[]) {
  return (
    rows.length > 1 &&
    rows.every(
      (row) =>
        row.approver === rows[0].approver &&
        row.replyIds.length === rows[0].replyIds.length &&
        row.replyIds.every((id) => rows[0].replyIds.includes(id)),
    )
  );
}

export function assignmentChannel(
  { id, kind }: Selection,
  { approver, restricted, replyIds }: ChannelSettings,
) {
  return {
    externalConversationId: id,
    ...(kind === 'direct' ? {} : { approverExternalUserId: approver }),
    replyAllowedExternalUserIds:
      restricted && kind !== 'direct'
        ? [...new Set([...replyIds, approver])].sort()
        : [],
  };
}
