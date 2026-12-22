import { afterEach, describe, expect, it, vi } from 'vitest';
import { OWNER_ATTENTION_CHAT_LINE } from '@core/domain/attention/owner-attention.js';
import { RUNTIME_EVENT_TYPES } from '@core/domain/events/runtime-event-types.js';
import type { AgentOutput } from '@core/runtime/agent-spawn-types.js';
import {
  createSlackReplayRuntime,
  type SlackReplayRuntime,
  type SlackReplayRuntimeOptions,
} from '../harness/slack-replay-runtime.js';
import { hasPostgresIntegrationDatabase } from '../harness/postgres-integration-runtime.js';

const wait = { timeout: 10000 };
const base = Math.floor(Date.now() / 1000);
const slackTs = (offset: number) => `${base + offset}.000100`;
const dmThreadMessage = (ts: string, threadTs: string, text: string) => ({
  type: 'message',
  channel: 'D1',
  channel_type: 'im',
  user: 'U1',
  ts,
  thread_ts: threadTs,
  text,
});
const statusCalls = (h: SlackReplayRuntime) =>
  h.apiCalls
    .filter((call) => call.method === 'agents.sessions.setStatus')
    .map((call) => call.args);
const chatTexts = (h: SlackReplayRuntime) =>
  [...h.streaming, ...h.outbound]
    .map((entry) => entry.text)
    .filter((text) => text.trim().length > 0);
const savedReplies = async (h: SlackReplayRuntime) =>
  (
    await h.db.service.pool.query(
      `SELECT p.payload_json->>'text' AS content, m.working_notes, m.working_steps
         FROM messages m
         JOIN message_parts p ON p.message_id = m.id AND p.ordinal = 0
        WHERE m.direction = 'outbound'`,
    )
  ).rows;

const DONNA_NOTE =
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

type Emit = Parameters<NonNullable<SlackReplayRuntimeOptions['agentTurn']>>[0];

async function runTurn(
  agentTurn: (emit: Emit, h: SlackReplayRuntime) => Promise<void>,
  test: (h: SlackReplayRuntime, root: string) => Promise<void>,
) {
  const root = slackTs(1);
  const h: SlackReplayRuntime = await createSlackReplayRuntime(
    'policy',
    undefined,
    {
      liveUx: true,
      streamReplies: true,
      agentTurn: (emit) => agentTurn(emit, h),
    },
  );
  try {
    await h.live(dmThreadMessage(slackTs(2), root, 'please help'));
    await vi.waitFor(async () => {
      await h.drain();
      expect(h.calls).toHaveLength(1);
    }, wait);
    await test(h, root);
  } finally {
    await h.close();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// reason: The nightly worker needs disposable Postgres for admission and replies.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'chat receives only the final reply',
  () => {
    it('item 1 shows only the neutral line when the employee wrote a note before an access refusal, and saves the note and steps with it', async () => {
      await runTurn(
        async (emit) => {
          await emit({ status: 'success', result: DONNA_NOTE });
          await emit(toolActivity('mcp_list_tools', 'permission_wait', 't1'));
          await emit({
            status: 'success',
            result: null,
            interactionBoundary: 'user_interaction',
          });
          await emit(toolActivity('mcp_list_tools', 'success', 't1'));
          await emit(toolActivity('request_access', 'failure', 't2'));
          await emit({
            status: 'success',
            result: OWNER_ATTENTION_CHAT_LINE,
            newTextSegment: true,
          });
          await emit({ status: 'success', result: null });
        },
        async (h) => {
          await vi.waitFor(async () => {
            expect(await savedReplies(h)).toHaveLength(1);
          }, wait);
          expect(chatTexts(h)).toEqual([OWNER_ATTENTION_CHAT_LINE]);
          expect(
            chatTexts(h).some(
              (text) =>
                text.includes('reviewed access') ||
                text.includes('Request access'),
            ),
          ).toBe(false);
          expect(await savedReplies(h)).toEqual([
            {
              content: OWNER_ATTENTION_CHAT_LINE,
              working_notes: DONNA_NOTE,
              working_steps: [
                { label: 'Mcp list tools', status: 'done' },
                { label: 'Request access', status: 'failed' },
              ],
            },
          ]);
        },
      );
    }, 40000);

    it('item 2 sends only the final reply, keeps the status line on until it arrives and saves the note with it', async () => {
      const note = 'Let me look up the release notes.';
      const reply = 'The release went out on Monday with two fixes.';
      const root = slackTs(1);
      await runTurn(
        async (emit, harness) => {
          await emit({ status: 'success', result: note });
          await vi.waitFor(() => {
            expect(statusCalls(harness)).toContainEqual({
              channel_id: 'D1',
              thread_ts: root,
              status: 'processing',
            });
          }, wait);
          if (chatTexts(harness).length > 0)
            throw new Error('Text reached the chat before the final reply');
          await emit({
            status: 'success',
            result: reply,
            newTextSegment: true,
          });
          await emit({ status: 'success', result: null });
        },
        async (h) => {
          await vi.waitFor(async () => {
            expect(await savedReplies(h)).toHaveLength(1);
          }, wait);
          expect(chatTexts(h)).toEqual([reply]);
          expect(
            chatTexts(h).some((text) => text.includes('Let me look up')),
          ).toBe(false);
          await vi.waitFor(
            () =>
              expect(statusCalls(h).at(-1)).toEqual({
                channel_id: 'D1',
                thread_ts: root,
                status: 'active',
              }),
            wait,
          );
          expect(await savedReplies(h)).toEqual([
            { content: reply, working_notes: note, working_steps: null },
          ]);
        },
      );
    }, 40000);

    it('item 3 delivers a reply with no tool call whole', async () => {
      await runTurn(
        async (emit) => {
          await emit({ status: 'success', result: 'First part. ' });
          await emit({ status: 'success', result: 'Second part.' });
          await emit({ status: 'success', result: null });
        },
        async (h) => {
          await vi.waitFor(async () => {
            expect(await savedReplies(h)).toHaveLength(1);
          }, wait);
          expect(chatTexts(h)).toEqual(['First part. Second part.']);
          expect(await savedReplies(h)).toEqual([
            {
              content: 'First part. Second part.',
              working_notes: null,
              working_steps: null,
            },
          ]);
        },
      );
    }, 40000);
  },
);
