import { agentIdForFolder } from '../../domain/agent/agent-folder-id.js';
import { createDurableChannelInbound } from './durable-inbound-messages.js';
import type { createInboundPersistence } from '../../runtime/inbound-persistence.js';
import type {
  InboundConnectionScope,
  InboundEventCodec,
  InboundEventRepository,
  InboundEventSaver,
  SlackReplay,
  SlackTimeline,
  InboundSaveResult,
  InboundHeldDeleteScope,
  InboundDestination,
  InboundUnpackResult,
} from '../../domain/ports/inbound-events.js';
import {
  createInboundUnpackLoop,
  type InboundUnpackLoopDeps,
} from '../../runtime/inbound-unpack-loop.js';

export interface InboundUnpackWiringDeps {
  repository(): InboundEventRepository;
  destinations(
    chatJid: string,
    threadId: string | null,
    accountIds: readonly string[],
  ): InboundDestination[];
  worker(
    scope: InboundConnectionScope,
    codec: InboundEventCodec,
  ): Omit<InboundUnpackLoopDeps, 'scope' | 'codec' | 'repository'>;
}

interface Connection {
  connectionId: string;
  save: InboundEventSaver;
  slackReplay?: SlackReplay;
  markHeldDeleted(
    raw: Pick<InboundHeldDeleteScope, 'rawChannelId' | 'rawMessageIds'>,
  ): Promise<number>;
  start(codec: InboundEventCodec): void;
  recover(): Promise<void>;
  shutdown(): Promise<void>;
}

/** Connection-local ordering surrounds storage only, never provider lookups. */
export function createInboundUnpackWiring(deps: InboundUnpackWiringDeps) {
  const connections = new Map<string, Connection>();
  function bind(
    scope: InboundConnectionScope,
    accountIds: readonly string[],
  ): Connection {
    const key = JSON.stringify(scope);
    const existing = connections.get(key);
    if (existing) return existing;
    let tail = Promise.resolve();
    let loop: ReturnType<typeof createInboundUnpackLoop> | undefined;
    let stopped = false;
    const shutdown = new AbortController();
    const ordered = <T>(operation: () => Promise<T>): Promise<T> => {
      const work = tail.then(async () => {
        if (stopped) throw new Error('Inbound connection is closed');
        return operation();
      });
      tail = work.then(
        () => undefined,
        () => undefined,
      );
      return work;
    };
    const save = (
      event: Parameters<InboundEventSaver>[0],
      policy?: Parameters<InboundEventSaver>[1],
      history?: SlackTimeline,
    ): Promise<InboundSaveResult> =>
      ordered(async () => {
        const interaction = typeof policy === 'object' ? policy : undefined;
        // Retain the FIFO position across a temporary storage failure. Transport
        // acknowledgement waits for this promise; shutdown leaves redelivery to it.
        while (!stopped) {
          try {
            if (interaction?.signal.aborted) return { outcome: 'invalid' };
            const repository = deps.repository();
            const scoped = { ...event, ...scope };
            const result = await (history
              ? repository.save(scoped, undefined, history)
              : interaction
                ? repository.save(scoped, interaction)
                : repository.save(scoped));
            if (result.outcome !== 'saved' && result.outcome !== 'duplicate')
              return result;
            void loop?.wake();
            void loop?.wakeControls();
            return result;
          } catch (error) {
            if (stopped || interaction || policy === 'propagate') throw error;
            await new Promise<void>((resolve) => {
              const finish = () => {
                clearTimeout(timer);
                shutdown.signal.removeEventListener('abort', finish);
                resolve();
              };
              const timer = setTimeout(finish, 100);
              shutdown.signal.addEventListener('abort', finish, { once: true });
              if (shutdown.signal.aborted) finish();
            });
          }
        }
        throw new Error('Inbound connection is closed');
      });
    let classify: InboundEventCodec['classify'] | undefined;
    const slackReplay: SlackReplay = {
      reconcile: (timelines, seed) =>
        ordered(() =>
          deps.repository().reconcileSlackReplay(scope, timelines, seed),
        ),
      read: (timeline) =>
        ordered(() => deps.repository().readSlackReplay(scope, timeline)),
      advance: (timeline, expected, next) =>
        ordered(() =>
          deps.repository().advanceSlackReplay(scope, timeline, expected, next),
        ),
      async save(timeline, message) {
        if (!classify) throw new Error('Inbound codec is not ready');
        if (!message || typeof message !== 'object')
          return { outcome: 'invalid' };
        // Conversation history omits the channel. Preserve any supplied channel so
        // the transaction can reject a mismatch with the requested timeline.
        const event = { channel: timeline.rawChannelId, ...message };
        const result = classify({ body: { event } }, scope);
        if (result.outcome === 'unsupported') return { outcome: 'unsupported' };
        if (result.outcome === 'malformed') return { outcome: 'invalid' };
        return save(result.event, 'propagate', timeline);
      },
    };
    const binding = {
      slackReplay,
      connectionId: scope.connectionId,
      save,
      markHeldDeleted: (
        raw: Pick<InboundHeldDeleteScope, 'rawChannelId' | 'rawMessageIds'>,
      ) =>
        ordered(() =>
          deps.repository().markHeldDeleted({
            ...raw,
            ...scope,
            rawMessageIds: [...new Set(raw.rawMessageIds)].sort(),
          }),
        ),
      start(codec: InboundEventCodec) {
        if (stopped) throw new Error('Inbound connection is closed');
        if (loop) return;
        classify = codec.classify.bind(codec);
        loop = createInboundUnpackLoop({
          ...deps.worker(scope, codec),
          scope,
          codec: {
            ...codec,
            classify: codec.classify.bind(codec),
            readControl: codec.readControl.bind(codec),
            unpack: async (event, context): Promise<InboundUnpackResult> => {
              // A question can resume a waiting turn even when ordinary routing is unavailable.
              if (codec.handleInboundQuestionReply) {
                const answer = await codec.handleInboundQuestionReply(
                  event,
                  context,
                );
                if (answer.outcome === 'handled') return { outcome: 'dropped' };
                if (answer.outcome !== 'not_a_question')
                  throw new Error('Question reply claim expired');
              }
              const result = await codec.unpack(event, context);
              if (result.outcome === 'dropped' || result.outcome === 'stop')
                return result;
              if (context.signal.aborted || context.remainingMs() <= 0)
                return result;
              if (result.outcome === 'question_reply') {
                if (!codec.handleInboundQuestionReply)
                  throw new Error('Missing question reply handler');
                const answer = await codec.handleInboundQuestionReply(
                  result.reply,
                  context,
                );
                if (answer.outcome === 'handled') return { outcome: 'dropped' };
                if (answer.outcome !== 'not_a_question')
                  throw new Error('Question reply claim expired');
              }
              const { chatJid, message } =
                result.outcome === 'message'
                  ? result.value
                  : {
                      chatJid: result.fallback.chat_jid,
                      message: result.fallback,
                    };
              return {
                outcome: 'message',
                value: {
                  chatJid,
                  message,
                  destinations: deps.destinations(
                    chatJid,
                    message.thread_id ?? null,
                    accountIds,
                  ),
                },
              };
            },
          },
          repository: deps.repository(),
        });
        void loop.wake();
        void loop.wakeControls();
      },
      async recover() {
        await Promise.all([loop?.wake(), loop?.wakeControls()]);
      },
      async shutdown() {
        if (stopped) return;
        stopped = true;
        shutdown.abort();
        await loop?.shutdown();
        connections.delete(key);
      },
    };
    connections.set(key, binding);
    return binding;
  }
  return {
    bind,
    async recover() {
      await Promise.all(
        [...connections.values()].map((value) => value.recover()),
      );
    },
    async shutdown() {
      await Promise.all(
        [...connections.values()].map((value) => value.shutdown()),
      );
    },
  };
}

