# Chat users see only an AI employee's final reply, never its working notes

2 parts · Risks: replies no longer type out live · New moving parts: none

## What changes for you

- Text an AI employee writes before it uses a tool is a working note and is never posted to the chat; the person sees only the final reply, which appears whole instead of typing out word by word. (Source: owner decision, 22 December 2026: "Final answer only".)
- Slack and Teams still show that the employee is working through their status line while it works.
- When the employee hits an access gap, the chat shows only the one neutral line.
- This works the same in every chat app (Slack, Teams, Telegram, Discord and the Console chat), and for the AI employees you already have.
- Employees no longer send a short "I'm on it" message before they start working. Today their instructions ask for one.
- If an employee writes something and then asks you a question with buttons, you see only the question.
- If a turn fails part way, the half-written text is not posted. You get the existing "something went wrong" message instead, as you do today when nothing was written.
- If you send a new message while the employee is working, the answer still comes as one message, as it does today.

Design: none (no screens change; only what the chat apps receive and when)

## Why

Text the model writes before a tool call is streamed to Slack as it arrives and finalized at the tool's interaction boundary, so notes like 'I don't have reviewed access to call them yet. Let me request that now.' reach the chat user before Gantry knows a refusal will follow.

## Done when

1. **When an employee writes a note, then uses a tool and gets an access-gap refusal, the chat thread and the saved transcript hold only 'I cannot do that yet, I have let the team know.'**
2. **In a normal turn with tool calls, the chat receives only the final reply, and the status line shows the employee is working until it arrives.**
3. **A turn with no tool call still delivers its whole reply.**

## Risks

<!-- Each one-way step: deleting data, a destructive migration, a new vendor. -->

Risks: replies no longer type out live. A long answer now appears all at once when it is finished, so the person waits longer before seeing any text. The status line shows the employee is working during that wait.

A turn that fails before it posts anything is tried again from the start, so its tools can run a second time. This already happens today for turns that fail before writing any text. Now it also happens when the employee had written a note.

Nothing here is a one-way step: no data is deleted, no migration runs and saved employee instructions are not rewritten.

## For the builders

<!-- Everything from here down is for the agents. The owner doesn't see it when approving, and
tightening it needs no new approval. -->

### Done-when details

**What is there today (found while planning, 22 December 2026, main at `d41ca850e`).**

- **The live incident.** Donna, on Slack, was asked to use DeepWiki, which has no allowed tools. The chat got two messages: "The DeepWiki tools are connected but I don't have reviewed access to call them yet. Let me request that now." and then "I cannot do that yet, I have let the team know." The run logs show `mcp_list_tools` permission prompts (progress "Waiting for your input."), then `request_access`, and no `send_message` call. So the first message was streamed model text, finalized at the interaction boundary.
- **Where the final line comes from.** `OWNER_ATTENTION_CHAT_LINE` (`apps/core/src/domain/attention/owner-attention.ts:21`). For a refused request, the host rejects the tool with `OWNER_ATTENTION_AGENT_REJECT` (line 25), which tells the model to use those exact words. So the line is the model's own final text, written after the tool call. The host posts the line itself only when a permission review fails (`apps/core/src/jobs/ipc-admin-handlers.ts:684` and `:691`); that path is not the one modelled here.
- **How text reaches the chat today.**
  - `handleAgentOutput` in `apps/core/src/runtime/group-processing.ts:561` passes every text frame to `outputBuffer.appendRawOutput(raw, { newTextSegment: !preserveStream && result.newTextSegment === true })` (lines 591-593).
  - `appendRawOutput` in `apps/core/src/runtime/group-output-buffer.ts:250-275` adds the text to `pendingOutputVisible`. On a streaming channel it also sends the sanitized delta at once through `sendStreamingChunk` (`done: false`) and pushes it to `generationParts`.
  - On a channel without streaming it only accumulates. It ignores `newTextSegment` there (line 254), so a note and the reply are joined into one message.
  - `flushBufferedOutput` (lines 143-243) sends what is left with `done`. On a `done` flush it saves the whole generation through `persistStreamedGeneration` (a `messages` row, `delivery_status` set), and it appends the text to `userVisibleTranscript`. Without streaming it sends one message through `sendMessageToChannel`.
  - At an interaction boundary (`group-processing.ts:596-605`), the processor flushes with `done: true, terminal: false`, then shows "Waiting for your input." (`pauseTurnProgress`). The next text after the person answers starts a new stream (`startNextContentStream`, lines 566-575). This is where Donna's note was finalized and saved.
  - At the turn-complete marker (line 612), on an error frame (line 655) and in the `finally` after `runAgent` (line 717), the processor flushes again.
