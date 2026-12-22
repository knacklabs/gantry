import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '@core/channels/register-builtins.js';
import { _setRuntimeStorageForTest } from '@core/adapters/storage/postgres/runtime-store.js';
import { createChannelWiring } from '@core/app/bootstrap/channel-wiring.js';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import type { ChannelAdapter } from '@core/channels/channel-provider.js';
import { getProvider } from '@core/channels/provider-registry.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { agentIdForFolder } from '@core/domain/agent/agent-folder-id.js';
import { OWNER_ATTENTION_CHAT_LINE } from '@core/domain/attention/owner-attention.js';
import { RUNTIME_EVENT_TYPES } from '@core/domain/events/runtime-event-types.js';
import type { AgentOutput } from '@core/runtime/agent-spawn-types.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;

const NOTE =
  "The DeepWiki tools are connected but I don't have reviewed access to call them yet. Let me request that now.";

const toolActivity = (
  tool: string,
  phase: string,
  invocationId: string,
): AgentOutput => ({
  status: 'success',
  result: null,
  runtimeEventOnly: true,
  runtimeEvents: [
    {
      eventType: RUNTIME_EVENT_TYPES.TOOL_ACTIVITY,
      correlationId: invocationId,
      payload: { phase, tool, invocationId },
    },
  ],
});

// The frames of a turn that wrote a note, waited on a tool and was refused.
const accessRefusalFrames: AgentOutput[] = [
  { status: 'success', result: NOTE },
  toolActivity('mcp_list_tools', 'permission_wait', 't1'),
  { status: 'success', result: null, interactionBoundary: 'user_interaction' },
  toolActivity('mcp_list_tools', 'success', 't1'),
  toolActivity('request_access', 'failure', 't2'),
  {
    status: 'success',
    result: OWNER_ATTENTION_CHAT_LINE,
    newTextSegment: true,
  },
  { status: 'success', result: null },
];

maybeDescribe('chat receives only the final reply (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'chat_final_reply_only',
    });
    _setRuntimeStorageForTest(runtime.storageRuntime);
  });

  afterAll(async () => {
    await runtime?.cleanup();
  });

  async function runTurn(input: {
    name: string;
    streaming: boolean;
    frames: AgentOutput[];
  }) {
    const { streaming } = input;
    const chatJid = `sl:C_FINAL_${input.name}`;
    const folder = 'main_agent';
    const providerAccountId = 'channel-providerAccount:default:slack';
    const visible: string[] = [];
    const app = createRuntimeApp({
      opsRepository: runtime.ops,
      ensureCredentialBinding: async () => ({ created: false }),
      runAgent: async (_group, _input, _onProcess, onOutput) => {
        for (const frame of input.frames) await onOutput?.(frame);
        return { status: 'success', result: null };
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
          content: 'Please share an update.',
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
      const saved = await runtime.service.pool.query(
        `SELECT p.payload_json->>'text' AS content, m.working_notes, m.working_steps
             FROM messages m
             JOIN message_parts p ON p.message_id = m.id AND p.ordinal = 0
            WHERE m.direction = 'outbound' AND m.external_ref_json->>'chat_jid' = $1`,
        [chatJid],
      );
      return { visible: visible.filter((text) => text.length > 0), saved };
    } finally {
      await app.queue.shutdown(500);
      await wiring.disconnectChannels();
    }
  }

  for (const streaming of [true, false]) {
    it(`sends only the neutral line after a note and an access refusal and saves the note and steps with it (streaming: ${streaming})`, async () => {
      const { visible, saved } = await runTurn({
        name: `refusal_${streaming}`,
        streaming,
        frames: accessRefusalFrames,
      });

      expect(visible).toEqual([OWNER_ATTENTION_CHAT_LINE]);
      expect(visible.some((text) => text.includes('reviewed access'))).toBe(
        false,
      );
      expect(saved.rows).toEqual([
        {
          content: OWNER_ATTENTION_CHAT_LINE,
          working_notes: NOTE,
          working_steps: [
            { label: 'Mcp list tools', status: 'done' },
            { label: 'Request access', status: 'failed' },
          ],
        },
      ]);
    });
  }

  it('saves no working notes or steps for a reply with no tool call', async () => {
    const { visible, saved } = await runTurn({
      name: 'plain',
      streaming: true,
      frames: [
        { status: 'success', result: 'First part. ' },
        { status: 'success', result: 'Second part.' },
        { status: 'success', result: null },
      ],
    });

    expect(visible).toEqual(['First part. Second part.']);
    expect(saved.rows).toEqual([
      {
        content: 'First part. Second part.',
        working_notes: null,
        working_steps: null,
      },
    ]);
  });
});
