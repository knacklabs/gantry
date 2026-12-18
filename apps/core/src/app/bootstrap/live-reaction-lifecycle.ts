import { parseAgentThreadQueueKey } from '../../shared/thread-queue-key.js';

type ReactionTarget = { jid: string; messageRef: string; threadId?: string };
type ReactionOptions =
  | { providerAccountId?: string; threadId?: string }
  | undefined;
type AddReaction = (
  jid: string,
  messageRef: string,
  emoji: string,
  options?: ReactionOptions,
) => Promise<void>;

/** The seen reaction stays on the message through the reply. */
export function createLiveReactionLifecycle(input: {
  addReaction?: AddReaction;
  options?: ReactionOptions;
}) {
  let target: ReactionTarget | null = null;
  const optionsFor = (current: ReactionTarget): ReactionOptions => {
    const { threadId: _inheritedThreadId, ...baseOptions } =
      input.options ?? {};
    return input.options || current.threadId
      ? {
          ...baseOptions,
          ...(current.threadId ? { threadId: current.threadId } : {}),
        }
      : undefined;
  };

  return {
    onFirstProgress: async (next: ReactionTarget) => {
      if (target) return;
      target = next;
      await input
        .addReaction?.(next.jid, next.messageRef, 'seen', optionsFor(next))
        .catch(() => undefined);
    },
  };
}

/**
 * The reaction setup for one queued turn: the account and thread of its queue
 * key, and the lifecycle hook that carries them. Production and tests use it.
 */
export function createQueueReactionLifecycle(input: {
  queueJid: string;
  addReaction?: AddReaction;
}) {
  const { providerAccountId, threadId } = parseAgentThreadQueueKey(
    input.queueJid,
  );
  const account =
    providerAccountId || threadId
      ? {
          ...(providerAccountId ? { providerAccountId } : {}),
          ...(threadId ? { threadId } : {}),
        }
      : undefined;
  const lifecycle = createLiveReactionLifecycle({
    addReaction: input.addReaction,
    options: account,
  });
  return { account, onFirstProgress: lifecycle.onFirstProgress };
}
