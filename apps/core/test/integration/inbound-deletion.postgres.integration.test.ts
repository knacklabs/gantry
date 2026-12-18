import fs from 'node:fs/promises';
import path from 'node:path';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PostgresCanonicalMessageRepository } from '@core/adapters/storage/postgres/repositories/canonical-message-repository.postgres.js';
import { PostgresMessageAttachmentRepository } from '@core/adapters/storage/postgres/repositories/message-attachment-repository.postgres.js';
import { PostgresInboundEventRepository } from '@core/adapters/storage/postgres/repositories/inbound-event-repository.postgres.js';
import { CanonicalMessageOpsService } from '@core/adapters/storage/postgres/services/canonical-message-ops-service.js';
import {
  DEFAULT_AGENT_ID,
  DEFAULT_APP_ID,
} from '@core/adapters/storage/postgres/seeds.js';
import { createChannelAttachmentDeletionHandler } from '@core/app/bootstrap/channel-wiring-attachment-deletion.js';
import { createInboundUnpackWiring } from '@core/app/bootstrap/inbound-unpack-wiring.js';
import { connectProviderAccountChannels } from '@core/channels/provider-account-channel-connect.js';
import type { ChannelOpts } from '@core/channels/channel-provider.js';
import type { Provider } from '@core/channels/provider-registry.js';
import { routeSlackDeletion } from '@core/channels/slack/slack-message-deletion.js';
import { routeDiscordDeletion } from '@core/channels/discord/message-deletion.js';
import { createInboundPersistence } from '@core/runtime/inbound-persistence.js';
import type {
  InboundAttemptContext,
  InboundUnpackedMessage,
} from '@core/domain/ports/inbound-events.js';
import { getTriggerPattern } from '@core/config/index.js';
import { removeProviderAttachment } from '@core/shared/provider-attachment-materialization.js';
import { createFakeChannelAdapter } from '../harness/fake-channel.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Audit: protects retry ownership through real direct routes, connection binding,
// held storage, handoff and attachment cleanup. Losing the guard or retaining
// only attachment scope strands held messages after an outage. Closest:
// channel-wiring.test.ts "rejects a failed durable deletion and coalesces its
// background retry" only covers marker calls, without the bound guard or DB.
// New table-driven owner; no production seam. Faults reject once, then call
// the real storage/filesystem owners; no fake supplies the asserted outcome.
// CI owns execution, including the pre-fix regression check.
// reason: Postgres integration cases require the CI database URL.
describe.runIf(hasPostgresIntegrationDatabase)('held deletion recovery', () => {
  let runtime: PostgresIntegrationRuntime;
  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'inbound_deletion',
    });
  }, 60_000);
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => runtime?.cleanup());

  const cases = (
    ['slack single', 'discord single', 'discord bulk'] as const
  ).flatMap((route) =>
    (['guard', 'marker', 'file'] as const).map((failure) => ({
      route,
      failure,
    })),
  );
  it.each(cases)(
    'retries a failed held-delete guard and eventually cleans existing attachments ($route, $failure)',
    async ({ route, failure }) => {
      const providerId = route.startsWith('slack') ? 'slack' : 'discord';
      const key = `${providerId}_${route.endsWith('bulk') ? 'bulk' : 'single'}_${failure}`;
      const accountId = `deletion_${key}`;
      const rawChannelId = `channel_${key}`;
      const chatJid = `${providerId === 'slack' ? 'sl' : 'dc'}:${rawChannelId}`;
      const messageIds = route.endsWith('bulk')
        ? ['message-b', 'message-a']
        : ['message-a'];
      const timestamp = new Date().toISOString();
      await runtime.repositories.providerAccounts.saveProviderAccount({
        id: accountId as never,
        appId: DEFAULT_APP_ID as never,
        agentId: DEFAULT_AGENT_ID as never,
        providerId: providerId as never,
        externalIdentityRef: { kind: 'provider_account', value: accountId },
        label: key,
        status: 'active',
        config: {},
        runtimeSecretRefs: {},
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      const routes = {
        [chatJid]: {
          name: key,
          folder: 'main_agent',
          agentId: DEFAULT_AGENT_ID,
          providerAccountId: accountId,
          trigger: '@Main',
          added_at: timestamp,
          requiresTrigger: false,
        },
      };
      const fault = new Error('Temporary deletion failure');
      let fileFailed = false;
      const reclaim = async (storageRef: string) => {
        if (failure === 'file' && !fileFailed) {
          fileFailed = true;
          throw fault;
        }
        await removeProviderAttachment({
          materializationRoot: runtime.artifactRoot,
          workspaceRoots: [process.cwd()],
          storageRef,
        });
      };
      const attachments = new PostgresMessageAttachmentRepository(
        runtime.service.db,
        reclaim,
      );
      const messages = new CanonicalMessageOpsService(
        new PostgresCanonicalMessageRepository(runtime.service.db),
      );
      const filePaths: string[] = [];
      for (const id of messageIds) {
        const storageRef = `provider-attachments/${key}-${id}.txt`;
        const filePath = path.join(
          runtime.artifactRoot,
          path.posix.basename(storageRef),
        );
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, 'Saved attachment');
        filePaths.push(filePath);
        await messages.storeMessage({
          id: `${key}-${id}`,
          external_message_id: id,
          chat_jid: chatJid,
          provider: providerId,
          providerAccountId: accountId,
          sender: 'sender',
          sender_name: 'Sender',
          content: 'Existing message',
          timestamp,
          attachments: [
            {
              id: `attachment-${key}-${id}`,
              kind: 'file',
              provider_fetch: {
                provider: providerId,
                kind: providerId === 'slack' ? 'file_id' : 'attachment_id',
                id: `file-${id}`,
              },
            },
          ],
        });
        // Canonical writers cannot mint provider refs. Use the resolver's real
        // identity-bound storage claim to attach already materialized bytes.
        const attachment = await attachments.getResolvableAttachment(
          `attachment-${key}-${id}`,
        );
        if (!attachment?.providerFetch)
          throw new Error('Missing attachment fetch identity');
        expect(
          await attachments.setStorageRefIfAbsent({
            attachmentId: attachment.id,
            expectedMessageId: attachment.messageId,
            expectedAppId: DEFAULT_APP_ID,
            expectedConversationId: attachment.conversationId,
            expectedProviderAccountId: accountId,
            expectedProviderFetch: attachment.providerFetch,
            storageRef,
          }),
        ).toMatchObject({ status: 'materialized' });
      }
      const inbox = new PostgresInboundEventRepository(runtime.service.db);
      const guardSpy = vi.spyOn(inbox, 'markHeldDeleted');
      if (failure === 'guard') guardSpy.mockRejectedValueOnce(fault);
      const markerSpy = vi.spyOn(
        attachments,
        'setDeletedAtByMessageExternalIds',
      );
      if (failure === 'marker') markerSpy.mockRejectedValueOnce(fault);
      const wiring = createInboundUnpackWiring({
        repository: () => inbox,
        destinations: () => [],
        worker: () => {
          throw new Error('Direct deletion must not start unpack work');
        },
      });
      const handler = createChannelAttachmentDeletionHandler(
        DEFAULT_APP_ID,
        () => attachments,
        { retryDelayMs: 5 },
      );
      let boundOpts: ChannelOpts | undefined;
      const provider: Provider = {
        id: providerId,
        label: providerId,
        jidPrefix: providerId === 'slack' ? 'sl:' : 'dc:',
        folderPrefix: `${providerId}_`,
        formatting: 'none',
        isGroupJid: () => true,
        isEnabled: () => true,
        setup: {
          envKeys: [],
          describe: () => providerId,
          run: async () => undefined,
        },
        create: async (opts) => {
          boundOpts = opts;
          return createFakeChannelAdapter(providerId);
        },
      };
      const connectedChannels: Parameters<
        typeof connectProviderAccountChannels
      >[0]['connectedChannels'] = [];
      await connectProviderAccountChannels({
        provider,
        appId: DEFAULT_APP_ID,
        runtimeSettings: {
          providerAccounts: {
            [accountId]: {
              provider: providerId,
              agentId: DEFAULT_AGENT_ID,
              runtimeSecretRefs: {},
            },
          },
          runtime: {},
        },
        channelOpts: {
          onMessage: async () => 'dropped',
          onChatMetadata: async () => {},
          conversationRoutes: () => routes,
          onMessageAttachmentsDeleted: handler,
        },
        inboundEnabled: true,
        connectedChannels,
        connectedChannelLeases: new Map(),
        inboundLeasePrefix: 'test:deletion',
        logger: { info: () => {}, warn: () => {} },
        bindInboundConnection: wiring.bind,
      });
      if (
        !boundOpts?.saveInboundEvent ||
        !boundOpts.onMessageAttachmentsDeleted
      )
        throw new Error('Missing bound deletion transport');
      try {
        for (const id of messageIds) {
          expect(
            await boundOpts.saveInboundEvent({
              appId: DEFAULT_APP_ID,
              providerId,
              connectionId: boundOpts.inboundConnectionId!,
              eventKey: id,
              kind: 'message',
              rawChannelId,
              rawThreadId: null,
              rawMessageId: id,
              payload: { text: 'Held message' },
              control: null,
            }),
          ).toMatchObject({ outcome: 'saved' });
        }
        const scope = {
          appId: DEFAULT_APP_ID,
          providerId,
          connectionId: boundOpts.inboundConnectionId!,
        };
        const [claimed] = await inbox.claimHeads({ scope, limit: 1 });
        const context: InboundAttemptContext = {
          origin: {
            ...scope,
            eventId: claimed.id,
            seq: claimed.seq,
            claimToken: claimed.claimToken,
            deadlineAt: claimed.deadlineAt,
            rawChannelId,
            rawThreadId: null,
          },
          signal: new AbortController().signal,
          remainingMs: () => Date.parse(claimed.deadlineAt) - Date.now(),
        };
        const value: InboundUnpackedMessage = {
          chatJid,
          message: {
            id: `held-${key}`,
            external_message_id: claimed.rawMessageId!,
            chat_jid: chatJid,
            provider: providerId,
            providerAccountId: accountId,
            sender: 'sender',
            sender_name: 'Sender',
            content: 'Held message',
            timestamp,
          },
          destinations: [
            {
              providerAccountId: accountId,
              agentId: DEFAULT_AGENT_ID,
              conversationId: chatJid,
              threadId: null,
            },
          ],
        };
        expect(
          await inbox.cacheUnpacked({
            ...context.origin,
            unpacked: { outcome: 'message', value },
          }),
        ).toEqual({ outcome: 'applied' });
        const deletion =
          providerId === 'slack'
            ? routeSlackDeletion(
                {
                  subtype: 'message_deleted',
                  channel: rawChannelId,
                  deleted_ts: messageIds[0],
                },
                routes,
                [accountId],
                boundOpts.onMessageAttachmentsDeleted,
              )
            : routeDiscordDeletion(
                {
                  t: route.endsWith('bulk')
                    ? 'MESSAGE_DELETE_BULK'
                    : 'MESSAGE_DELETE',
                  d: route.endsWith('bulk')
                    ? {
                        channel_id: rawChannelId,
                        ids: [...messageIds, messageIds[0]],
                      }
                    : { channel_id: rawChannelId, id: messageIds[0] },
                },
                new Map(),
                routes,
                [accountId],
                boundOpts.onMessageAttachmentsDeleted,
              );
        await expect(deletion).rejects.toBe(fault);
        await vi.waitFor(
          async () => {
            const held = await runtime.service.pool.query(
              'SELECT deleted FROM inbound_events WHERE app_id=$1 AND connection_id=$2',
              [DEFAULT_APP_ID, scope.connectionId],
            );
            expect(held.rows).toHaveLength(messageIds.length);
            expect(held.rows.every((row) => row.deleted === true)).toBe(true);
            for (const id of messageIds) {
              expect(
                await attachments.getResolvableAttachment(
                  `attachment-${key}-${id}`,
                ),
              ).toMatchObject({ deletedAt: expect.any(String) });
            }
            for (const filePath of filePaths)
              await expect(fs.stat(filePath)).rejects.toMatchObject({
                code: 'ENOENT',
              });
            expect(
              (
                await runtime.service.pool.query(
                  'SELECT id FROM message_attachment_deletion_markers WHERE provider_account_id=$1',
                  [accountId],
                )
              ).rows,
            ).toEqual([]);
          },
          { timeout: 5_000 },
        );
        const persistence = createInboundPersistence({
          appId: DEFAULT_APP_ID as never,
          repository: () => runtime.ops,
          getConversationRoutes: () => routes,
          getTriggerPattern,
          logger: { info: () => {}, warn: () => {}, error: () => {} },
        });
        expect(await persistence.handoff(value, context, inbox)).toEqual({
          outcome: 'applied',
        });
        expect(
          (await inbox.get(claimed.id, DEFAULT_APP_ID))?.routeReceipts,
        ).toEqual([
          {
            ...value.destinations[0],
            outcome: 'dropped',
            targetTurnId: null,
            commandId: null,
          },
        ]);
        expect(
          (
            await runtime.service.pool.query(
              'SELECT id FROM live_admission_work_items WHERE inbound_event_id=$1',
              [claimed.id],
            )
          ).rows,
        ).toEqual([]);
        expect(
          (
            await runtime.service.pool.query(
              'SELECT id FROM messages WHERE provider_account_id=$1 AND external_message_id=$2',
              [accountId, claimed.rawMessageId],
            )
          ).rows,
        ).toHaveLength(1);
        expect(guardSpy).toHaveBeenCalled();
        if (failure === 'file') expect(fileFailed).toBe(true);
      } finally {
        await Promise.all(
          connectedChannels.map(({ channel }) => channel.disconnect()),
        );
        await wiring.shutdown();
      }
    },
  );
});
