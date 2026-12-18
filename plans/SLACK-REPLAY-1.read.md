---
reader: claude (opus), a subagent of this Claude Code session because the reader is this session's tool
read_at: 2026-12-11T09:31:44.861289+00:00
seconds:
read_hash: 8bd0118a5fcbde2e1a23879c0814e240216c88ba
round: 2
passed: yes
doc_seen: 8bd0118a5fcbde2e1a23879c0814e240216c88ba
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: 798bf7ab6310131384d319862d8b75f21a802111
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation:
session: ee11352a-f349-4ea3-83f8-d0bf8dad11ed
loop_choice:
loop_reason:
read_bar: narrow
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

1. Blocking: Messages that were edited during the outage get filtered out of recovery, and the cursor then moves past them for good. Item 3 tells the builder to reuse the live create filters, and those filters drop any message that carries Slack's `edited` field.
   - Raise: Not done: item 1 (and item 3's "resume without skipping messages"). The live Slack create filter in `/apps/core/src/channels/slack/channel-message-ingest.ts:128` is `if (event.edited) return;`. The same line exists on `origin/task/MSG-1-T1`, where the MSG-1 classifier is being built from this code.
   - Plan item 3 says "Use the shared create filters for bots and unsupported entries" and "keep ... edits and deletes on their existing live paths". That sends the builder straight to this filter.
   - `conversations.history` and `conversations.replies` return each message in its current state. A message posted while the connection was down and corrected before reconnect comes back with `edited: {user, ts}`.
   - The filter treats it as not eligible. Item 3 then says "Assert that the saved cursor advances through the completed scan", so the cursor moves past it. The message never reaches the agent and no later pass retries it.
   - Line 124 (`if (!event.channel || !event.ts) return;`) is a second sign that the live filter does not fit history entries: history message objects have no `channel` field.
   - Already settled? No. MSG-1's "Edits keep today's behavior" line (`plans/MSG-1.md:76`) covers live `message_changed` events. It is not in `docs/decisions/` and has no `Decided:` or `Ruling:` line, and it does not cover a new message that recovery reads from history.
   - Tests: no test in T1 or T2 includes an edited history entry. `recovers missed Slack messages after reconnect from durable conversation cursors` and `resumes a partial Slack history scan and applies live sender and trigger rules` both pass while edited messages are silently dropped.
   - Fix: one rule saying recovery treats a history entry that has `edited` as an ordinary create using its current text, plus one edited entry in the item 1 recovery test.
   - Case: normal use - a user posts during a restart or a disconnect lasting a few minutes, fixes a typo before Gantry reconnects, and the message never reaches the agent.
   Gain 4, Work 1, Harm 3

Disposition: keep the recovery rule now treats an edited history entry as an ordinary create with its current text, and the item 1 recovery test includes one edited message.

## Round 2

No findings.
