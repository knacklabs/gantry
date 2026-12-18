# Slack: show right away that the employee got the message and is working on it

2 parts · Risks: none · New moving parts: none

## What changes for you

- When someone writes to the employee in Slack, the message gets the 👀 reaction about half a second after it arrives. Today 👀 comes only when the employee starts working, which can take several seconds. (Source: owner request, 18 December 2026: "the bot should directly show indication of message recieved and started typing so we get the best user experience")
- Only messages the employee will answer get 👀. A message the employee will not answer gets nothing, as today. Examples: a message without a mention in a channel where people must mention the employee, or a message from someone who is not allowed to ask it.
- While the employee works on a reply, Slack shows "is thinking…" in the thread where the reply will appear. The line goes away when the reply lands, or when the employee stops or waits for someone.
- Slack supports this line in direct-message threads and in threads of its AI app panel. In channel threads, Slack may refuse it. Then the message gets only 👀 and the reply.
- A direct message sent outside a thread gets 👀 but no "is thinking…" line. For such a message, Slack would open a new thread for the line, and the reply would not go there.
- The ⏳ that took the place of 👀 after five seconds is gone, so 👀 stays on the message. This also applies to Telegram and Discord, which already show typing while the employee works.
- New Slack apps ask for one more permission, assistant:write, and turn on Slack's "Agents & AI Apps" feature. With this feature on, direct messages with the employee look different in Slack: they open in a side panel, and each conversation is a thread.
- Existing workspaces keep working without changes, and 👀 comes early there too. To get "is thinking…", update the Slack app once:
  1. Open your app at https://api.slack.com/apps.
  2. Under "Agents & AI Apps", turn the feature on.
  3. Under "OAuth & Permissions", add the bot permission assistant:write.
  4. Click "Reinstall to Workspace". If Slack shows a new bot token, paste it into Gantry.
- If Slack refuses the "is thinking…" line, the employee skips it quietly, and 👀 and the reply still arrive. This happens, for example, before you update the app, or in a place Slack does not support. Gantry asks Slack again after 10 minutes, so after you reinstall the app the line starts to work without a restart.
- Slack is changing this feature. Its documents say the method behind the "is thinking…" line will be replaced by a newer one. If Slack stops showing the line in some places, the skip described above applies, and a later change can move to the newer method.
- A new decision replaces the earlier rule that Slack shows no working signal.

Design: docs/design/SLACK-LIVE-1/ (8bf4621056b8f3ce067703fabeb358c10f289fe8)

## Why

People cannot tell whether the employee saw their message. Today, 👀 appears only after Gantry has looked up the sender's name, downloaded any files, waited a short quiet moment for more messages and started the employee's turn. While the employee works, Slack shows nothing, because Gantry decided earlier that Slack has no typing signal. Slack now offers a status line for AI apps.

## Done when

1. **A Slack message the employee will answer gets 👀 without waiting for Gantry to look up the sender's name, download files or start the employee's turn. A message the employee will not answer gets no 👀.**
2. **While the employee works on a reply in a direct-message thread or an AI app thread, Slack shows "is thinking…" there until the reply lands or the work ends.**
3. **If Slack refuses the "is thinking…" line, people see no error, 👀 and the reply still arrive, and Gantry asks Slack again at most once every 10 minutes for that conversation.**
4. **👀 stays on the message through the reply, with no ⏳, in Slack, Telegram and Discord.**
5. **New Slack apps ask for assistant:write and turn on Agents & AI Apps. The Slack setup guide explains the update steps for existing workspaces, and the new decision is recorded.**

## Risks

Risks: none

## For the builders

### Done-when details

**What is there today (found while planning).**

- **Path of a Slack message.** Slack Socket Mode event → `connectSlackApp` listener (`apps/core/src/channels/slack/channel-connect.ts:95-107`): `codec.classify` (`classifySlackEvent`, `channel-message-ingest.ts:73`), then `saveInboundEvent`, then `envelope.ack()`. Then the saved-inbox worker claims the event and calls `inboundCodec.unpack` (`channel-interactions.ts:113-150`) → `decodeSlackMessage` (`channel-message-ingest.ts:187`). That function awaits `resolveChannelName`, `resolveUserName` (Slack `users.info`, `channel-state.ts:436`) and `enrichMessage` (file downloads, `channel-state.ts:570`). Then `inboundPersistence.handoff` (`runtime/inbound-persistence.ts`) → `storeMessageWithLiveAdmission`. Admission can defer the work item by a quiet window (`live-admission-work-item-repository.postgres.ts`, `QUIET_WINDOW_REASON`). Then `processGroupMessages` (`runtime/group-processing.ts`) → `decideBatch` (`:262`) → `liveness.start(...)` (`:298`) → `GroupLivenessController.start` (`runtime/group-liveness-state.ts:98`) → `onFirstProgress` → `createLiveReactionLifecycle().onFirstProgress` (`app/bootstrap/live-reaction-lifecycle.ts:76`) adds `seen`. Only at that point does 👀 appear.
- **Swap.** `live-reaction-lifecycle.ts` arms a 5-second timer (`REACTION_FLIP_DELAY_MS`). When it fires, the timer removes `seen` and adds `running`. `restoreSeen` turns it back on first output or at the end of the turn. `running` maps to ⏳ in `channels/slack/live-ux.ts:6`, `channels/telegram/live-ux.ts:5` and `channels/discord/http-helpers.ts:112`. The lifecycle is shared by every provider (`app/bootstrap/live-execution.ts:212-217`).
- **The rule "is this for the employee".** `decideBatch` (`runtime/group-trigger-policy.ts:33`) checks four things:
  - the sender is on the reply list (`senderMayTrigger`);
  - mentions are not required (`requiresTrigger === false`), or the content matches the route's trigger, or `mentionsBot` is set;
  - the message arrived during a running turn;
  - the bot already spoke in the thread or in the replied-to message (`hasSentBotMessage`).
  Slack never sets `mentionsBot`. Instead, `decodeSlackMessage` rewrites a leading `<@BOT>` into the route's trigger when exactly one route matches, and strips it when several routes match (`normalize`, `channel-message-ingest.ts:254-263`). The admission queue thread is the message's own `thread_id` (`inbound-message-handoff.postgres.ts:227`). For Slack, `reply_to_message_id` is `thread_ts` when it differs from `ts`.