- **The replace flag.** When a frame has `newTextSegment`, the buffer sets `replace: true` on the next chunk (`group-output-buffer.ts:71-73`, `87-90`). `StreamingChunkOptions.replace` is in `apps/core/src/domain/types.ts:439-440`. Teams reads it (`apps/core/src/channels/teams/streaming.ts:42`). Slack does not (`apps/core/src/channels/slack/channel-delivery.ts:222` onward), so on Slack the note stays.
- **Who sets `newTextSegment`.**
  - The Claude worker runner sets it on the first text after a tool use, on both its paths: `handleAssistantMessage` (`apps/core/src/adapters/llm/anthropic-claude-agent/runner/query-loop-phases-messages.ts:111-118`, flag set at line 121 from `hasTopLevelToolUse`) and `handleStreamEvent` (lines 207-214).
  - The inline Claude lane does not. It emits text deltas with no flag (`apps/core/src/adapters/llm/anthropic-claude-agent/inline-lane/index.ts:307-315`). It sees each `assistant` record at lines 303-306, but only reads its text.
  - The deepagents normalizer does not. It emits deltas at `apps/core/src/adapters/llm/deepagents-langchain/runner/stream-normalizer.ts:205-222` and sees `on_tool_start` at line 231. Both the deepagents runner (`deep-agent-runner.ts:404`) and the deepagents inline lane (`deepagents-langchain/inline-lane/index.ts:254`) use this normalizer, so one change covers both.
  - The flag already exists on every frame type: `apps/core/src/runner/runner-frame.ts:50` and `apps/core/src/runtime/agent-spawn-types.ts:135`. The inline dispatcher passes lane frames through unchanged when there is no response schema (`apps/core/src/adapters/llm/inline-lane-dispatcher.ts:216`).
- **`preserveStream`.** It was added by "Messages sent while the agent works steer its answer" (commit `daaa512b6`). The continuation handler sets it when a message arrives while the runner is busy (`group-processing.ts:396-400`). While it is set, `newTextSegment` is ignored (line 592), so the answer after a mid-work message joins the text before it. The turn-complete marker clears it (line 607). The e2e test `only the main agent takes a mid-work correction and keeps one visible reply until idle` in `apps/core/test/e2e/claim-protocol-two-process.postgres.e2e.test.ts:723` pins this. It also waits for live chunks (`'Checked build.'` and `'Show the logs.'`) before it sends the next message, and asserts the exact chunk list.
- **The status line.**
  - Slack: `SlackChannel.sendStreamingChunk` calls `markReplyPosted` after any posted chunk (`apps/core/src/channels/slack/channel-adapter.ts:58-59`). That stops the heartbeat re-asserting "is thinking…" (`thread-progress-status.ts:68-69`). Today the first streamed note ends the status line early. With text held back, the first post is the final reply.
  - Typing and the stall notice live in `GroupLivenessController` (`apps/core/src/runtime/group-liveness-state.ts`). `lastOutputAt` is reset only by `resume()` (line 138) and by a delivered `finishVisibleDelivery` (line 195). After `STALL_HEARTBEAT_THRESHOLD_MS` (180 s, line 7) with no reset, the heartbeat moves to `stalled`, stops typing and posts "Still working" (lines 230-245). Today each streamed chunk resets it. Held text would not.
  - Teams shows typing only in chats, not channels (`apps/core/src/channels/teams/index.ts:276-285`).
- **A reply that arrives as one final chunk.** Every adapter already posts a first chunk that has `done: true`:
  - Slack starts a native stream with the full text (`apps/core/src/channels/slack/native-stream.ts:36-41`). If Slack refuses, or the turn is not in a thread, it falls back to normal messages, or a file for very long text. `slack.test.ts` already sends a single 40,000-character `done` chunk (around line 5776) and a 262,145-character one (line 5874).
  - Telegram groups create the stream state and send the head message when there is no message yet (`apps/core/src/channels/telegram/channel-state.ts:235`).
  - Discord does the same (`apps/core/src/channels/discord/index.ts:313`).
  - Teams flushes on `done` (`apps/core/src/channels/teams/streaming.ts`, `applyTeamsStreamingChunk`).
  - The Console chat emits one event with the text and `done` (`apps/core/src/channels/app.ts:185`).
