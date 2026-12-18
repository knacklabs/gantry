import type { ProgressUpdateOptions } from '../../domain/types.js';
import {
  createLiveUxDispatcher,
  type LiveUxBinding,
} from '../../runtime/live-ux-dispatcher.js';
import { asProgressSink, asStreamingSink } from './channel-capability-ports.js';

type BoundChannel = Parameters<typeof asStreamingSink>[0];

export function createChannelWiringLiveUx(input: {
  findBoundChannel(
    jid: string,
    providerAccountId?: string,
  ): BoundChannel | undefined;
  findBinding(
    jid: string,
    providerAccountId?: string,
  ): LiveUxBinding | undefined;
  canStreamToJid(jid: string): boolean;
  logger: Parameters<typeof createLiveUxDispatcher>[0]['logger'];
}) {
  return {
    ...createLiveUxDispatcher({
      findBinding: input.findBinding,
      logger: input.logger,
    }),
    messageReceived(
      jid: string,
      messageId: string,
      turnId: string,
      options?: { providerAccountId?: string; threadId?: string },
    ) {
      const channel = input.findBoundChannel(jid, options?.providerAccountId);
      return channel?.liveUx?.messageReceived?.(
        jid,
        messageId,
        turnId,
        options,
      );
    },
    supportsStreaming(
      jid: string,
      options?: { providerAccountId?: string },
    ): boolean {
      const channel = input.findBoundChannel(jid, options?.providerAccountId);
      if (!channel || !input.canStreamToJid(jid)) return false;
      return asStreamingSink(channel) !== undefined;
    },
    supportsProgress(
      jid: string,
      options?: { providerAccountId?: string },
    ): boolean {
      const channel = input.findBoundChannel(jid, options?.providerAccountId);
      return channel ? asProgressSink(channel) !== undefined : false;
    },
    progressCardIdentity(
      jid: string,
      options?: ProgressUpdateOptions,
    ): string | undefined {
      const channel = input.findBoundChannel(jid, options?.providerAccountId);
      return channel
        ? asProgressSink(channel)?.progressCardIdentity?.(jid, options)
        : undefined;
    },
  };
}