- **Dropped later.** A message is dropped later in these cases:
  - it has no configured route, in channels and DMs alike (`inbound-routing.ts:76-110`);
  - it comes from a service identity (`isServiceMessage`, `inbound-persistence.ts:35`);
  - it is from the bot itself (`is_from_me`);
  - it is a bot message or has an unsupported subtype;
  - it has no content after decoding.
- **Typing.** `SLACK_LIVE_UX_CAPABILITY.typing` is `'none'` (`channels/slack/live-ux.ts:10-11`). The dispatcher returns early for `'none'` (`runtime/live-ux-dispatcher.ts:550`). Slack has no `setTyping`. The canonical typing key is `typing\n${jid}` with no thread (`live-ux.ts:23-25`). The liveness heartbeat calls `setTyping(true)` every 4 seconds (`TYPING_HEARTBEAT_INTERVAL_MS`), also while delivering. It calls `setTyping(false)` on pause, stall and end (`group-liveness-state.ts`). The typing thread is `activeThreadId`. For a Slack channel root message this is the message `ts` (`slackChannelRootThreadId`, `runtime/group-reaction-target.ts:5-12`), and the reply goes into that thread. A DM outside a thread has no `activeThreadId`.
- **Existing status writer.** `sendSlackProgressUpdate` (`channel-delivery-helpers.ts:413`) first tries `handleSlackThreadProgressStatus` (`:445`, `thread-progress-status.ts:83`). That function sends progress text through `assistant.threads.setStatus`. The `Done.` text clears it with `''`. On failure it falls back to a progress card and logs a warning on every call.
- **Slack facts (docs.slack.dev, read 18 December 2026).**
  - `assistant.threads.setStatus` takes `channel_id`, `thread_ts` and `status`. An empty `status` clears the line. Slack clears it by itself when the app posts a reply, and after 2 minutes with no message. It is rate tier t5 (600 a minute per team).
  - The method page says it needs `chat:write` and accepts `assistant:write` "temporarily". It also says `agents.sessions.setStatus` replaces it.
  - Possible errors include `missing_scope`, `method_not_supported_for_channel_type` and `invalid_thread_ts`.
  - In DMs, setting a status on a new message opens a thread automatically.
  - App manifest: new apps can only use `features.agent_view` (`agent_description` is required, at most 300 characters). `assistant_view` is the older key.
- **Scopes and manifest.** `SLACK_APP_MANIFEST` (`cli/slack-install-scopes.ts`) holds only `oauth_config.scopes`. The `features` block is built in `slackCreateManifestUrl` (`channels/slack/setup-discovery.ts:110-144`). Advisory scope lists are never required (`slackBotScopeFailure` only checks `SLACK_REQUIRED_BOT_SCOPES`).