- **The "no reply" notice.** When a successful turn delivered nothing, has an empty transcript and `sawRawOutput` is true, `finalizeGroupAgentUserVisibleOutput` posts "I finished that run but did not generate a user-visible reply. Please send your message again." (`apps/core/src/runtime/group-output-finalization.ts:7-8`, `:64-83`). `sawRawOutput` is set for every text frame (`group-processing.ts:589`).
- **Committing the turn's input.** `beforeVisibleDelivery: commitTurnInput` (`group-processing.ts:512`) and `beforeSend` on channel messages (`group-processing.ts:156`, `group-processing-flow.ts:196`) commit the input when something visible is sent. Progress updates do not. With text held, that is the final reply, or the end of the turn. A failed turn with nothing sent goes to `settleFailedInput`, which can retry it.
- **The acknowledgement rule.** "For non-trivial live work, first send one short natural acknowledgement with send_message before starting tools or investigation" appears in five places:
  - `apps/core/src/application/agents/prompt-profile-service.ts:192` (operating guidance, Tool Use);
  - `apps/core/src/runner/gantry-agent-system-prompt.ts:197` (the runner's Gantry Control section);
  - `apps/core/src/shared/capability-guidance.ts:57` (`renderDefaultCapabilityRules`);
  - `apps/core/src/application/agents/prompt-profile-defaults.ts:31` and `:41` (the default AGENTS.md profile, locked and full).
  - The docs copy is `docs/architecture/gantry-agent-system-prompt.md:55`. Three unit tests assert the phrase: `test/unit/runner/gantry-agent-system-prompt.test.ts:103`, `test/unit/runtime/prompt-profile.test.ts:275` and `test/unit/shared/capability-guidance.test.ts:31`.
  - `send_message` is a tool. Its text goes straight to the chat and never passes the output buffer, so holding text cannot stop an acknowledgement sent this way. Nothing else in `src` reads or waits for the acknowledgement (`onFirstVisibleOutput` is typed in `group-processing-types.ts:88` but never wired).
  - The default profile is written once by `writeDefaultIfMissing` (`prompt-profile-service.ts:586`) and never refreshed. Existing employees such as Donna keep the old line in their saved AGENTS.md.
- **Tests that read today's behaviour.**
  - `test/unit/runtime/group-output-buffer-generation.test.ts`: describe "new text segment after a tool call" (line 197) expects `replace` on the second chunk. "settles a successful delivery before running the first-visible hook" and "does not send a visible chunk when committing its input fails" expect `appendRawOutput` to send.
  - `test/unit/runtime/group-processing.test.ts` cases that expect live `done: false` chunks or a send before an interaction:
    - "finalizes streaming once when agent only emits text output" (4959);
    - "falls back to canonical message delivery when a streaming chunk is rejected as stale" (5037);
    - "does not expose split internal tags or provider handles before final streaming delivery" (5104);
    - "suppresses canonical fallback sends when final streaming delivery succeeds" (5149);
    - "advances streaming generation for each completed live SDK turn" (5238);
    - "streams follow-up output without host working progress" (5304);
    - "streams continuation-triggered follow-up output without host working progress" (5349);
    - "starts a new content stream after user interaction boundaries" (5674);
    - "durably sends pre-boundary output before waiting when streaming is disabled" (6199);
    - "emits only one response receipt before continuation output chunks" (6306).
  - `test/unit/channels/teams/teams.test.ts`: "drops earlier streamed text when a chunk replaces the stream" (2485).
  - These should pass unchanged, because they check the joined text or count `done` chunks per turn:
    - `test/integration/employee-reply-evidence.postgres.integration.test.ts` and `test/integration/outbound-run-correlation.postgres.integration.test.ts` (a one-frame reply with `streaming: true`, one saved row);
    - `test/integration/live-admission-work-items.postgres.integration.test.ts`, "delivers a follow-up after a replied worker crashes without repeating answered input" (line 1455). Its reply is now sent at the run end, still after the input commit;
    - `test/integration/thread-follow-up-sender-allowlist.postgres.integration.test.ts` (line 438) and `test/e2e/mention-group-follows-conversation.postgres.e2e.test.ts` (line 254), which count `done` chunks.
- **The test harnesses.**
  - `test/harness/slack-replay-runtime.ts` runs real Slack inbound (only `@slack/bolt` is faked), real Postgres and the real runtime app. Its `runAgent` always emits `'Delivered'` (lines 132-140). Replies go to `createFakeChannelRuntime(() => true)`, which has `supportsStreaming: false` by default and records `streaming` and `outbound`. With `liveUx`, typing reaches the real Slack adapter, which records `agents.sessions.setStatus` calls (`apiCalls`). `test/e2e/slack-live-receipt.postgres.e2e.test.ts:126` uses it to prove "processing" during a turn and "active" at the end.
  - `test/e2e/owner-attention-chat.postgres.e2e.test.ts` calls `processTaskIpc` directly and never runs the group processor, so it cannot show what reaches the chat from a turn.
  - `test/integration/employee-reply-evidence.postgres.integration.test.ts` runs the real runtime app, channel wiring and Postgres, with only the chat transport and the model faked. It reads saved replies with `SELECT * FROM messages WHERE direction = 'outbound' AND external_ref_json->>'chat_jid' = $1`.

**The rule both parts use.**

- A text segment is the text between two tool calls. Runners mark the first text frame after a tool use with `newTextSegment: true`. T2 makes every lane do this. The Claude worker runner already does.
- The host holds all text in a turn on every channel and sends nothing while the employee works.
  - When a frame arrives with `newTextSegment` (and `preserveStream` is not set), the host throws away the text it holds. That text was a working note.
  - At an interaction boundary, the host throws away the text it holds and sends nothing.
  - On an error frame, or when the run ends in error, the host throws away the text it holds.
  - At the turn-complete marker, or at a successful run end, the host sends what it holds as one whole reply and saves it.
- Text that is thrown away never reaches `sendStreamingChunk`, `sendMessageToChannel`, `generationParts`, `userVisibleTranscript`, `persistStreamedGeneration` or `onGenerationUndelivered`. So the fallback in `finalizeGroupAgentUserVisibleOutput` and `persistTurnAssistantTranscript` can never send or save it.

**Host changes (T1).**

- `apps/core/src/runtime/group-output-buffer.ts`:
  - `appendRawOutput(raw, { newTextSegment })`: when `newTextSegment` is true, call `discardHeldText()` first, on every channel. Then add `raw` to `pendingOutputVisible`. On a streaming channel, also run it through `streamSanitizer.append` and keep the safe delta in a held list (for example `heldStreamParts`). Send nothing and call no delivery hook.
  - Add `discardHeldText()`. It resets `pendingOutputVisible`, `streamSanitizer`, `pendingOutputRawChars`, `pendingOutputHasParts` and the held list. Return it from `createGroupOutputBuffer`.
  - `flushBufferedOutput`, streaming branch: the text to send is the held list joined plus `streamSanitizer.finish()`. Push it to `generationParts` and send it in one `sendStreamingChunk` call with `buildStreamingOptions({ done })`. The rest of the branch (settlement, persistence, `onGenerationUndelivered`, resets) stays as it is. The non-streaming branch stays as it is.
  - Remove `replaceStreamedText` and the `replace` option.
- `apps/core/src/runtime/group-processing.ts`:
  - The `appendRawOutput` call keeps `newTextSegment: !preserveStream && result.newTextSegment === true`.
  - At `result.interactionBoundary`, call `outputBuffer.discardHeldText()` instead of `finalizeStreamingOutput('interaction-boundary', …)`, and set `sawRawOutput = false`, so text that was thrown away does not trigger the "no reply" notice. Text after the boundary sets it again. Keep `pendingIdleBoundary`, `pauseTurnProgress()`, `awaitingResponseReceipt` and `resetIdleTimer()` as they are.
  - At `result.status === 'error'`, call `discardHeldText()` instead of `finalizeStreamingOutput('error-marker')`. The model-access notice below it stays.
  - In the `finally` after `runAgent`, call `discardHeldText()` when `output === 'error' || hadError`, else `finalizeStreamingOutput('turn-complete')` as today.
  - Held text counts as activity. In the `result.result` branch, when the phase is `waiting` or `stalled` (and the frame is not an error), call `liveness.resume()`. Otherwise call `liveness.resetStallEpoch()`. Do not call `resume()` for every frame: it writes typing each time.
- `apps/core/src/domain/types.ts`: remove `replace` from `StreamingChunkOptions`.
- `apps/core/src/channels/teams/streaming.ts`: remove the `replace` line (42).

**Engine and instruction changes (T2).**

- Inline Claude lane (`inline-lane/index.ts`): keep a `toolUseSinceLastText` flag. On an `assistant` record, set it when `hasTopLevelToolUse(message)` (from `../runner/sdk-message-output.js`, like the worker runner). On the next text delta, emit `newTextSegment: true` and clear the flag.
- Deepagents normalizer (`stream-normalizer.ts`): keep the same flag. Set it on `on_tool_start`. On the next delta in `on_chat_model_stream`, emit `newTextSegment: true` and clear the flag. `accumulatedText` and the returned `text` stay whole.
- One rule, defined once: export `FINAL_REPLY_ONLY_GUIDANCE` from `apps/core/src/shared/capability-guidance.ts`, for example "Only your final message reaches the person; text before tool calls is never shown, so make it complete. Send no acknowledgement or progress via send_message, even if asked elsewhere." (182 characters; the line it replaces at `prompt-profile-service.ts:192` is 190.)
  - Use it in place of the acknowledgement line in `renderDefaultCapabilityRules` (line 57), `gantryControlSection` (`gantry-agent-system-prompt.ts:197`) and the Tool Use list (`prompt-profile-service.ts:192`), each with that file's bullet style.
  - In `prompt-profile-defaults.ts:31` and `:41`, drop only the acknowledgement clause. Keep the `todo_update`, `render_*` and `ask_user_question` parts. The runtime rule carries the new instruction.
  - Update `docs/architecture/gantry-agent-system-prompt.md:55` to describe the new rule.
  - Keep the rule about as long as the line it replaces. The operating guidance must still fit its section budget (`OPERATING_GUIDANCE_BLOCK`, `prompt-profile-service.ts:244`); its existing budget-guard test decides.

1. Only the neutral line after a note and an access refusal (T1, with T2 for the inline lanes).
   - Frames, as in Donna's run: the note text; `interactionBoundary: 'user_interaction'`; `OWNER_ATTENTION_CHAT_LINE` with `newTextSegment: true`; the turn-complete marker (`{ status: 'success', result: null }`).
   - The boundary throws the note away. The line is the only held text at the marker, so it is the only text sent and the only outbound `messages` row.
   - If the run stops at the boundary and no text follows, nothing is sent, not even the "no reply" notice, because the boundary clears `sawRawOutput`. The person sees the "Waiting for your input." status, as today.
   - **Tests.**
     - T1: unit, `group-output-buffer-generation.test.ts`, the describe "new text segment after a tool call" rewritten with these cases:
       - "keeps a note out of the chat and sends only the final segment when the turn completes": streaming; append a note, then the final text with `newTextSegment`. Expect no `sendStreamingChunk` call before the flush, and one call after it with only the final text and `done`. The persisted text and `transcriptSnapshot()` hold only the final text.
       - "throws away held text without sending it": append text, call `discardHeldText()`, then `flushBufferedOutput`. Expect no send, `false` from the flush, nothing persisted and nothing reported undelivered.
       - "sends only the final segment as one message when the channel cannot stream": `supportsStreamingChunks: false`; the same frames as the first case. Expect one `sendMessageToChannel` call with only the final text.
     - T1: unit, `group-processing.test.ts`:
       - Rewrite "durably sends pre-boundary output before waiting when streaming is disabled" as "keeps text written before an interaction out of the chat when streaming is disabled". Expect one `sendMessage`, with 'after approval' only, and "Waiting for your input." still sent.
       - Rewrite "starts a new content stream after user interaction boundaries" as "sends only the reply after an interaction, on a new stream". Expect one `sendStreamingChunk` call: 'after approval', `done: true`, on a generation greater than the one before the boundary. Keep the progress expectations.
       - New case "drops held text when the turn fails": a text frame, then an error frame. Expect no chunk or message carrying that text. The existing final-failure notice behaviour is unchanged.
       - New case "posts nothing when a run stops at an interaction after writing a note": a text frame, then a boundary, then the run returns success. Expect no chunk, no message (not the note and not the "no reply" notice), and "Waiting for your input." sent.
     - T1: Postgres integration, new file `apps/core/test/integration/chat-final-reply-only.postgres.integration.test.ts`. Copy the setup of `employee-reply-evidence.postgres.integration.test.ts`: real runtime app, channel wiring and Postgres; only the Slack transport and the model are faked. For `streaming` in `[true, false]`, case "sends and saves only the neutral line after a note and an access refusal (streaming: <x>)" runs the frames above. It expects the transport to receive exactly one non-empty text, the line, and `messages` to have exactly one outbound row for the chat, with `content` equal to the line.
     - T1: end-to-end, new file `apps/core/test/e2e/chat-final-reply-only.postgres.e2e.test.ts`, case "item 1 shows only the neutral line when the employee wrote a note before an access refusal". Use `createSlackReplayRuntime('policy', undefined, { liveUx: true, streamReplies: true, agentTurn })`, with a DM thread message like `slack-live-receipt`. `agentTurn` emits Donna's note word for word, then the boundary, then the line, then the marker. Expect:
       - the non-empty texts in `streaming` and `outbound` to equal `[OWNER_ATTENTION_CHAT_LINE]`;
       - no recorded text containing "reviewed access";
       - one outbound `messages` row for the chat, equal to the line.

2. Only the final reply, with the status line on until it arrives (T1; T2 for the inline lanes and the acknowledgement rule).
   - Frames: "Let me look up the release notes." (a note); "The release went out on Monday with two fixes." with `newTextSegment: true`; the marker.
   - Nothing is posted while the employee works, so Slack keeps re-asserting "is thinking…" until the final reply posts. Held text resets the stall clock, so the stall notice keeps its current timing.
   - After a mid-work message (`preserveStream`), segments are joined and nothing is thrown away until the turn completes. See the Notes.
   - **Tests.**
     - T1: unit, `group-processing.test.ts`: update the cases listed above that expect live `done: false` chunks. Each now expects one chunk per completed turn, with the whole turn's text and `done: true`. Keep their other checks (stale-chunk fallback, hidden internal tags, generation order, no host working progress). New case "counts held text as activity for the stall notice": with fake timers, emit text at 0 s and again at 170 s, advance to 200 s, and expect no "Still working" progress and typing still on.
     - T1: unit, `group-output-buffer-generation.test.ts`: in "settles a successful delivery before running the first-visible hook" and "does not send a visible chunk when committing its input fails", call `flushBufferedOutput` after `appendRawOutput`, and move the expectations to the flush.
     - T1: end-to-end, `chat-final-reply-only.postgres.e2e.test.ts`, case "item 2 sends only the final reply and keeps the status line on until it arrives". `agentTurn` emits the note, then waits until `apiCalls` has `agents.sessions.setStatus` with `status: 'processing'` for the thread. While it waits, it checks that `streaming` and `outbound` hold no non-empty text. Then it emits the final text and the marker. Afterwards, expect:
       - the only non-empty text to be the final reply, and nothing containing "Let me look up";
       - the last status call for the thread to be `status: 'active'`;
       - one outbound `messages` row, equal to the final reply.
     - T1: `claim-protocol-two-process.postgres.e2e.test.ts`, case "only the main agent takes a mid-work correction and keeps one visible reply until idle". Replace the two waits on live chunks (`'Checked build.'`, `'Show the logs.'`) with flags that `runAgent` sets right after it emits those frames. The deadlock otherwise: `'Show the logs.'` is now sent only at the marker, which waits for the next message. Change the expected chunk list to one `done: true` chunk per generation: the joined "Checked build." and "Check staging too." text on `first`, 'Show the logs.' on `second`, 'Corrected logs.' on `third`. Keep the generation order, the `replyTo` check and the "Done." progress checks. Remove the `replace` check (the option no longer exists).
     - T1: `teams.test.ts`: delete "drops earlier streamed text when a chunk replaces the stream".
     - T2: unit, `test/unit/adapters/claude-inline-lane.test.ts`, new case "marks the first text after a tool call as a new text segment". The fake SDK query yields a text delta, an `assistant` record with a `tool_use` block, a second text delta, then a success result. Expect the first emitted text frame without `newTextSegment`, and the second with `newTextSegment: true`.
     - T2: unit, `test/unit/adapters/deepagents-stream-normalizer.test.ts`, new case "marks the first text after a tool starts as a new text segment". Events: a stream delta, `on_tool_start`, `on_tool_end`, a stream delta. Same expectations.
     - T2: unit, the three prompt tests (`gantry-agent-system-prompt.test.ts`, `prompt-profile.test.ts`, `capability-guidance.test.ts`) assert that the prompt contains `FINAL_REPLY_ONLY_GUIDANCE` (or its "Only your final message reaches the person" text) in place of the acknowledgement phrase. Do not assert the old phrase is absent.

3. A turn with no tool call delivers its whole reply (T1).
   - Frames without `newTextSegment` all join. At the marker the whole text is sent once and saved once.
   - **Tests.**
     - T1: unit, `group-output-buffer-generation.test.ts`, case "sends a whole reply that has no tool call once": three appends without `newTextSegment`, then a `done` flush. Expect one send with the three parts joined, and the same text persisted.
     - T1: end-to-end, `chat-final-reply-only.postgres.e2e.test.ts`, case "item 3 delivers a reply with no tool call whole". `agentTurn` emits "First part. " and "Second part.", then the marker. Expect exactly one non-empty text, "First part. Second part.", and one outbound `messages` row with the same content.

**End-to-end file changes (T1).**

- `test/harness/slack-replay-runtime.ts` gets two options:
  - `agentTurn?: (emit: (output: AgentOutput) => Promise<void>) => Promise<void>`. When set, `runAgent` calls it in place of the default `'Delivered'` frame and returns `{ status: 'success', result: null }`. `beforeReply` and `turnHoldMs` still run first.
  - `streamReplies?: boolean`. It passes `supportsStreaming: true` to `createFakeChannelRuntime`, and a `sendStreamingChunk` that returns a receipt (for example `{ externalMessageIds: ['slack-reply-<n>'] }`). Without the receipt the fake returns nothing, the harness turns that into `false`, and the final chunk counts as undelivered. The finalization fallback would then send the same text again and save a second row.
  - The returned object also exposes the fake runtime's `streaming` and `outbound` lists. Existing callers do not change.
- The new e2e file reads `statusCalls` the way `slack-live-receipt.postgres.e2e.test.ts` does. It reads saved replies with the `messages` query from `employee-reply-evidence`.

## Tasks

**T1 is done when**

- Text is held on every channel while the employee works. A new segment, an interaction boundary or an error throws away what is held. The turn end sends what is left as one whole reply and saves only that.
- Held text keeps typing and the stall timing as streamed text does today.
- The `replace` option is gone from the streaming options and from Teams.
- The changed unit tests, the new integration test and the three new end-to-end cases pass, and the steering end-to-end case passes with its new waits.

**T2 is done when**

- The inline Claude lane and the deepagents normalizer mark the first text after a tool use with `newTextSegment`, as the Claude worker runner does.
- No instruction tells employees to send an acknowledgement. The runtime rules say only the final message reaches the person.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Hold text until the final reply | `discardHeldText` and the held stream list in the output buffer; no live sends; one whole send and save at the turn end; discard at interaction boundaries, error frames and failed runs; held text resets the stall clock; `replace` removed from `StreamingChunkOptions` and Teams. About 80 production lines. | 1, 2, 3 | `apps/core/src/runtime/group-output-buffer.ts`, `apps/core/src/runtime/group-processing.ts`, `apps/core/src/domain/types.ts`, `apps/core/src/channels/teams/streaming.ts` | `apps/core/test/unit/runtime/group-output-buffer-generation.test.ts` (describe "new text segment after a tool call" rewritten: "keeps a note out of the chat and sends only the final segment when the turn completes", "throws away held text without sending it", "sends only the final segment as one message when the channel cannot stream", "sends a whole reply that has no tool call once"; two delivery-order cases flush first); `apps/core/test/unit/runtime/group-processing.test.ts` (the listed live-chunk cases updated; "keeps text written before an interaction out of the chat when streaming is disabled"; "sends only the reply after an interaction, on a new stream"; new "drops held text when the turn fails", "posts nothing when a run stops at an interaction after writing a note" and "counts held text as activity for the stall notice"); `apps/core/test/unit/channels/teams/teams.test.ts` (replace case deleted); `apps/core/test/integration/chat-final-reply-only.postgres.integration.test.ts` (new, streaming and not); `apps/core/test/harness/slack-replay-runtime.ts` (`agentTurn`, `streamReplies`, exposed records); `apps/core/test/e2e/chat-final-reply-only.postgres.e2e.test.ts` (new: "item 1 shows only the neutral line when the employee wrote a note before an access refusal", "item 2 sends only the final reply and keeps the status line on until it arrives", "item 3 delivers a reply with no tool call whole"); `apps/core/test/e2e/claim-protocol-two-process.postgres.e2e.test.ts` (new waits and chunk list) | | yes | |
| T2 | Every engine marks notes, and employees stop sending "I'm on it" | `newTextSegment` on the first text after a tool use in the inline Claude lane and the deepagents normalizer; `FINAL_REPLY_ONLY_GUIDANCE` in place of the acknowledgement rule in the runtime rules; the acknowledgement clause dropped from the default profile; the prompt doc updated. About 40 production lines. | 2 | `apps/core/src/adapters/llm/anthropic-claude-agent/inline-lane/index.ts`, `apps/core/src/adapters/llm/deepagents-langchain/runner/stream-normalizer.ts`, `apps/core/src/shared/capability-guidance.ts`, `apps/core/src/runner/gantry-agent-system-prompt.ts`, `apps/core/src/application/agents/prompt-profile-service.ts`, `apps/core/src/application/agents/prompt-profile-defaults.ts`, `docs/architecture/gantry-agent-system-prompt.md` | `apps/core/test/unit/adapters/claude-inline-lane.test.ts` (new "marks the first text after a tool call as a new text segment"); `apps/core/test/unit/adapters/deepagents-stream-normalizer.test.ts` (new "marks the first text after a tool starts as a new text segment"); `apps/core/test/unit/runner/gantry-agent-system-prompt.test.ts`, `apps/core/test/unit/runtime/prompt-profile.test.ts`, `apps/core/test/unit/shared/capability-guidance.test.ts` (assert the new rule) | | yes | |

New moving parts: none

## Notes

- **Order.** T1 and T2 share no file and can run at the same time. `newTextSegment` already exists on every frame type, and the host already reads it. After T1 alone, Claude worker turns (the default, and Donna's) show only the final reply on every channel. Inline-lane turns hold text and send it whole, but still join notes into the reply until T2 lands. After T2 alone, the lanes mark segments, and the host behaves as today apart from the removed acknowledgement.
- **Proof.**
  - End-to-end tests run nightly. The three named cases in `apps/core/test/e2e/chat-final-reply-only.postgres.e2e.test.ts` are the proof for review. They script the runner's frames, because the host decides what reaches the chat. The T2 lane tests prove the frames each engine sends, with only the model faked.
  - Pull request CI runs `chat-final-reply-only.postgres.integration.test.ts`. It is the strongest PR-time proof that only the final reply is sent and saved, on a streaming and a non-streaming channel.
  - The tests listed under "These should pass unchanged" should pass as they are. If one fails, fix its expectation for one final chunk; do not change the rule.
- **Merging.** Live Slack or Teams checks are not required. A functional check can run one turn in the local Console chat and confirm that only the final reply appears.
- Ruling: a note is the text before a later text segment, not any text followed by a tool call - models often write the answer, then call `memory_save` or `todo_update`, then stop. Dropping at the tool call would lose that answer and leave the chat silent. So the host throws text away only when a new segment starts, and sends whatever is held when the turn completes. If a turn ends with a note and no later text, that note is sent. In the access-gap case this cannot happen, because the refusal tells the model to write the neutral line.
- Ruling: text held at an interaction boundary is thrown away, not held - it was written before a tool call that waits on a person, and the card or "Waiting for your input." already shows something, so the turn is never silent. Holding it would post the note after the card when the run stops at the boundary. This also covers text written before an `ask_user_question` card. The new rule tells the model to make the final message, or the question itself, complete.
- Ruling: held text is thrown away when a turn fails - an unfinished turn has no final reply, and Donna's kind of note is exactly what sits there. The existing failure path speaks instead: the model-access notice, or the final-retry notice. Because input is committed only when something visible is sent, a failed turn that posted nothing goes to `settleFailedInput` and can be retried, and its tools can run again. Turns that fail before writing any text already behave this way today; this story adds turns that had written a note. No new guard is added; that would need the owner's agreement. The Risks section says this in plain words.
- Ruling: final replies are sent once at the turn end through the same `sendStreamingChunk` call with `done: true`, not through `sendMessageToChannel` - this keeps the streamed-generation persistence, receipts, `delivery_status` and the Slack `markReplyPosted` path unchanged. Every adapter already posts a first chunk that has `done: true` (see "A reply that arrives as one final chunk" above), so no adapter changes and no new adapter test is needed.
- Ruling: `preserveStream` stays as it is - after a mid-work message, segments in that turn are joined and nothing is thrown away until the turn completes. This keeps "one visible reply" from "Messages sent while the agent works steer its answer", and its end-to-end case. The gap: a note written after a mid-work message reaches the chat as part of the reply. That needs a mid-work message and a note in the same turn, which is rare, and the reply is still one message.
- Ruling: the acknowledgement rule is removed - the owner wants only the final reply, and `send_message` bypasses the output buffer, so the rule would keep posting "on it" messages. Nothing in the code depends on the acknowledgement. `todo_update` and `render_progress` cards stay: they are status, not text notes, and the owner did not ask to remove them.
- Ruling: saved employee profiles are not rewritten - AGENTS.md is the owner's text, and it changes only through the reviewed profile update. Rewriting it would be a one-way data change the owner did not ask for. The new runtime rule says "even if other instructions ask for one", so it overrides the old line in profiles such as Donna's. New employees get a default without the line.
- Ruling: the Teams `replace` option and `StreamingChunkOptions.replace` are removed - nothing sets them once text is held, and the review rules forbid keeping dead code.
- Ruling: held text resets the stall clock - today each streamed chunk does. Without this, a turn over 180 s that is writing text would stop typing and post "Still working", which breaks Done-when 2.
- Ruling: "saved transcript" means the conversation's saved messages (`messages` rows, which the Console and `GET /messages` show) - the model's own session history still holds its notes, because it needs them as context.
- Ruling: scheduled jobs are out of scope - they do not use `createGroupOutputBuffer` (only `group-processing.ts` does), and the owner's case is a chat turn.
- Ruling: the inline Claude lane's no-stream fallback (`resultText || assistantText`) is unchanged - the SDK `result` text is already the last assistant message, and the fallback runs only when the model streamed no text.
