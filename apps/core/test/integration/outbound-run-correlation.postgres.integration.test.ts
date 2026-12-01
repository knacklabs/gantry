import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '@core/channels/register-builtins.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { quotePostgresIdentifier } from '@core/adapters/storage/postgres/storage-service.js';
import { createChannelWiring } from '@core/app/bootstrap/channel-wiring.js';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import type { ChannelAdapter } from '@core/channels/channel-provider.js';
import { getProvider } from '@core/channels/provider-registry.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { agentIdForFolder } from '@core/domain/agent/agent-folder-id.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;

maybeDescribe('outbound run correlation (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  let schema: string;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'outbound_run',
    });
    _setRuntimeStorageForTest(runtime.storageRuntime);
    schema = quotePostgresIdentifier(runtime.schemaName);
    // Observe the actual insert, before a later write could repair correlation.
    await runtime.service.pool.query(`
      CREATE TABLE ${schema}.message_insert_observations (message_id text, run_id text);
      CREATE FUNCTION ${schema}.observe_message_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.direction = 'outbound' THEN
          INSERT INTO ${schema}.message_insert_observations VALUES (NEW.id, NEW.run_id);
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER observe_message_insert BEFORE INSERT ON ${schema}.messages
      FOR EACH ROW EXECUTE FUNCTION ${schema}.observe_message_insert();
    `);
  });

  afterAll(async () => {
    await runtime?.cleanup();
  });

  it.each([false, true])(
    'a real runtime reply carries its run id from the first insert (streaming: %s)',
    async (streaming) => {
      const chatJid = `sl:C_RUN_PROOF_${streaming}`;
      const folder = 'main_agent';
      const providerAccountId = 'channel-providerAccount:default:slack';
      const visible: string[] = [];
      const streamed: string[] = [];
      const app = createRuntimeApp({
        opsRepository: runtime.ops,
        ensureCredentialBinding: async () => ({ created: false }),
        runAgent: async (_group, _input, _onProcess, onOutput) => {
          await onOutput?.({
            status: 'success',
            result: 'The challenge is answered.',
          });
          return { status: 'success', result: 'The challenge is answered.' };
        },
      });
      // Only the external transport and model are fake; wiring, runtime and DB are real.
      const channel: ChannelAdapter = {
        name: 'slack',
        connect: async () => {},
        disconnect: async () => {},
        isConnected: () => true,
        ownsJid: (jid) => jid === chatJid,
        sendMessage: async (_jid, text) => {
          visible.push(text);
          return { externalMessageId: `reply-${streaming}` };
        },
        ...(streaming
          ? {
              sendStreamingChunk: async (_jid: string, text: string) => {
                visible.push(text);
                streamed.push(text);
                return { externalMessageIds: [`reply-${streaming}`] };
              },
            }
          : {}),
      };
      const wiring = createChannelWiring(app, {
        opsRepository: runtime.ops,
        historyCoverage: runtime.repositories.conversationHistoryCoverage,
        providerIds: [
          {
            ...getProvider('slack')!,
            create: () => channel,
            isEnabled: () => true,
          },
        ],
      });
      app.setChannelRuntime({
        ...wiring,
        sendMessage: (jid, text, options) =>
          wiring.sendMessage(jid, text, {
            durability: 'best_effort',
            messageOptions: options,
          }),
      });
      const settings = createDefaultRuntimeSettings();
      settings.providerAccounts = {
        [providerAccountId]: {
          provider: 'slack',
          agentId: folder,
          label: 'Run proof',
          runtimeSecretRefs: {},
        },
      };
      await wiring.connectEnabledChannels(settings, { providerInbound: false });
      try {
        expect(wiring.supportsStreaming(chatJid, { providerAccountId })).toBe(
          streaming,
        );
        await app.registerGroup(chatJid, {
          name: 'Run proof',
          folder,
          providerAccountId,
          trigger: 'Gantry',
          added_at: new Date().toISOString(),
          requiresTrigger: false,
          conversationKind: 'channel',
          agentConfig: { model: 'opus' },
        });
        const context = await runtime.ops.getAgentTurnContext({
          agentFolder: folder,
          executionProviderId: 'anthropic:claude-agent-sdk',
          conversationJid: chatJid,
          providerAccountId,
          threadId: 'challenge-thread',
          hydrateMemory: false,
        });
        if (!context) throw new Error('Missing agent session');
        const runId = await runtime.ops.createSessionAgentRun({
          agentSessionId: context.agentSessionId,
          executionProviderId: 'anthropic:claude-agent-sdk',
          cause: 'message',
        });
        if (!runId) throw new Error('Missing agent run');
        const admitted = await runtime.ops.storeMessageWithLiveAdmission(
          {
            id: 'challenge',
            chat_jid: chatJid,
            providerAccountId,
            thread_id: 'challenge-thread',
            sender: 'person',
            sender_name: 'Person',
            content: 'Answer the challenge.',
            timestamp: new Date().toISOString(),
          },
          {
            appId: 'default',
            agentId: agentIdForFolder(folder),
            providerAccountId,
          },
        );
        if (!admitted || admitted.outcome === 'overloaded')
          throw new Error('Missing admission');
        await runtime.service.pool.query(
          `UPDATE ${schema}.live_admission_work_items SET defer_until = clock_timestamp() - interval '1 second' WHERE id = $1`,
          [admitted.item.id],
        );
        expect(
          await app.processGroupMessages(admitted.item.queueJid, {
            existingRunId: runId,
            admissionAppId: 'default',
          }),
        ).toBe(true);
        expect(visible.join('')).toContain('The challenge is answered.');
        if (streaming)
          expect(streamed.join('')).toContain('The challenge is answered.');
        const observations = await runtime.service.pool.query(
          `SELECT o.run_id FROM ${schema}.message_insert_observations o JOIN ${schema}.messages m ON m.id = o.message_id WHERE m.external_ref_json->>'chat_jid' = $1`,
          [chatJid],
        );
        expect(observations.rows.length).toBeGreaterThan(0);
        expect(observations.rows.every((row) => row.run_id === runId)).toBe(
          true,
        );
        const saved = await runtime.service.pool.query(
          `SELECT * FROM ${schema}.messages WHERE direction = 'outbound' AND external_ref_json->>'chat_jid' = $1`,
          [chatJid],
        );
        expect(saved.rows.every((row) => row.run_id === runId)).toBe(true);
        for (const row of saved.rows) {
          expect(row.provider_account_id).toBe(providerAccountId);
          expect(row.thread_id).toContain('challenge-thread');
          // A receipt/status upsert without correlation must keep the original run.
          await runtime.ops.storeMessage({
            id: row.external_ref_json.id,
            chat_jid: chatJid,
            providerAccountId,
            thread_id: 'challenge-thread',
            sender: 'gantry',
            sender_name: 'Gantry',
            content: 'The challenge is answered.',
            timestamp: new Date().toISOString(),
            is_bot_message: true,
            delivery_status: 'sent',
            external_message_id: row.external_message_id ?? undefined,
          });
          const reread = await runtime.service.pool.query(
            `SELECT run_id, created_at, provider_account_id, thread_id FROM ${schema}.messages WHERE id = $1`,
            [row.id],
          );
          expect(reread.rows[0]).toMatchObject({
            run_id: runId,
            created_at: row.created_at,
            provider_account_id: row.provider_account_id,
            thread_id: row.thread_id,
          });
        }
      } finally {
        await app.queue.shutdown(500);
        await wiring.disconnectChannels();
      }
    },
  );
});