1. Early 👀 for messages the employee will answer (T1).
   - **Slack side.**
     - `connectSlackApp` gets an optional `onSaved(event)` input. In the `slack_event` listener, after `saveInboundEvent` returns `'saved'` and after `envelope.ack()`, it calls `void Promise.resolve(input.onSaved?.(classified.event)).catch(...)` with a debug log. It never awaits it, and it never runs for `'duplicate'` (a retried or paired event was already handled once). `SlackChannelDelivery.connect` passes `onSaved`, which calls `this.acknowledgeArrival(event)`.
     - Add `slackArrival(input)` to `channel-message-ingest.ts`. It returns `InboundArrival | undefined`, with no Slack calls:
       - It returns `undefined` for an event that `decodeSlackMessage` would drop before its lookups: no `channel` or `ts`, `bot_id`, an unsupported subtype, `edited`, `user === botUserId`, or empty text with no `files`.
       - It returns `undefined` when `botUserId` is still unknown (in that case the turn-start reaction still adds 👀).
       - It returns `undefined` for `kind !== 'message'`.
       - It returns `undefined` when no route matches and the channel is a group.
     - Move the route matching and `normalize` out of `decodeSlackMessage` into one helper, for example `slackRoutingView({ event, routes, providerAccountIds, botUserId })`, that returns the matches and `normalize`. `decodeSlackMessage` and `slackArrival` both use it, so the leading-mention and multi-route rules stay identical.
     - `InboundArrival` (in `channels/channel-provider.ts`): `{ chatJid, messageRef, threadId?, sender, content, hasAttachments, providerAccountIds }`. `content` is `normalize(event.text.trim())`. `providerAccountIds` holds the accounts of the matched routes, chosen as in `decodeSlackMessage`. `ChannelOpts` gains `acknowledgeArrival?: (arrival: InboundArrival) => Promise<void>`.
   - **Runtime side.**
     - New `runtime/arrival-receipt.ts` with `createArrivalReceipt(deps)`, where `deps` is `{ appId, routesForChat, getTriggerPattern, repository, resolvePersonIdentity?, addReaction, logger }`.
     - For each `providerAccountId`, it takes the routes from `routesForChat(chatJid, threadId, providerAccountId)`. It skips the account when the sender is a service identity (`createIfMissing: false`), or when that lookup fails.
     - For each route, it builds a one-message `NewMessage` preview: `id` and `external_message_id` set to `messageRef`, `thread_id` set to `threadId`, `reply_to_message_id` set to `threadId` when that differs from `messageRef`, and `is_from_me: false`. It then calls the existing `decideBatch({ group: route, chatJid, threadId, triggerPattern: getTriggerPattern(route.trigger), messages: [preview], receivedDuringTurn: new Set(), messageRepository: repository() })`.
     - On the first `true`, it calls `addReaction(chatJid, messageRef, 'seen', { providerAccountId, ...(threadId ? { threadId } : {}) })` and stops. Errors are caught and logged at debug level. The reaction goes through the live-UX dispatcher, so its warn and retry policy applies.
     - `createInboundPersistence` builds it from its own `routing`, `repository`, `getTriggerPattern`, `resolvePersonIdentity` and a new optional `addReaction` dependency, and returns `acknowledgeArrival`. `createChannelPersistenceHandlers` (`app/bootstrap/channel-persistence-handlers.ts`) takes `{ app, resolved, ops, runtimeSettings }` today and returns a hand-picked object. It gains a new `addReaction` dependency, which it passes to `createInboundPersistence`, and its returned object gains `acknowledgeArrival: inboundPersistence.acknowledgeArrival`. `channel-wiring.ts` passes `addReaction: liveUx.addReaction` (`liveUx` is created at `:155`, before the handlers at `:232`). The `...persistenceHandlers` spread in `channelOpts` (`:248`) then carries `acknowledgeArrival` to every channel. Only Slack calls it.
   - **The later reactions stay.** The turn-start `seen` (`onFirstProgress`) and continuation receipts (`runtime/continuation-receipts.ts`) still run. Slack treats them as no-ops (`already_reacted` and the reaction cache in `reactions.ts`). They still cover a message that the early rule skipped, for example one sent while a turn was running, or one that arrived before `botUserId` was known.
   - **Edge cases.**
     - Several messages in one batch each get 👀. Today only the newest one gets it. This is intended: each message shows that it arrived.
     - Session commands and `stop` get 👀, because they are for the employee and get an answer.
     - A file message with a caption is decided on its text, exactly as later. The enriched content starts with the same text (`channel-state.ts:577-578`).
     - Socket replay after reconnect (`reconnect-replay.ts`) does not call `onSaved`. Those messages are old, and the turn-start reaction covers them.
   - **Tests.**
     - T1: new `apps/core/test/unit/runtime/arrival-receipt.test.ts`, with only the repository, the identity lookup and `addReaction` faked. Mock the sender allowlist as `apps/core/test/unit/runtime/group-trigger-policy.test.ts` does. Arrivals carry content that is already normalized. One table of cases, one row each:
       - a DM route without mentions reacts;
       - a mention-required channel with content `just chatting` does not react;
       - a mention-required channel with content `@Main hello` reacts;
       - a sender not on the reply list does not react;
       - a thread reply where `hasSentBotMessage` is true reacts;
       - a service identity does not react;
       - no route does not react;
       - a failed identity lookup does not react.
       Also: two routes that both match make exactly one `addReaction` call, with the first matching account.
     - T1: in `apps/core/test/unit/channels/slack-socket-mode-lifecycle.test.ts`, "starts the arrival receipt after saving and acknowledging, without waiting for it". An `acknowledgeArrival` that never settles does not delay `ack`. A `'duplicate'` save does not call it. A `bot_id` event and an edited event do not call it. In the same file, "normalizes a leading bot mention in the arrival the same way as the decoded message": with one route, `<@UBOT> hello` arrives as `@Main hello`; with two routes, the mention is stripped and the content is `hello`.
     - T1: in `apps/core/test/unit/bootstrap/channel-wiring.test.ts`, "gives channels an arrival receipt that reacts through the bound channel": the opts passed to a provider's `create` include `acknowledgeArrival`, and calling it for an arrival on a DM route with no mention rule reaches the bound fake channel's `addReaction` with `seen`.
     - T1: end-to-end case in the new `apps/core/test/e2e/slack-live-receipt.postgres.e2e.test.ts`, "reacts with eyes while Slack is still looking up the sender, and leaves messages the employee will not answer alone":
       - Use the harness in `policy` mode: channel `C2`, sender `U1` allowed, trigger `@Main`, mention required.
       - The Bolt fake's `users.info` waits on a barrier.
       - Emit `<@UBOT> hello` from `U1`. Before releasing the barrier, the recorded `reactions.add` has `channel=C2`, `timestamp=<ts>`, `name=eyes`.
       - Release the barrier, then drain. The reply prompt contains the message.
       - Then emit `just chatting` from `U1` and `<@UBOT> hi` from `U9` (not allowed), and drain. Neither `ts` has any `reactions.add`.
       - Do not assert wall-clock time.

