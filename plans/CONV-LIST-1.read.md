---
reader: claude (opus), a subagent of this Claude Code session because forge.toml's tools is claude
read_at: 2026-12-22T16:27:51.982585+00:00
seconds:
read_hash: 11d82968ed0c6857603ea13bc67ec0b16bcf686e
round: 2
passed: yes
doc_seen: 11d82968ed0c6857603ea13bc67ec0b16bcf686e
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: d14d4629b29789282bc97a2e66bdff2f1005611d
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation:
session:
loop_choice:
loop_reason:
read_bar: narrow
run_started_at: 2026-12-22T16:26:55.101595+00:00
run_ended_at: 2026-12-22T16:27:51.797625+00:00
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

1. Blocking: T1 will break the existing unit test "keeps the existing browser conversation listing shape", and the plan neither names that test nor says what to do with it.
   Raise: Plan gap (a known trap the change is likely to meet; the plan's list of existing tests is incomplete). Case: normal use - pull request CI runs this unit test on T1's first push.
   - apps/core/test/unit/control/server/browser-channel-accounts.test.ts:218-234 sends GET /ui/api/conversations through handleBrowserChannelAccountRoutes and checks the body with toEqual against today's seven fields.
   - The same file mocks runtime-store.js (lines 81-105) with no providerAccounts.listProviderAccounts and no service.db, so the new handler throws and toEqual would fail on the added fields.
   - T1 should name the case and its handling, for example remove it because the new Postgres integration case is the owner test for this response.
   Gain 4, Work 1, Harm 1
   Disposition: keep - answered in the plan: "For the builders", "Done-when details", under "Tests that read this page today" (names the case and the openapi unit test) and under item 1 Tests (T1 removes the case and its stub); T1's Tests column in "Tasks"; and a Ruling in "Notes" (the Postgres integration case is the one owner test for this response).

## Round 2

No findings.
