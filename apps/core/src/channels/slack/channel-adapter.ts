import { logger } from '../../infrastructure/logging/logger.js';
import { ChannelOpts } from '../channel-provider.js';
import { getProviderRuntimeSecret } from '../provider-runtime-secrets.js';
import { SlackChannelDelivery } from './channel-delivery.js';
import { SLACK_LIVE_UX_CAPABILITY } from './live-ux.js';
import type {
  ContentCanvasAction,
  ContentCanvasResult,
} from '../../shared/content-canvas.js';
import type { LiveUxOperationOptions } from '../../domain/channel-live-ux.js';
import type { StreamingChunkResult } from '../../domain/messages/streaming-chunk-result.js';
import type {
  MessageDeliveryResult,
  MessageSendOptions,
  StreamingChunkOptions,
} from '../../domain/types.js';
import { slackThreadTsFromThreadId } from './thread-ts.js';
import {
  prepareSlackPermissionCardSend,
  slackPermissionApproverIds,
} from './permission-approval-delivery.js';

export class SlackChannel extends SlackChannelDelivery {
  name = 'slack';
  readonly liveUx = SLACK_LIVE_UX_CAPABILITY;

  /** Shows "is thinking…" in the reply thread, or clears it. */
  async setTyping(
    jid: string,
    isTyping: boolean,
    options: LiveUxOperationOptions = {},
  ): Promise<void> {
    const channelId = this.parseJid(jid)?.channelId;
    // A direct message outside a thread has no thread to show the line in, and
    // Slack would open a new one for it.
    const threadTs = slackThreadTsFromThreadId(options.threadId);
    if (!this.app || !channelId || !threadTs) return;
    if (isTyping) await this.threadStatus.thinking(channelId, threadTs);
    else await this.threadStatus.clear(channelId, threadTs);
  }

  async sendMessage(
    jid: string,
    text: string,
    options: MessageSendOptions = {},
  ): Promise<MessageDeliveryResult | void> {
    const result = await super.sendMessage(jid, text, options);
    if (!options.replaceMessageId && !options.requireProviderReceipt)
      this.markReplyPosted(jid, options);
    return result;
  }

  async sendStreamingChunk(
    jid: string,
    text: string,
    options: StreamingChunkOptions = {},
  ): Promise<StreamingChunkResult> {
    const result = await super.sendStreamingChunk(jid, text, options);
    if (result) this.markReplyPosted(jid, options);
    return result;
  }

  /**
   * Notes that the turn replied, so the heartbeat stops marking the thread as
   * processing. Slack does not end the status itself: turn end sets it active.
   */
  private markReplyPosted(
    jid: string,
    options: {
      threadId?: string;
      replyTo?: { providerRef?: string | null };
    },
  ): void {
    const channelId = this.parseJid(jid)?.channelId;
    if (!channelId) return;
    for (const ref of [options.threadId, options.replyTo?.providerRef])
      this.threadStatus.replyPosted(channelId, slackThreadTsFromThreadId(ref));
  }

  preparePermissionCardSend(
    jid: string,
    _text: string,
    options: MessageSendOptions & {
      permissionCardView: NonNullable<MessageSendOptions['permissionCardView']>;
    },
  ) {
    if (!this.interactionCallbacksEnabled || !this.app) {
      throw new Error('Slack approval surface is unavailable.');
    }
    const parsed = this.parseJid(jid);
    if (!parsed) throw new Error('Slack conversation is invalid.');
    return prepareSlackPermissionCardSend({
      app: this.app,
      channelId: parsed.channelId,
      approverUserIds: slackPermissionApproverIds(
        this.opts.runtimeSettings,
        this.opts.providerAccountId,
        parsed.channelId,
      ),
      options,
    });
  }

  executeCanvasAction(
    conversationJid: string,
    action: ContentCanvasAction,
  ): Promise<ContentCanvasResult> {
    return this.canvasService.executeCanvasAction(conversationJid, action);
  }
}

export async function createSlackChannel(
  opts: ChannelOpts,
): Promise<SlackChannel | null> {
  const settings = opts.runtimeSettings?.();
  const botToken = await getProviderRuntimeSecret({
    providerId: 'slack',
    providerAccountId: opts.providerAccountId ?? '',
    key: 'bot_token',
    settings,
    secrets: opts.runtimeSecrets,
  });
  const appToken = await getProviderRuntimeSecret({
    providerId: 'slack',
    providerAccountId: opts.providerAccountId ?? '',
    key: 'app_token',
    settings,
    secrets: opts.runtimeSecrets,
  });
  if (!botToken || !appToken) {
    logger.warn('Slack: SLACK_BOT_TOKEN and SLACK_APP_TOKEN are required');
    return null;
  }

  return new SlackChannel(botToken, appToken, opts);
}