2. "is thinking…" while the employee works (T2).
   - **Capability.**
     - `SLACK_LIVE_UX_CAPABILITY.typing` becomes `'expiring'`.
     - The canonical typing key becomes `typing\n${jid}\n${threadId ?? ''}`, so two threads in one channel do not share a queue.
     - `SlackChannelDelivery.setTyping(jid, isTyping, { threadId, signal })` reads `channelId` from `parseJid` and `threadTs` from `slackThreadTsFromThreadId(threadId)`. With no `threadTs` it returns without a Slack call (the DM rule in the Ruling). Otherwise it calls `threadStatus.thinking(...)` when `isTyping` is true, and `threadStatus.clear(...)` when it is false.
   - **One status owner per Slack adapter.** Add `createSlackThreadStatus({ app: () => this.app, logger })` to `thread-progress-status.ts`. It keeps one entry per `channelId:threadTs`: `{ text, sentAt, progressText?, replied }`. Both writers use it.
     - `thinking`:
       - It skips while the channel is refused (item 3), or after `replied` is true.
       - Otherwise it writes `progressText ?? SLACK_THINKING_STATUS` (`'is thinking…'`).
       - It skips the write when the same text was sent less than 30 seconds ago. The 4-second heartbeat then costs about 2 Slack calls a minute per thread, well inside the 2-minute expiry and tier t5.
     - `progress(text)` replaces the body of `sendSlackThreadProgressStatus`:
       - It writes the progress text and records it as `progressText`, so the next `thinking` refresh resends that text instead of overwriting it. Progress text wins while it is active.
       - The `Done.` clear goes through `clear`.
       - While the channel is refused, it returns `false` at once, so the progress card fallback runs with no Slack call and no warning.
     - `replyPosted(channelId, threadTs)` sets `replied` on an existing entry only. It never creates one, so the map holds only threads with a live status. It does this because Slack clears the line itself when the app replies. `SlackChannelDelivery.sendMessage` and `sendStreamingChunk` call it after a successful post that has a thread. After that, the heartbeat that keeps running in the `delivering` phase does not bring "is thinking…" back under the answer.
     - `clear` writes `''` only when the entry has a live, unreplied status. In every case it then deletes the entry. Pause (waiting for a person), stall and end all reach it through `setTyping(false)`. A later `resume` shows the line again.
   - **Where the line shows (Ruling below).** Slack documents the status for DM threads and threads in the Agents & AI Apps panel. There, `thread_ts` is the message's `thread_ts`. For a channel message, the adapter still tries once, with the root message `ts` (where the reply goes) or the channel thread's `thread_ts`. If Slack refuses with `method_not_supported_for_channel_type`, the item 3 latch skips that channel for 10 minutes. A live log showed `ok` for a clear (`''`) call in a channel thread, which does not prove that a non-empty status works there. A DM outside a thread gets no line.
   - **Tests.**
     - T2: in `apps/core/test/unit/channels/slack.test.ts`, delete "does not expose Slack as typing-capable". Add "shows the thinking status in the reply thread and clears it at the end", with only `app.client.apiCall` faked:
       - `setTyping(true, { threadId })` sends `assistant.threads.setStatus` with `channel_id`, `thread_ts` and `status: 'is thinking…'`.
       - A second call within 30 seconds sends nothing.
       - After a progress status, the refresh resends the progress text.
       - After `sendMessage` into that thread, `setTyping(true)` sends nothing.
       - `setTyping(false)` before any reply sends `status: ''`.
       - With no thread, nothing is sent.
     - T2: in `apps/core/test/unit/runtime/live-ux-dispatcher.test.ts`, update the Slack expectation in "declares truthful built-in adapter capabilities without inferred operations" to `typing: 'expiring'`. Add a case to "routes reactions and typing to the account that owns the route", or a new case, showing that typing for two Slack threads in one channel runs in separate lanes.
     - T2: end-to-end case in `slack-live-receipt.postgres.e2e.test.ts`, "shows is thinking in the reply thread while the employee works and clears it at the end":
       - The harness's `liveUx` option also registers a DM route `D1` (`conversationKind: 'dm'`, mentions not required).
       - Emit a DM thread message `{ channel: 'D1', user: 'U1', ts, thread_ts: <root ts>, text: 'plan this' }`.
       - `runAgent` waits until the recorded `apiCall` has `assistant.threads.setStatus` with `channel_id=D1`, `thread_ts=<root ts>` and `status='is thinking…'`, then returns its reply.
       - After the turn, the last status call for that thread has `status=''`. (In the harness the reply goes to the fake runtime, not to Slack, so the line is cleared at the end of the turn.)

