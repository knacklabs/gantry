import {
  extractSessionCommand,
  isSessionCommandAllowed,
} from '../application/sessions/session-command-parse.js';
import { agentIdForFolder } from '../domain/agent/agent-folder-id.js';
import type {
  InboundControl,
  InboundDestination,
  InboundEvent,
  InboundEventCodec,
  InboundEventRepository,
  InboundUnpackResult,
} from '../domain/ports/inbound-events.js';
import type { LiveTurnCommandNotifier } from '../domain/ports/live-turns.js';
import {
  executeSessionStop,
  sessionCommandDenied,
} from '../session/session-commands.js';
import { parseAgentThreadQueueKey } from '../shared/thread-queue-key.js';
import { createSenderCommandPolicy } from './group-session-command-state.js';
import { createInboundRouting } from './inbound-routing.js';
import type { InboundUnpackLoopDeps } from './inbound-unpack-loop.js';

type StopPlan = Extract<InboundUnpackResult, { outcome: 'stop' }>;
type ControlDeps = Parameters<typeof createInboundRouting>[0] & {
  codec: InboundEventCodec;
  accountIds: readonly string[];
  controlRepository: InboundEventRepository;
  notifier: LiveTurnCommandNotifier;
  jidForProviderExternalId(providerId: string, externalId: string): string;
  getTriggerPattern(trigger: string): RegExp;
  bindings(): {
    providerAccountId?: string;
    jid: string;
    threadId?: string;
    agentFolder: string;
    approvers: readonly string[];
  }[];
  reply(destination: InboundDestination, text: string): Promise<void>;
};

function commandText(control: InboundControl) {
  const text = control.text.trim();
  // An addressed command has an entity covering the full token.
  if (
    Array.isArray(control.entities) &&
    control.entities.some(
      (entity) =>
        entity?.type === 'bot_command' &&
        entity.offset === 0 &&
        entity.length === text.length,
    ) &&
    /^\/stop@\w+$/.test(text)
  )
    return '/stop';
  return text;
}

function selectStop(
  deps: ControlDeps,
  event: InboundEvent,
  control: InboundControl,
): StopPlan | null {
  const routes = deps.getConversationRoutes();
  const { routesForChat } = createInboundRouting({
    ...deps,
    getConversationRoutes: () => routes,
  });
  const jid = deps.jidForProviderExternalId(
    event.providerId,
    event.rawChannelId,
  );
  const candidates = new Map<string, string | null>([[jid, event.rawThreadId]]);
  // Discord supplies the thread itself as channel id. Its parent is unknown
  // until ordinary decode. Only an exact parent/thread handoff can use a cutoff.
  if (
    event.providerId === 'discord' &&
    (!event.rawThreadId || event.rawThreadId === event.rawChannelId)
  ) {
    candidates.set(jid, null);
    for (const key of Object.keys(routes)) {
      const { chatJid } = parseAgentThreadQueueKey(key);
      if (chatJid.startsWith('dc:') && chatJid !== jid)
        candidates.set(chatJid, event.rawChannelId);
    }
  }
  const bindings = deps.bindings();
  const text = commandText(control);
  const destinations: StopPlan['destinations'] = [];
  let stop = extractSessionCommand(text, /^$/)?.kind === 'stop';
  for (const [conversationId, threadId] of candidates) {
    for (const providerAccountId of deps.accountIds) {
      for (const route of routesForChat(
        conversationId,
        threadId,
        providerAccountId,
      )) {
        if (
          extractSessionCommand(text, deps.getTriggerPattern(route.trigger))
            ?.kind !== 'stop'
        )
          continue;
        stop = true;
        const agentId = route.agentId ?? agentIdForFolder(route.folder);
        if (
          control.routeSelector &&
          ![agentId, route.folder, route.trigger, providerAccountId].includes(
            control.routeSelector,
          )
        )
          continue;
        const matching = bindings.filter(
          (binding) =>
            binding.providerAccountId === providerAccountId &&
            binding.jid === conversationId &&
            binding.agentFolder === route.folder &&
            (!binding.threadId || binding.threadId === threadId),
        );
        const exact = matching.filter((binding) => binding.threadId);
        const allowed = isSessionCommandAllowed(
          false,
          (exact.length ? exact : matching).some((binding) =>
            binding.approvers.includes(control.actorId),
          ),
        );
        if (
          !allowed &&
          !createSenderCommandPolicy({
            chatJid: conversationId,
            group: route,
            triggerPattern: deps.getTriggerPattern(route.trigger),
          }).canSenderInteract({
            sender: control.actorId,
            content: text,
            is_from_me: false,
          })
        )
          continue;
        destinations.push({
          conversationId,
          providerAccountId,
          agentId,
          threadId,
          allowed,
        });
      }
    }
  }
  if (!stop) return null;
  const authorised = destinations.filter((destination) => destination.allowed);
  return {
    outcome: 'stop',
    destinations: authorised.length ? authorised : destinations,
  };
}

export function createInboundControl(
  deps: ControlDeps,
): InboundUnpackLoopDeps['control'] {
  const inbox = deps.controlRepository;
  return async (event, context) => {
    const { origin } = context;
    const live = () => !context.signal.aborted && context.remainingMs() > 0;
    if (event.deleted) return { outcome: 'applied' };
    let plan = event.unpacked;
    if (!plan) {
      const control = deps.codec.readControl(event) ?? event.control;
      if (!control) return { outcome: 'unpack' };
      plan = selectStop(deps, event, control);
      if (!plan) return { outcome: 'unpack' };
      // Freeze fan-out before the first transaction. A retry can finish a partial
      // fan-out without discovering a newly configured account or agent.
      const cached = await inbox.cacheUnpacked({ ...origin, unpacked: plan });
      if (cached.outcome === 'stale_claim') return cached;
      if (cached.outcome === 'deleted') return { outcome: 'applied' };
    }
    if (plan.outcome !== 'stop') return { outcome: 'unpack' };
    const targets = plan.destinations;
    if (!targets.length) return { outcome: 'applied' };
    let stale = false;
    const record = async () => {
      let stopped = false;
      for (const { allowed, ...destination } of targets) {
        if (!live()) {
          stale = true;
          break;
        }
        const result = allowed
          ? await inbox.recordStop({
              origin,
              scope: { ...origin, ...destination },
            })
          : await inbox.recordRouteReceipt({
              ...origin,
              receipt: {
                ...destination,
                outcome: 'refused',
                targetTurnId: null,
                commandId: null,
              },
            });
        if (result.outcome === 'stale_claim') {
          stale = true;
          break;
        }
        const { targetTurnId, commandId } = result.receipt;
        if (targetTurnId && commandId && live()) {
          stopped = true;
          await deps.notifier.notifyLiveTurnCommand({
            liveTurnId: targetTurnId,
            commandId,
          });
        }
      }
      return stopped;
    };
    const reply = async (text: string) => {
      if (!stale && live() && !event.routeReceipts.length) {
        const destination = targets[0];
        await deps.reply(
          {
            ...destination,
            conversationId: deps.jidForProviderExternalId(
              event.providerId,
              event.rawChannelId,
            ),
            threadId: event.rawThreadId,
          },
          text,
        );
      }
    };
    if (targets[0].allowed) await executeSessionStop(record, reply);
    else {
      await record();
      await reply(sessionCommandDenied);
    }
    return stale ? { outcome: 'stale_claim' } : { outcome: 'applied' };
  };
}
