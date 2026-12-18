---
reader: codex (gpt-6.1-sol)
read_at: 2026-12-17T10:09:21.351935+00:00
seconds: 28.442
read_hash: b5bc08cbf3b602a0095aad078f17952fc1e10eeb
round: 3
passed: yes
doc_seen: b5bc08cbf3b602a0095aad078f17952fc1e10eeb
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: 85fb70d06b00784bde43486babdcc3cda1734598
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation: 01a28370-31c8-7940-a80a-d05b1480f38b
session:
loop_choice:
loop_reason:
read_bar: narrow
run_started_at: 2026-12-17T10:08:52.817488+00:00
run_ended_at: 2026-12-17T10:09:21.247004+00:00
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

1. Blocking: Not done: item 1: the saved-person lookup can exceed its own request limit.
   Raise: Functional.
   Case: normal use - reload three channels with 40 distinct selected people each.
   [The plan](/plans/SLACK-PEOPLE-1.md:51) rejects requests above 100 IDs, but line 66 requires one lookup covering every missing saved ID. Existing assignments allow ten channels and impose no recipient-count limit (`browser-onboarding-assignment.ts:93–102`). The resulting request is rejected, leaving saved people unnamed. Pin batching into requests of at most 100 IDs within the single React Query, and cover this reload case.
   Gain 4, Work 2, Harm 3
   Disposition: keep fixed in the plan: The saved-people lookup is now split into requests of at most 100 IDs inside the one React Query, with the results merged (item 1 Web, T2 Ruling). The new T2 e2e case "names more than 100 saved people across channels after a reload" covers it.

2. Blocking: Not done: item 2: saved reply IDs reintroduce bots into the selected-people list.
   Raise: Functional.
   Case: normal use - resume an existing assignment whose selected people include the employee’s bot.
   [The plan](/plans/SLACK-PEOPLE-1.md:100) assumes both lists contain only filtered members. However, `member-fields.tsx:63–69` independently inserts every saved reply ID missing from those members; `channel-settings.ts:23` restores those IDs unchanged. Filtering both server responses therefore still leaves a bot checkbox. Pin how filtered saved recipients stay out of the displayed list. The existing ruling preserves saved values and the approver’s summary; hiding these checkboxes needs no migration. The proposed bot test seeds member pages, so it misses this path.
   Gain 4, Work 2, Harm 4 (floor: migration)
   Disposition: keep fixed in the plan: The recipients fallback is replaced, so saved reply IDs show only once the server returns them. IDs that a successful lookup filtered out are dropped from the form state and from the next save, with no migration (item 2 "Saved people", Ruling). The new T2 e2e case "keeps bots out of saved selected people after a reload" covers it.

3. Blocking: Not done: items 1 and 4: “Check again” leaves previously opened channels with stale names and permission status.
   Raise: Functional.
   Case: normal use - open two channels without the permission, reinstall Slack, then press “Check again” in one channel.
   [The plan](/plans/SLACK-PEOPLE-1.md:144) refreshes the current members query and saved-person lookup. Existing member queries are separate per channel and remain fresh indefinitely (`use-channel-members.ts:17–31`). Returning to the other channel therefore retains codes and the permission hint. Its cached entries also participate in the shared map (`:47–54`). Pin account-wide refresh of previously loaded member queries and cover switching back after permission recovery.
   Gain 4, Work 2, Harm 3
   Disposition: keep fixed in the plan: "Check again" now sends one refresh=1 request that replaces the server's cached entry for the account. It then resets every members and people query for the account, and the note reads only the open channel's status (item 4 Hint, Ruling). The item 4 e2e case now switches back to a channel opened earlier and sees names with no note.

## Round 2

No findings.

## Round 3

No findings.