3. Quiet fallback when Slack refuses (T2).
   - Bolt's `WebClient` throws on `ok: false`. It throws a platform error (`code: 'slack_webapi_platform_error'`) with the Slack code in `err.data.error` (`node_modules/@slack/web-api/dist/WebClient.js:231-235`, `platformErrorFromResult`). So `createSlackThreadStatus` reads the Slack code from a thrown platform error's `err.data.error`, and also from a returned `{ ok: false, error }`, which it keeps as a guard. Both go through one classification.
   - A code is a refusal unless it is one of `ratelimited`, `internal_error`, `fatal_error`, `service_unavailable` or `request_timeout`. `WebClient` already retries `ratelimited` internally, so that code rarely reaches this branch.
     - A refusal latches for 10 minutes. It latches for the whole adapter account on `missing_scope`, `not_allowed_token_type`, `invalid_auth`, `token_revoked`, `account_inactive` and `team_access_not_granted`. Otherwise it latches for the channel.
     - On a refusal, log one `warn` per latch, with `channelId`, `threadTs` and the Slack code, and resolve without throwing. The dispatcher then logs nothing, and the next heartbeat makes no Slack call.
     - When the latch expires, the next `thinking` tries once again. So a reinstall shows the line within 10 minutes, with no restart.
   - A transient code, or a thrown error with no Slack code (HTTP error, network error, timeout), is never latched. `setTyping` throws, so the dispatcher's existing warn plus one retry applies. The `progress` path returns `false`, as today.
   - 👀 never depends on the status, because reactions use a separate Slack method (`reactions.add`) and a separate dispatcher target.
   - **Tests.**
     - T2: in `slack.test.ts`, "skips the thinking status quietly for 10 minutes after Slack refuses it", with fake timers. The fake `apiCall` throws refusals shaped like `platformErrorFromResult`: an `Error` with `code: 'slack_webapi_platform_error'` and `data: { ok: false, error: '<code>' }`. One extra row returns `{ ok: false, error: 'missing_scope' }` and latches the same way.
       - `missing_scope` gives one `apiCall` and one warning across ten `setTyping(true)` calls in two threads, and `setTyping` resolves.
       - After 10 minutes, one new call is made.
       - `method_not_supported_for_channel_type` latches only that channel.
       - `ratelimited` makes `setTyping` reject and is not latched.
       - While the latch holds, a progress update returns `false` with no `apiCall`.
     - T2: end-to-end case in `slack-live-receipt.postgres.e2e.test.ts`, "keeps eyes and the reply when Slack refuses the thinking status, and asks Slack only once":
       - The Bolt fake's `apiCall` throws a `platformErrorFromResult`-shaped `missing_scope` error for `assistant.threads.setStatus`, as the real `WebClient` does.
       - Two addressed messages run two turns in a row.
       - Both messages have `reactions.add name=eyes`, and both prompts reach `runAgent`.
       - Across both turns there is exactly one `assistant.threads.setStatus` call.

4. 👀 stays, with no ⏳ (T1).
   - `createLiveReactionLifecycle` keeps `addReaction`, `options` and `optionsFor`. `onFirstProgress` adds `seen` once, with the merged account and thread options. Without `options`, `findProviderAccountBinding` finds no binding when two accounts own the same chat (`channel-wiring-route-provider-account.ts:51-52`), and the turn-start 👀 would be lost.
   - Delete only the timer, `REACTION_FLIP_DELAY_MS`, `removalMode`, `removeReaction`, `restoreSeen` and the `transition` queue from `live-reaction-lifecycle.ts`. The lifecycle returns only `onFirstProgress`. `live-execution.ts:212-217` still passes `addReaction` and `options: account`, drops `removeReaction` and `removalMode`, and stops passing the lifecycle's first-output and end hooks. The optional hook options of `processGroupMessages` stay, because other callers and tests use them.
   - Keep the deletion that narrow. `removeReaction` and `reactionRemovalMode` still flow through `liveUxReactionSinks` (`runtime-services.ts:511`), `channel-wiring-types.ts:305-315` and `runtime-services.test.ts:191-192`. Leave them, and leave the optional fields on the `live-execution.ts` input. Removing them is a later clean-up, not this story.
   - The adapters' `removeReaction` and the dispatcher's removal stay. They are part of the declared capability (decision 0110 point 1) and have their own tests.
   - Delete the `running` mapping in `channels/slack/live-ux.ts`, `channels/telegram/live-ux.ts` and `channels/discord/http-helpers.ts`.
   - **Tests.**
     - T1: in `apps/core/test/unit/bootstrap/live-reaction-lifecycle.test.ts`:
       - Replace the case at about line 18 with "keeps the seen reaction through a long turn". With fake timers advanced 60 seconds, the only call is one `addReaction(..., 'seen', ...)`. Do not assert that any other emoji is absent.
       - Delete the cases at about lines 38, 56, 88 and 110 (terminal cleanup before output, restoring at the end after a hung add, serializing timer and output cleanup, and the `all` removal mode). Each one tests the deleted swap or restore path. The bound on a hung first reaction stays pinned by `bounds and detaches a first reaction that never settles` in `group-liveness-state.test.ts`.
       - Keep the thread cases at about lines 133 and 159, with the first renamed "uses the selected reaction target thread for the seen reaction". They now check only the `seen` add, and they keep proving the `options` and `optionsFor` routing.
     - T1: update `apps/core/test/unit/runtime/liveness-flow.test.ts` (it passes `removeReaction` and `removalMode` to the lifecycle at about lines 55-56) and `apps/core/test/unit/channels/discord/discord.test.ts` (about lines 2131 and 2185) only where they use the removed lifecycle inputs or the deleted mapping. Their user-visible assertions stay. `apps/core/test/harness/stateful-liveness-provider.ts` keeps its `removeReaction`, which the dispatcher tests use.
     - T1: end-to-end case in `slack-live-receipt.postgres.e2e.test.ts`, "keeps the eyes reaction as the only reaction through the reply":
       - The harness `drain` passes the real `createLiveReactionLifecycle({ addReaction, options })` hooks to `processGroupMessages`, as `live-execution.ts` does.
       - `runAgent` holds the turn for a real 6 seconds before it replies. That is longer than the 5-second swap delay of today's code, so the case fails on today's code. Fake timers are not used, because the turn runs on real Postgres.
       - After the reply, every Slack reaction call for the message is `reactions.add` with `name=eyes`, and there is no `reactions.remove`.

