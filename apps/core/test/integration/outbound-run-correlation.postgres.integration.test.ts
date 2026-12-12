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

  for (const { name, streaming, command } of [
    ...[false, true].map((streaming) => ({
      name: `a real runtime reply carries its run id from the first insert (streaming: ${streaming})`,
      streaming,
      command: undefined,
    })),
    {
      name: 'an ordinary denied session command persists host notice provenance',
      streaming: false,
      command: '/model sonnet',
    },
  ]) {
    it(name, async () => {
      const chatJid = `sl:C_RUN_PROOF_${command ? 'denied' : streaming}`;
      const folder = 'main_agent';
      const providerAccountId = 'channel-providerAccount:default:slack';
      const visible: string[] = [];
      const streamed: string[] = [];
      let modelCalls = 0;
      const app = createRuntimeApp({
        opsRepository: runtime.ops,
        ensureCredentialBinding: async () => ({ created: false }),
        runAgent: async (_group, _input, _onProcess, onOutput) => {
          modelCalls += 1;
          await onOutput?.({
            status: 'success',
            result: 'Here is the update.',
          });
          return { status: 'success', result: 'Here is the update.' };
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
          threadId: 'conversation-thread',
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
            id: 'ordinary-message',
            chat_jid: chatJid,
            providerAccountId,
            thread_id: 'conversation-thread',
            sender: 'person',
            sender_name: 'Person',
            content: command ?? 'Please share an update.',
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
        if (command) {
          expect(modelCalls).toBe(0);
          expect(visible).toHaveLength(1);
          expect(visible[0]).toContain(
            'Session commands require admin access.',
          );
        } else {
          expect(modelCalls).toBe(1);
          expect(visible.join('')).toContain('Here is the update.');
        }
        if (streaming)
          expect(streamed.join('')).toContain('Here is the update.');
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
          expect(row.external_ref_json.hostNotice === true).toBe(!!command);
          expect(row.delivery_status).toBe('sent');
          expect(row.provider_account_id).toBe(providerAccountId);
          expect(row.thread_id).toContain('conversation-thread');
          // A receipt/status upsert without correlation must keep the original run.
          await runtime.ops.storeMessage({
            id: row.external_ref_json.id,
            chat_jid: chatJid,
            providerAccountId,
            thread_id: 'conversation-thread',
            sender: 'gantry',
            sender_name: 'Gantry',
            content: visible[0],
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
    });
  }
});
