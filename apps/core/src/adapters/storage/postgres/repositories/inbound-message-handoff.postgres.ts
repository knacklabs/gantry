import { and, eq, sql } from 'drizzle-orm';
import type { NewMessage } from '../../../../domain/repositories/domain-types.js';
import type {
  InboundDestination,
  InboundRouteReceipt,
} from '../../../../domain/ports/inbound-events.js';
import type { LiveAdmissionWorkItemEnqueueResult } from '../../../../domain/ports/live-turns.js';
import { agentIdForFolder as normalizeAgentIdForFolder } from '../../../../domain/agent/agent-folder-id.js';
import { normalizeProviderId } from '../../../../channels/provider-registry.js';
import { inboundEventsPostgres as events } from '../schema/inbound-events.js';
import { readInboundStopCutoff } from './canonical-router-state-repository.postgres.js';
import { findLiveAdmissionReplay } from './live-admission-work-item-repository.postgres.js';
import {
  type CanonicalExecutor,
  providerIdForJid,
} from './canonical-graph-repository.postgres.js';
import {
  liveAdmissionWorkItemId,
  liveAdmissionIdempotencyKey,
  messageIdFor,
} from './canonical-message-repository-identifiers.js';
import type { MessageLiveAdmissionInput } from './canonical-message-repository.postgres.js';

import type { RemovedProviderAttachment } from './provider-attachment-cleanup.postgres.js';

export interface MessageSaveWithExecutorResult {
  liveAdmissionResult: LiveAdmissionWorkItemEnqueueResult | undefined;
  removedProviderStorageRefs: RemovedProviderAttachment[];
}

// Throwing rolls back canonical writes as well as the admission and route receipt.
export class InboundHandoffAborted extends Error {
  constructor(readonly result: LiveAdmissionWorkItemEnqueueResult | undefined) {
    super('Inbound handoff did not commit');
  }
}

type SaveOptions = {
  liveAdmission?: MessageLiveAdmissionInput & { stopped?: boolean };
};
export async function saveGuardedInboundHandoff(
  tx: CanonicalExecutor,
  msg: NewMessage,
  options: SaveOptions,
  save: (options: SaveOptions) => Promise<MessageSaveWithExecutorResult>,
): Promise<MessageSaveWithExecutorResult> {
  const admission = options.liveAdmission;
  if (!admission?.inboundOrigin) return save(options);
  const origin = admission.inboundOrigin;
  const empty = {
    liveAdmissionResult: undefined,
    removedProviderStorageRefs: [],
  };
  const remaining = Math.floor(Date.parse(origin.deadlineAt) - Date.now());
  if (!(remaining > 0)) return empty;
  await tx.execute(
    sql`select set_config('statement_timeout', ${String(remaining)}, true), set_config('lock_timeout', ${String(remaining)}, true)`,
  );
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`live_admission_active_backlog:${admission.appId}`}))`,
  );
  await tx.execute(
    sql`select set_config('statement_timeout', greatest(1, floor(extract(epoch from (${origin.deadlineAt}::timestamptz - clock_timestamp())) * 1000))::text, true), set_config('lock_timeout', greatest(1, floor(extract(epoch from (${origin.deadlineAt}::timestamptz - clock_timestamp())) * 1000))::text, true)`,
  );
  await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(eq(events.id, origin.eventId), eq(events.appId, admission.appId)),
    )
    .for('update');
  const fence = and(
    eq(events.id, origin.eventId),
    eq(events.appId, admission.appId),
    eq(events.state, 'claimed'),
    eq(events.claimToken, origin.claimToken),
    eq(events.deadlineAt, origin.deadlineAt),
    sql`${events.deadlineAt} > clock_timestamp() AND ${events.claimExpiresAt} > clock_timestamp()`,
  );
  const [event] = await tx.select().from(events).where(fence);
  if (!event) return empty;
  if (
    origin.appId !== admission.appId ||
    origin.providerId !== event.providerId ||
    origin.connectionId !== event.connectionId ||
    origin.seq !== event.seq ||
    origin.rawChannelId !== event.rawChannelId ||
    origin.rawThreadId !== event.rawThreadId
  )
    throw new Error('Inbound origin does not match the saved event');
  const providerAccountId =
    msg.providerAccountId?.trim() || admission.providerAccountId?.trim();
  const agentId = admission.agentId
    ? normalizeAgentIdForFolder(admission.agentId)
    : null;
  if (
    !providerAccountId ||
    !agentId ||
    msg.is_from_me ||
    msg.is_bot_message ||
    normalizeProviderId(msg.provider ?? providerIdForJid(msg.chat_jid)) !==
      event.providerId
  )
    throw new Error('Inbound handoff requires an inbound destination');
  const destination = {
    providerAccountId,
    agentId,
    conversationId: msg.chat_jid,
    threadId: msg.thread_id ?? null,
  };
  const matches = (item: InboundDestination) =>
    item.providerAccountId === destination.providerAccountId &&
    item.agentId === destination.agentId &&
    item.conversationId === destination.conversationId &&
    item.threadId === destination.threadId;
  // Replay is checked before canonical parts or attachments can be replaced.
  if (event.routeReceipts.some(matches)) return empty;
  if (
    !event.deleted &&
    (event.unpacked?.outcome !== 'message' ||
      !event.unpacked.value.destinations.some(matches))
  )
    throw new Error('Inbound destination was not saved with the decode');
  const replay = event.deleted
    ? null
    : await findLiveAdmissionReplay(
        tx,
        liveAdmissionWorkItemId(
          admission.appId,
          messageIdFor(msg.chat_jid, msg.id, providerAccountId),
          providerAccountId,
          agentId,
        ),
        liveAdmissionIdempotencyKey(
          msg,
          admission.appId,
          event.providerId,
          providerAccountId,
          agentId,
        ),
      );
  const cutoff =
    event.deleted || replay
      ? undefined
      : await readInboundStopCutoff(tx, { ...origin, ...destination });
  const stopped = cutoff !== undefined && event.seq < cutoff;
  const result: MessageSaveWithExecutorResult = event.deleted
    ? empty
    : replay
      ? {
          liveAdmissionResult: { outcome: 'replayed', item: replay },
          removedProviderStorageRefs: [],
        }
      : await save({
          liveAdmission: { ...admission, providerAccountId, stopped },
        });
  if (result.liveAdmissionResult?.outcome === 'overloaded')
    throw new InboundHandoffAborted(result.liveAdmissionResult);
  const receipt: InboundRouteReceipt = {
    ...destination,
    outcome: event.deleted ? 'dropped' : stopped ? 'stopped' : 'admitted',
    targetTurnId: null,
    commandId: null,
  };
  const written = await tx
    .update(events)
    .set({ routeReceipts: [...event.routeReceipts, receipt] })
    .where(fence)
    .returning({ id: events.id });
  if (!written.length) throw new InboundHandoffAborted(undefined);
  return result;
}