5. Permission, feature, guide and decision (T2).
   - **Scopes.**
     - In `cli/slack-install-scopes.ts`, add `SLACK_ASSISTANT_BOT_SCOPES = ['assistant:write'] as const`.
     - Add it to `SLACK_OPTIONAL_BOT_SCOPES` (never required), so `missingSlackBotScopes().feature`, `slackBotScopeWarning` and the "Optional bot scopes" line of `slackSetupNoteText` name it.
     - Add a fourth `slackManifestPermissionGroups()` group:
       - title "Show when your employee is thinking";
       - description "Show an "is thinking…" line in Slack while your employee works on a reply.";
       - scopes `['assistant:write']`.
   - **Feature.** In `slackCreateManifestUrl` (`setup-discovery.ts`), add `features.agent_view: { agent_description: 'Your AI employee in Slack.' }`. Add no new bot events: `message.im` already carries thread messages, and the code does not use `assistant_thread_started`.
   - **Guide.** In `docs/operations/slack-app-install.md`:
     - add `assistant:write` to the scope list;
     - add a short paragraph: what it is for; that Slack's method page says `chat:write` alone may soon be enough; the four update steps from "What changes for you"; and that DMs open in the Agents & AI Apps panel once the feature is on;
     - add `agent_view` to the manifest snippet.
   - **Decision.**
     - `forge decision new slack-thinking-status`, titled "Slack shows a thinking status and an early seen reaction".
     - The body says "Amends 0110 decision 1", following the precedent in `0125-host-only-template-amendment.md`.
     - It records:
       - Slack declares `typing: 'expiring'`, delivered as the Slack thread status "is thinking…", with progress text taking priority;
       - 👀 is added when a message the employee will answer arrives, using the same rule as the turn;
       - the ⏳ swap is removed for every provider;
       - the refusal latch.
       It names the Slack deprecation note as a consequence.
     - Edit locked decision 1 in `docs/specs/live-2-liveness-hardening.md` to point to the new record. Leave 0110 points 2 and 3 untouched.
     - The record stays `proposed` until the owner confirms. Agents never run `decision accept`.
   - **Docs that name the old tests.** In `apps/core/AGENTS.md` (lines 9, 11, 357-359):
     - replace "does not expose Slack as typing-capable" with the new `slack.test.ts` case names;
     - replace "flips seen to running after five seconds and restores seen on first output" with "keeps the seen reaction through a long turn" (T1 owns that line);
     - change "Slack declares typing absent rather than exposing a no-op" to the new behaviour.
   - **Tests.**
     - T2: in `apps/core/test/unit/cli/slack.test.ts`:
       - the manifest case expects `[...SLACK_REQUIRED_BOT_SCOPES, ...SLACK_OPTIONAL_BOT_SCOPES]` with `assistant:write`;
       - the permission groups end with the "Show when your employee is thinking" group;
       - `slackBotScopeFailure` is `undefined` for a header without `assistant:write`.
     - T2: in `apps/core/test/unit/cli/slack-reaction-install.test.ts`, add `...SLACK_ASSISTANT_BOT_SCOPES` to the full-scope header of "accepts messaging access without reactions and gives reauthorization advice".
     - T2: in `apps/core/test/unit/control/server/browser-onboarding.test.ts` (manifest case, about line 502), expect `features.agent_view.agent_description` to be set.
     - No end-to-end test for this item (settings and docs). The existing "connects Slack with guidance, resumes and reconnects" loop over `slackPermissionGroups` picks up the new group unchanged.

**Harness (shared by both parts).** `apps/core/test/harness/slack-replay-runtime.ts` gets an option, for example `createSlackReplayRuntime('policy', undefined, { liveUx: true })`:
- The Bolt mock's `client` gains `apiCall(method, args)`, which records calls and answers through a switch. `users.info` can wait on a barrier.
- `fetch` is stubbed to record `reactions.add` and `reactions.remove` and answer `{ ok: true }`.
- `channelOpts.acknowledgeArrival` comes from the harness's `createInboundPersistence({ ..., addReaction })`.
- `addReaction` and `setTyping` come from `createLiveUxDispatcher({ findBinding })`, bound to the connected `SlackChannel`s. The fake channel runtime's `setTyping` and `addReaction` are replaced with the dispatcher's, so runtime typing reaches the real Slack adapter.
- T1 adds the reaction and arrival parts. T2 adds `apiCall` and the typing binding.

## Tasks

**T1 is done when**

- A Slack message the employee will answer gets 👀 as soon as Slack's event is saved, without waiting for name lookup, file download, queueing or the quiet window. The check uses the same rule as the turn, so a message the employee will not answer gets none.
- 👀 is the only reaction through a turn in every provider.

**T2 is done when**

