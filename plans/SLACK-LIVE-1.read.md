---
reader: claude (opus), a subagent of this Claude Code session because forge.toml's tools is claude
read_at: 2026-12-17T21:40:54.719864+00:00
seconds:
read_hash: 1ed204450d1ef21ab66bed5d2a593c3cb4a9ebda
round: 2
passed: yes
doc_seen: 1ed204450d1ef21ab66bed5d2a593c3cb4a9ebda
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: 0656f47b4ab2735fdc1c4acaecd282e0226f7154
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation:
session:
loop_choice:
loop_reason:
read_bar: narrow
run_started_at: 2026-12-17T21:39:24.307853+00:00
run_ended_at: 2026-12-17T21:40:54.643888+00:00
---
# Cold read notes

Written by `forge read`. Under every blocking finding, write one disposition line, amend the
doc, then run `forge read <doc>` again until a round has no blocking notes. Notes marked
`Advisory:` are recorded without requiring a disposition or another round:

- `Disposition: cut` when the edit only removes or narrows plan text;
- `Disposition: defer` when the item moved to the spec's Out of scope;
- `Disposition: keep <one-line reason>` otherwise.

If a repair would add a table, column, flow, sign-in or question, defer it or ask the owner.

A finding inside What counts is cut or deferred. Keep one only when it falls outside that boundary
or is factually wrong or not worth the change, and give as the reason the Leave out line, the
missing Raise line, the cited fact that disproves it, why it is not worth the change, or the
human's `Decided:` line.

Only a genuine trade-off goes to the human, as a question with options.

## Round 1

1. Blocking: Item 3's refusal latch can never trigger in production. Bolt's WebClient throws on ok:false (node_modules/@slack/web-api/dist/WebClient.js:231-235, platformErrorFromResult, code in err.data.error), but the plan treats a refusal as an ok:false result and every thrown error as transient, so missing_scope or method_not_supported_for_channel_type would warn and retry on every heartbeat; tests pass only because fakes return ok:false. Repair: classify thrown platform errors by err.data.error with the same refusal/transient lists, keep the ok:false guard, and make unit and e2e fakes throw platformErrorFromResult-shaped errors.
Disposition: keep item 3 now reads the Slack code from thrown platform errors (err.data.error) and ok:false through one classification, and the unit and e2e fakes throw platformErrorFromResult-shaped errors
Blocking: Early eyes production wiring contradicts the code. createChannelPersistenceHandlers (app/bootstrap/channel-persistence-handlers.ts) takes only { app, resolved, ops, runtimeSettings } and returns a hand-picked object without acknowledgeArrival; the e2e harness injects channelOpts.acknowledgeArrival directly, bypassing channel-wiring.ts. Repair: state it takes a new addReaction dependency passed from liveUx.addReaction in channel-wiring.ts, returns acknowledgeArrival, and add a unit assertion that wired channelOpts expose acknowledgeArrival.
Disposition: keep item 1 now names the new addReaction dependency and the returned acknowledgeArrival on createChannelPersistenceHandlers, and adds a channel-wiring.test.ts case
Blocking: The plan drops the lifecycle's account and thread routing. live-execution.ts:212-217 passes options: account today (providerAccountId plus route thread) merged by optionsFor; without it findProviderAccountBinding returns undefined when two accounts own the jid (channel-wiring-route-provider-account.ts:51-52) and turn-start eyes is dropped. Repair: keep options and optionsFor, remove only removeReaction, removalMode, timer, restoreSeen and queue, and name what happens to existing cases at live-reaction-lifecycle.test.ts:38,56,88,110.
Disposition: keep item 4 now keeps options and optionsFor, deletes only the swap and restore parts, and names the fate of each existing lifecycle case
Blocking: The Done-when 4 e2e cannot fail on today's code because the harness turn finishes in milliseconds and the swap fires only after REACTION_FLIP_DELAY_MS (5 s). Repair: hold the turn past 5 s (fake timers advanced at least 6 s or a real wait) and assert only reactions.add eyes and no reactions.remove.
Disposition: keep the item 4 e2e now holds the turn for a real 6 seconds, past the 5-second swap delay, before asserting only eyes adds and no removals
Blocking: What changes for you promises is thinking in channel threads, but Slack documents assistant.threads.setStatus for assistant threads and returns method_not_supported_for_channel_type for other conversation types. Repair: say plainly the line is supported in direct-message and Agents & AI Apps threads and Slack may refuse it in channel threads, leaving eyes and the reply; point the item-2 e2e at a DM thread or stop presenting the channel case as supported.
Disposition: keep the owner part and Done-when 2 now promise the line only in DM and AI app threads, say channel threads may be refused, and the item 2 e2e uses a DM thread
Advisory: arrival-receipt.test.ts mention rows exercise slackRoutingView/slackArrival, not createArrivalReceipt; drive them through slackArrival and mock sender-allowlist as group-trigger-policy.test.ts does.
Advisory: replyPosted should only flag existing entries to avoid unbounded map growth; replied ends is thinking for the rest of a turn after any mid-turn message.
Advisory: WebClient default retryConfig retries ratelimited internally, so it rarely reaches the transient branch.

## Round 2

2. Blocking: The item 4 end-to-end test still cannot fail on today's code. The harness drain builds createLiveReactionLifecycle({ addReaction, options }) with no removalMode, and today's lifecycle starts the swap timer only when removalMode is passed (live-reaction-lifecycle.ts:82), so the 6-second hold proves nothing and the claim at plan line 181 is false; the unit case at line 175 has the same gap. Repair: move the lifecycle construction in live-execution.ts:212-217 into one small exported helper used by both live-execution.ts and the harness drain, so the e2e runs the production setup; or drop the hold and the claim and prove item 4 by removing removalMode/removeReaction from the lifecycle input type plus the unit case.
Advisory: The other four round-1 findings are resolved against the code.
Advisory: In policy mode the harness sets requiresTrigger for every route; the new D1 route must override it to false or the item 2 DM thread message will not start a turn.
