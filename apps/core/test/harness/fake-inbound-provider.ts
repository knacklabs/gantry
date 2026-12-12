import type {
  ChannelAdapter,
  ChannelOpts,
} from '@core/channels/channel-provider.js';
import type { Provider } from '@core/channels/provider-registry.js';
import type { InboundEventCodec } from '@core/domain/ports/inbound-events.js';
import { createFakeChannelAdapter } from './fake-channel.js';

/** Only the external transport is fake: classification and saving are host code. */
export function createFakeInboundProvider(
  codec: InboundEventCodec,
  id = 'slack',
) {
  const connections: Array<{
    channel: ChannelAdapter;
    acknowledgements: unknown[];
    receive(payload: unknown): Promise<void>;
  }> = [];
  const provider: Provider = {
    id,
    label: id,
    jidPrefix: `${id}:`,
    folderPrefix: `${id}_`,
    formatting: 'none',
    isGroupJid: () => true,
    isEnabled: () => true,
    setup: { envKeys: [], describe: () => id, run: async () => undefined },
    async create(opts: ChannelOpts) {
      const channel = createFakeChannelAdapter(id);
      channel.inboundCodec = codec;
      let inbound = false;
      const connect = channel.connect.bind(channel);
      channel.connect = async (options) => {
        await connect(options);
        inbound = options?.inbound ?? true;
      };
      const acknowledgements: unknown[] = [];
      connections.push({
        channel,
        acknowledgements,
        async receive(payload) {
          if (
            !opts.appId ||
            !opts.inboundConnectionId ||
            !opts.saveInboundEvent
          )
            throw new Error('Inbound transport has no bound saver');
          const classified = codec.classify(payload, {
            appId: opts.appId,
            providerId: id,
            connectionId: opts.inboundConnectionId,
          });
          if (classified.outcome !== 'unsupported') {
            const saved = await opts.saveInboundEvent(classified.event);
            if (saved.outcome !== 'saved' && saved.outcome !== 'duplicate')
              throw new Error('Inbound save was rejected');
          }
          acknowledgements.push(payload);
        },
      });
      return channel;
    },
  };
  return { provider, connections };
}