- Slack shows "is thinking…" in the DM or AI app thread while the employee works. Channel threads try it once and fall back through the latch if Slack refuses. Progress text takes priority, and the line is not brought back after the reply. It is cleared on pause, stall and end.
- A refused status, whether thrown by `WebClient` or returned as `ok: false`, is skipped quietly with one warning, and is tried again after 10 minutes.
- New apps ask for `assistant:write` and turn on `agent_view`. The guide and the decision record are updated.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Eyes as soon as a message for the employee arrives | `InboundArrival` and `ChannelOpts.acknowledgeArrival`. `slackArrival` and a shared `slackRoutingView` (route matching and leading-mention `normalize`) used by `decodeSlackMessage` too. An `onSaved` hook in the Socket Mode listener that runs after save and ack without being awaited, never for duplicates. `runtime/arrival-receipt.ts`, which calls the existing `decideBatch` on a one-message preview per route and adds `seen` through the live-UX dispatcher. `createInboundPersistence` returns `acknowledgeArrival`, wired with `liveUx.addReaction` in `channel-wiring.ts`. The reaction lifecycle reduced to one `seen` add that keeps its account and thread `options`. `live-execution.ts` stops passing the removal inputs, and the `running` emoji mappings are deleted. `createChannelPersistenceHandlers` gains `addReaction` and returns `acknowledgeArrival`. The harness arrival and reaction parts. About 160 production lines and 220 test lines. | 1, 4 | `apps/core/src/channels/channel-provider.ts`, `apps/core/src/channels/slack/channel-message-ingest.ts`, `apps/core/src/channels/slack/channel-connect.ts`, `apps/core/src/channels/slack/channel-delivery.ts`, `apps/core/src/runtime/arrival-receipt.ts`, `apps/core/src/runtime/inbound-persistence.ts`, `apps/core/src/app/bootstrap/channel-persistence-handlers.ts`, `apps/core/src/app/bootstrap/channel-wiring.ts`, `apps/core/src/app/bootstrap/live-reaction-lifecycle.ts`, `apps/core/src/app/bootstrap/live-execution.ts`, `apps/core/src/channels/slack/live-ux.ts`, `apps/core/src/channels/telegram/live-ux.ts`, `apps/core/src/channels/discord/http-helpers.ts`, `apps/core/AGENTS.md` | New `apps/core/test/unit/runtime/arrival-receipt.test.ts` (rule table, one reaction per message); "starts the arrival receipt after saving and acknowledging, without waiting for it" and "normalizes a leading bot mention in the arrival the same way as the decoded message" in `apps/core/test/unit/channels/slack-socket-mode-lifecycle.test.ts`; "gives channels an arrival receipt that reacts through the bound channel" in `apps/core/test/unit/bootstrap/channel-wiring.test.ts`; "keeps the seen reaction through a long turn" replacing the flip case, four swap and restore cases deleted and the two thread cases kept in `apps/core/test/unit/bootstrap/live-reaction-lifecycle.test.ts`; lifecycle-input and mapping updates in `apps/core/test/unit/runtime/liveness-flow.test.ts` and `apps/core/test/unit/channels/discord/discord.test.ts`; end-to-end "reacts with eyes while Slack is still looking up the sender, and leaves messages the employee will not answer alone" (item 1) and "keeps the eyes reaction as the only reaction through the reply" (item 4) in the new `apps/core/test/e2e/slack-live-receipt.postgres.e2e.test.ts`, with the harness changes in `apps/core/test/harness/slack-replay-runtime.ts`; existing `apps/core/test/e2e/slack-replay.postgres.e2e.test.ts` and `apps/core/test/e2e/inbound-inbox.postgres.e2e.test.ts` stay green | | yes | |
| T2 | "is thinking…" in Slack and the new permission | Slack `typing: 'expiring'` with a per-thread canonical key. `SlackChannelDelivery.setTyping`. `createSlackThreadStatus`, the one owner of the Slack status line: a `thinking` refresh throttled to 30 seconds, progress text taking priority, `replyPosted` called from `sendMessage` and `sendStreamingChunk`, `clear`, and a 10-minute refusal latch per channel or per account with one warning. `sendSlackProgressUpdate` uses it. `SLACK_ASSISTANT_BOT_SCOPES` as an advisory scope with its own permission group. `features.agent_view` in the create-app manifest. The install guide. The `slack-thinking-status` decision record (proposed) amending 0110 decision 1, and the live-2 spec pointer. `apps/core/AGENTS.md` test names. The harness `apiCall` and typing binding. About 170 production lines and 230 test lines. | 2, 3, 5 | `apps/core/src/channels/slack/live-ux.ts`, `apps/core/src/channels/slack/thread-progress-status.ts`, `apps/core/src/channels/slack/channel-delivery.ts`, `apps/core/src/channels/slack/channel-delivery-helpers.ts`, `apps/core/src/cli/slack-install-scopes.ts`, `apps/core/src/channels/slack/setup-discovery.ts`, `docs/operations/slack-app-install.md`, `docs/decisions/*-slack-thinking-status.md`, `docs/specs/live-2-liveness-hardening.md`, `apps/core/AGENTS.md` | "shows the thinking status in the reply thread and clears it at the end" and "skips the thinking status quietly for 10 minutes after Slack refuses it" (thrown platform errors and `ok: false`) in `apps/core/test/unit/channels/slack.test.ts`, which also deletes the old typing-absent case; the Slack capability and thread-lane cases in `apps/core/test/unit/runtime/live-ux-dispatcher.test.ts`; scope, group and still-connects cases in `apps/core/test/unit/cli/slack.test.ts`; the full-scope header in `apps/core/test/unit/cli/slack-reaction-install.test.ts`; the manifest `agent_view` expectation in `apps/core/test/unit/control/server/browser-onboarding.test.ts`; end-to-end "shows is thinking in the reply thread while the employee works and clears it at the end" (item 2) and "keeps eyes and the reply when Slack refuses the thinking status, and asks Slack only once" (item 3) in `apps/core/test/e2e/slack-live-receipt.postgres.e2e.test.ts`, with the harness changes in `apps/core/test/harness/slack-replay-runtime.ts` | T1 | yes | |

New moving parts: none

## Notes

