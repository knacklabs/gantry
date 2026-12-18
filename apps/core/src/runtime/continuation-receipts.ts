import type { ChannelLiveUxCapability, NewMessage } from '../domain/types.js';

type ReactionTarget = {
  messageRef: string;
  threadId?: string;
  messageIndex: number;
};

export function latestReactionTarget(
  messages: readonly NewMessage[] | undefined,
): ReactionTarget | undefined {
  if (!messages) return undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const messageRef = message?.external_message_id;
    if (messageRef && !messageRef.startsWith('external-ingress:')) {
      return {
        messageRef,
        messageIndex: index,
        ...(message.thread_id ? { threadId: message.thread_id } : {}),
      };
    }
  }
  return undefined;
}

export async function acknowledgeContinuationReceipt(input: {
  jid: string;
  message: NewMessage;
  turnId: string;
  onError: (error: unknown) => void;
  messageReceived?: ChannelLiveUxCapability['messageReceived'];
  options?: { providerAccountId?: string; threadId?: string };
  addReaction?: (
    jid: string,
    messageRef: string,
    emoji: string,
    options?: { providerAccountId?: string; threadId?: string },
  ) => Promise<void>;
}): Promise<void> {
  const received = input.messageReceived?.(
    input.jid,
    input.message.id,
    input.turnId,
    input.options,
  );
  if (received) return received;
  if (!input.addReaction) return;
  const target = latestReactionTarget([input.message]);
  if (!target) return;
  const options = target.threadId
    ? { ...input.options, threadId: target.threadId }
    : input.options;
  // A slow provider must not hold up the next input check.
  void input
    .addReaction(input.jid, target.messageRef, 'seen', options)
    .catch(input.onError);
}
