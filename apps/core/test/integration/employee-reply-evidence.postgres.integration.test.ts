import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '@core/channels/register-builtins.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { createChannelWiring } from '@core/app/bootstrap/channel-wiring.js';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import type { ChannelAdapter } from '@core/channels/channel-provider.js';
import { getProvider } from '@core/channels/provider-registry.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { agentIdForFolder } from '@core/domain/agent/agent-folder-id.js';
import { GroupQueue } from '@core/runtime/group-queue.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Fix: onboarding-employee-reply-provenance.
const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;

maybeDescribe('employee reply evidence (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'employee_reply_evidence',
    });
    _setRuntimeStorageForTest(runtime.storageRuntime);
  });

  afterAll(async () => {
    await runtime?.cleanup();
  });

  for (const { name, streaming, command, error, rawOnly } of [
    { name: 'normal employee reply', streaming: false },
    { name: 'streamed employee reply', streaming: true },
    {
      name: 'Model Access notice',
      error: 'authentication_error',
      streaming: false,
    },
    {
      name: 'final retry notice',
      error: 'Runtime unavailable',
      streaming: false,
    },
    {
      name: 'non-displayable output notice',
      rawOnly: true,
      streaming: false,
    },
    {
      name: 'session command notice',
      command: '/model sonnet',
      streaming: false,
    },
  ]) {
    it(name, async () => {
      const chatJid = `sl:C_EVIDENCE_${name.replaceAll(' ', '_')}`;
      const folder = 'main_agent';
      const providerAccountId = 'channel-providerAccount:default:slack';
      const visible: string[] = [];
      const streamed: string[] = [];
      let modelCalls = 0;
      const queue =
        name === 'final retry notice'
          ? new GroupQueue({ maxRetries: 0 })
          : undefined;
      const app = createRuntimeApp({
        ...(queue ? { queue } : {}),
        opsRepository: runtime.ops,
        ensureCredentialBinding: async () => ({ created: false }),
        runAgent: async (_group, _input, _onProcess, onOutput) => {
          modelCalls += 1;
          await onOutput?.({
            status: error ? 'error' : 'success',
            result: error
              ? null
              : rawOnly
                ? '<internal>Working</internal>'
                : 'Here is the update.',
            ...(error ? { error } : {}),
          });
          return {
            status: error ? 'error' : 'success',
            result: null,
            ...(error ? { error } : {}),
          };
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
      await wiring.connectEnabledChannels(settings, {
        providerInbound: false,
      });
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
          `UPDATE live_admission_work_items SET defer_until = clock_timestamp() - interval '1 second' WHERE id = $1`,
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
          expect(visible.filter((text) => text.length > 0)).toHaveLength(1);
          expect(visible[0]).toContain(
            'Session commands require admin access.',
          );
        } else if (!error && !rawOnly) {
          expect(modelCalls).toBe(1);
          expect(visible.join('')).toContain('Here is the update.');
        }
        if (streaming)
          expect(streamed.join('')).toContain('Here is the update.');
        const saved = await runtime.service.pool.query(
          `SELECT * FROM messages WHERE direction = 'outbound' AND external_ref_json->>'chat_jid' = $1`,
          [chatJid],
        );
        expect(visible.filter((text) => text.length > 0)).toHaveLength(1);
        expect(saved.rows).toHaveLength(1);
        expect(saved.rows.every((row) => row.run_id === runId)).toBe(true);
        for (const row of saved.rows) {
          expect(row.external_ref_json.hostNotice === true).toBe(
            !!(command || error || rawOnly),
          );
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
            `SELECT run_id, created_at, provider_account_id, thread_id, external_ref_json FROM messages WHERE id = $1`,
            [row.id],
          );
          expect(reread.rows[0].external_ref_json.hostNotice === true).toBe(
            !!(command || error || rawOnly),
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
