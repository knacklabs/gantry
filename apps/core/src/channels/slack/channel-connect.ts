import { App, SocketModeReceiver } from '@slack/bolt';

import type { InboundEventCodec } from '../../domain/ports/inbound-events.js';
import type { ChannelOpts } from '../channel-provider.js';
import { historyCoverageInboundCallbacks } from '../conversation-history-coverage-lifecycle.js';
import { logger } from '../../infrastructure/logging/logger.js';

// SocketModeClient emits this transport event synchronously when the active
// WebSocket closes, before its delayed reconnect and gateway discovery begin.
export const SLACK_SOCKET_MODE_RECONNECT_EVENT = 'close' as const;
export const SLACK_SOCKET_MODE_CONNECTED_EVENT = 'connected' as const;
export const SLACK_SOCKET_MODE_DISCONNECTED_EVENT = 'disconnected' as const;

export async function connectSlackApp(input: {
  botToken: string;
  appToken: string;
  inboundEnabled: boolean;
  opts: ChannelOpts;
  codec: InboundEventCodec;
  interactionCallbacksEnabled: boolean;
  registerBoltHandlers: (app: App) => void;
}): Promise<{
  app: App;
  botUserId: string | null;
  deactivateInbound: () => void;
}> {
  const receiver = new SocketModeReceiver({ appToken: input.appToken });
  const app = new App({
    token: input.botToken,
    receiver,
  });
  const { onInboundStateChange, onDispatchFailure } =
    historyCoverageInboundCallbacks(input.opts);
  let inboundActive = false;
  let inboundTerminal = false;
  const deactivateInbound = (terminal = false) => {
    if (!input.inboundEnabled) return;
    if (terminal) inboundTerminal = true;
    onInboundStateChange(false);
    if (!inboundActive) return;
    inboundActive = false;
    onDispatchFailure();
  };
  if (input.inboundEnabled || input.interactionCallbacksEnabled) {
    let reconnectNeedsRefence = false;
    receiver.client.on(SLACK_SOCKET_MODE_RECONNECT_EVENT, () => {
      reconnectNeedsRefence = true;
      deactivateInbound();
    });
    receiver.client.on(SLACK_SOCKET_MODE_DISCONNECTED_EVENT, () => {
      reconnectNeedsRefence = true;
      deactivateInbound();
    });
    receiver.client.on(SLACK_SOCKET_MODE_CONNECTED_EVENT, () => {
      if (!input.inboundEnabled || inboundTerminal) return;
      if (reconnectNeedsRefence) {
        reconnectNeedsRefence = false;
        onDispatchFailure();
      }
      inboundActive = true;
      onInboundStateChange(true);
    });
    input.registerBoltHandlers(app);
    app.error(async (error: Error) => {
      if (input.inboundEnabled) onDispatchFailure();
      logger.error({ err: error }, 'Slack app error');
    });
    if (input.inboundEnabled) {
      const { saveInboundEvent, appId, inboundConnectionId } = input.opts;
      if (!saveInboundEvent || !appId || !inboundConnectionId)
        throw new Error('Slack requires a bound inbox connection');
      const scope = {
        appId,
        providerId: 'slack',
        connectionId: inboundConnectionId,
      };
      // Bolt auto-acks Events API requests before middleware. Replace its one
      // socket listener, delegating only direct events to the original.
      const client = receiver.client;
      const listeners = client.listeners('slack_event');
      if (listeners.length !== 1)
        throw new Error('Unexpected Slack Socket Mode listener count');
      const [dispatch] = listeners;
      client.off('slack_event', dispatch);
      client.on('slack_event', async (envelope) => {
        try {
          const classified = input.codec.classify(envelope, scope);
          if (classified.outcome === 'unsupported')
            return dispatch.call(client, envelope);
          const result = await saveInboundEvent(classified.event);
          if (result.outcome !== 'saved' && result.outcome !== 'duplicate')
            throw new Error('Slack inbox rejected the event');
          await envelope.ack();
        } catch {
          logger.warn('Slack receipt failed. Slack can retry this event.');
        }
      });
    }
    await app.start();
  }
  try {
    const auth = (await app.client.auth.test()) as {
      user_id?: string;
      user?: string;
      team?: string;
    };
    const botUserId = auth.user_id || auth.user || null;
    logger.info(
      {
        team: auth.team,
        botUserId,
        inbound: input.inboundEnabled,
        interactionCallbacks: input.interactionCallbacksEnabled,
      },
      !input.inboundEnabled
        ? 'Slack outbound delivery client initialized'
        : 'Slack Socket Mode connected',
    );
    return {
      app,
      botUserId,
      deactivateInbound: () => deactivateInbound(true),
    };
  } catch (err) {
    logger.warn({ err }, 'Slack auth.test failed after Socket Mode start');
    return {
      app,
      botUserId: null,
      deactivateInbound: () => deactivateInbound(true),
    };
  }
}