/** Select routes once, before caching, so restart keeps the same fan-out. */
export function createChannelInboundUnpackWiring(
  deps: Omit<InboundUnpackWiringDeps, 'destinations'>,
  persistence: ReturnType<typeof createInboundPersistence>,
) {
  return createInboundUnpackWiring({
    ...deps,
    worker: (scope, codec) => {
      const worker = deps.worker(scope, codec);
      return {
        ...worker,
        handoff: (event, unpacked, context) => {
          if (unpacked.outcome === 'message')
            return persistence.handoff(
              unpacked.value,
              context,
              deps.repository(),
            );
          if (unpacked.outcome === 'dropped')
            return Promise.resolve({ outcome: 'applied' });
          return worker.handoff(event, unpacked, context);
        },
      };
    },
    destinations: (chatJid, threadId, accountIds) =>
      accountIds.flatMap((providerAccountId) =>
        persistence
          .routesForChat(chatJid, threadId, providerAccountId)
          .map((route) => ({
            providerAccountId,
            agentId: route.agentId ?? agentIdForFolder(route.folder),
            conversationId: chatJid,
            threadId,
          })),
      ),
  });
}

/** Keep compatibility recovery separate from raw-codec connection scopes. */
export function createChannelInboundWiring(
  input: Omit<
    Parameters<typeof createDurableChannelInbound>[0],
    'repository'
  > & {
    repository: () => InboundEventRepository;
    unpack?: Omit<InboundUnpackWiringDeps, 'destinations'>;
    persistence: ReturnType<typeof createInboundPersistence>;
    persistenceQueue: { waitForIdle(timeoutMs: number): Promise<boolean> };
  },
) {
  const durable = createDurableChannelInbound(input);
  // Ordinary message codecs need only persistence. Connections that handle
  // controls, question replies or local files supply those handlers above.
  const unpack = createChannelInboundUnpackWiring(
    input.unpack ?? {
      repository: input.repository,
      worker() {
        const unexpected = async (): Promise<never> => {
          throw new Error('Expected an ordinary inbound message.');
        };
        return {
          controlRepository: input.repository(),
          handoff: unexpected,
          control: unexpected,
          reclaim: async () => {},
          warn: (message) => input.warn({}, message),
        };
      },
    },
    input.persistence,
  );
  return {
    onMessage: durable.onMessage,
    track: durable.track,
    clear: durable.clear,
    bind: unpack.bind,
    recover: async () => {
      await Promise.all([durable.recover(), unpack.recover()]);
    },
    async drain() {
      await unpack.shutdown();
      if (!(await input.persistenceQueue.waitForIdle(5_000)))
        input.warn(
          {},
          'Timed out waiting for channel persistence queue to drain',
        );
    },
  };
}