- **Order.** T1 runs first. It owns `ChannelOpts`, the Slack `connect` path in `channel-delivery.ts`, the `running` line in `channels/slack/live-ux.ts`, the lifecycle line in `apps/core/AGENTS.md` and the new end-to-end file with its harness. T2 waits for T1 because it changes `channel-delivery.ts`, `channels/slack/live-ux.ts` and `apps/core/AGENTS.md` again. After T1 alone, 👀 is early and stays. T2 adds the status line and the permission.
- **Proof.**
  - End-to-end tests run nightly. The named cases in `apps/core/test/e2e/slack-live-receipt.postgres.e2e.test.ts` are the proof for review.
  - Pull request CI runs the unit tests.
  - No new Postgres integration test is needed, because no storage contract changes. The early rule reads only through the existing `hasSentBotMessage` and identity lookup, and the end-to-end cases cross them on Postgres.
  - Live Slack checks run only if the owner asks.
- Ruling: the early 👀 is added from the Socket Mode listener, right after the event is saved and acknowledged, and it is never awaited - that is the earliest point where the event is durable. It runs before the inbox worker, name lookup, file download, admission and the quiet window, and it can never delay Slack's acknowledgement or cause a redelivery.
- Ruling: the early check calls the existing `decideBatch` on a one-message preview, with no running-turn input and the message's own thread as the queue thread - so a message the employee will ignore never gets 👀. The rule is literally the one the turn uses later, not a copy. The only input left out is "arrived during a running turn", which needs turn state. Those messages still get 👀 from the existing continuation receipt.
- Ruling: Slack's leading-mention rewrite and multi-route selection move into one helper used by both `decodeSlackMessage` and `slackArrival` - Slack never sets `mentionsBot`, so the mention is only seen through that rewrite. Two copies would drift.
- Ruling: service-identity senders, the bot itself, unknown `botUserId`, duplicate saves and replayed history get no early 👀 - each is dropped later or is already covered by the turn-start reaction. Session commands and `stop` do get 👀, because they are for the employee and get an answer.
- Ruling: the early reaction goes through the live-UX dispatcher (`liveUx.addReaction`), not straight to Slack - it keeps the account routing, the warn-level diagnostics and the single rate-limit retry from decision 0110 point 2.
- Ruling: the ⏳ swap is removed for every provider, not only Slack - the lifecycle is shared. Telegram and Discord already show typing while the employee works, so ⏳ adds nothing. Gating it to Slack would keep a timer and a per-provider flag for no user benefit. "What changes for you" says this plainly, so the owner approves it.
- Ruling: replies to a direct message sent outside a thread stay at the top level, as today - Slack's AI-apps guide (read 18 December 2026) says an app "can respond to the user directly or it can respond in thread", and that Slack groups app conversations into threads by itself. Replying in a thread in every DM would split each DM's history per thread, which is a bigger change than this story. If a live check shows top-level replies look wrong in the Agents & AI Apps panel, that is a follow-up item.
- Ruling: "is thinking…" is promised only for DM threads and AI app panel threads, where Slack documents `assistant.threads.setStatus`. Channel messages still try once and fall back through the latch - Slack may answer `method_not_supported_for_channel_type` there, and the only live evidence is an `ok` on a clear call. The owner part says this plainly, and the item 2 end-to-end case uses a DM thread.
- Ruling: "is thinking…" shows only where the reply will land, meaning when the turn has an `activeThreadId`. A channel root message uses its own `ts`, because the reply already goes into that thread. A thread reply uses its `thread_ts`. A DM outside a thread gets 👀 only - Slack's docs say a status on a new DM message opens a thread automatically, and the reply would not go there.
- Ruling: one status owner per Slack adapter, shared by typing and progress. Progress text wins while it is active, a refresh is throttled to 30 seconds, and no refresh happens after the app posts into the thread - this resolves the two writers: the 4-second heartbeat would otherwise overwrite progress text, cost 15 calls a minute per thread, and bring "is thinking…" back under the answer during delivery.
- Ruling: when Slack refuses `setStatus` with any non-transient code, the adapter logs one warning and skips the status for 10 minutes, for the channel, or for the account on scope and auth codes. Transient codes are never latched - the owner asked for "log once, don't retry each heartbeat". A time limit instead of "forever" lets a reinstall work without a restart. `method_not_supported_for_channel_type` is a real possibility in channels.
- Ruling: keep `assistant:write` as the owner asked, and make it advisory, never required - Slack's `assistant.threads.setStatus` page (read 18 December 2026) says `chat:write`, which is already required, is enough, and that `assistant:write` is accepted only "temporarily". So the permission may not be what makes the line work. The Agents & AI Apps feature and the conversation type matter more, and the refusal latch covers both. The guide says this.
- Ruling: the manifest uses `features.agent_view` with `agent_description`, not `assistant_view` - Slack's manifest reference says new apps can only use `agent_view`, and that `assistant_view` is deprecated in February 2027.
- Ruling: the status uses `assistant.threads.setStatus` with the text "is thinking…", kept behind one function in `thread-progress-status.ts` - it is the method the code already calls, and it is the only one that takes the owner's text. `agents.sessions.setStatus` takes only fixed states such as `processing`. If Slack retires the old method, the switch is a one-file change. That would be a later item, not this story.
- Ruling: the decision is a new record that "Amends 0110 decision 1" (precedent 0125), not a `--supersedes` of 0110 - points 2 and 3 of 0110 (the dispatcher and typing resuming after a stall) still hold, and superseding would retire them. The record stays `proposed` until the owner confirms it in chat. The coordinator then runs `forge decision accept slack-thinking-status --by "<owner>"` with the `Confirmed-by:` trailer.
- Ruling: `docs/specs/live-1-ambient-liveness.md` and `docs/architecture/messaging-hotpath-and-liveness-goal-prompt.md` are left as they are - they are history for shipped stories. The live-2 spec is updated only because the intake names its locked decision 1.
