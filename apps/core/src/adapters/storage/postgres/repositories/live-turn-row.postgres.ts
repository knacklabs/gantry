import type {
  LiveTurn,
  LiveTurnState,
  LiveAdmissionWorkItem,
} from '../../../../domain/ports/live-turns.js';
import type * as pgSchema from '../schema/schema.js';
export type LiveTurnRow = typeof pgSchema.liveTurnsPostgres.$inferSelect;
export type LiveAdmissionWorkItemRow =
  typeof pgSchema.liveAdmissionWorkItemsPostgres.$inferSelect;

export function toLiveTurn(row: LiveTurnRow): LiveTurn {
  return {
    id: row.id,
    scopeKey: row.scopeKey,
    appId: row.appId,
    agentSessionId: row.agentSessionId,
    conversationId: row.conversationId,
    threadId: row.threadId,
    runId: row.runId,
    state: row.state as LiveTurnState,
    pendingMessage: (row.pendingMessageJson ?? null) as Record<
      string,
      unknown
    > | null,
    stopAliasJids: Array.isArray(row.stopAliasJidsJson)
      ? (row.stopAliasJidsJson as string[])
      : [],
    requiredContinuationUserId: row.requiredContinuationUserId,
    retryCount: row.retryCount,
    nextCommandSeq: row.nextCommandSeq,
    workerInstanceId: row.workerInstanceId,
    leaseToken: row.leaseToken,
    fencingVersion: row.fencingVersion,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    endedAt: row.endedAt,
  };
}

export function toLiveAdmissionWorkItem(
  row: LiveAdmissionWorkItemRow,
): LiveAdmissionWorkItem {
  return {
    id: row.id,
    appId: row.appId,
    agentId: row.agentId,
    agentSessionId: row.agentSessionId,
    conversationId: row.conversationId,
    threadId: row.threadId,
    providerAccountId: row.providerAccountId,
    queueJid: row.queueJid,
    messageId: row.messageId,
    messageCursor: row.messageCursor,
    receiveOrder: row.receiveOrder,
    inboundOrigin:
      row.inboundEventId === null
        ? null
        : {
            appId: row.appId,
            eventId: row.inboundEventId,
            seq: row.inboundSeq!,
            providerId: row.inboundProviderId!,
            connectionId: row.inboundConnectionId!,
            rawChannelId: row.inboundRawChannelId!,
            rawThreadId: row.inboundRawThreadId,
          },
    consumedAt: row.consumedAt,
    consumedBy: row.consumedBy,
    committedAt: row.committedAt,
    attemptCount: row.attemptCount,
    senderUserId: row.senderUserId,
    senderDisplayName: row.senderDisplayName,
    idempotencyKey: row.idempotencyKey,
    state: row.state as LiveAdmissionWorkItem['state'],
    sourceKind: 'message',
    triggerDecision: (row.triggerDecisionJson ?? {}) as Record<string, unknown>,
    claimWorkerInstanceId: row.claimWorkerInstanceId,
    claimToken: row.claimToken,
    claimExpiresAt: row.claimExpiresAt,
    fencingVersion: row.fencingVersion,
    retryCount: row.retryCount,
    failureCount: row.failureCount,
    deferUntil: row.deferUntil,
    deferredReason: row.deferredReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    claimedAt: row.claimedAt,
    endedAt: row.endedAt,
  };
}
