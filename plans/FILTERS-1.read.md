---
reader: claude (opus), a subagent of this Claude Code session because forge.toml's tools is claude
read_at: 2026-12-22T16:34:19.874214+00:00
seconds:
read_hash: f739670c820c988865371d93610575f59f89e7ba
round: 2
passed: yes
doc_seen: f739670c820c988865371d93610575f59f89e7ba
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: bc739849ac2f2d4c18fbf0bdcb098a2fdeefa8a7
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation:
session:
loop_choice:
loop_reason:
read_bar: narrow
run_started_at: 2026-12-22T16:33:03.027864+00:00
run_ended_at: 2026-12-22T16:34:19.681840+00:00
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

1. Blocking: The placement assertions use role=banner and "above the search field", but the code puts both in the shell top bar, so the Done-when proof cannot pass as written.
   Raise: the placement check reads the page header (role=banner) and says the dropdown bottom is above the page body's first content (search field or panel).
   Evidence: apps/web/src/app/app-shell.tsx:184 holds the only banner header with the title and search slots; PageHeader (page-header.tsx:93) renders a header inside main, which is not a banner; ConsoleSearch portals the search into the top bar, so the search sits above the dropdowns on Models, Jobs, People, Chat, Tools and Waiting on you.
   Case: normal use - a builder writes the proof test as stated and it fails on every page with a search field.
   Gain 4, Work 1, Harm 1
   Disposition: keep - answered in the plan, Done-when details item 1, Proof: the check is anchored to the `header` inside `main` and to the table region or first panel top, not `role=banner` or the search field.
2. Blocking: The seed leaves Waiting on you empty, so the table-fill and no-page-scroll check has no table to measure.
   Raise: the table region bottom plus pager within 36px of 900 for Waiting on you; seed is seedHistoryAccount plus one memory.
   Evidence: interactions-route.tsx:143-147 and :224 render only the "Nothing is waiting on you" PageState with no TableFrame when no questions or stuck items exist; console-waiting-on-you e2e seeds rows with attention.record (lines 44, 53, 110).
   Case: normal use - the builder gets the empty state and cannot assert the fill, or writes a check that passes without a table.
   Gain 4, Work 1, Harm 1
   Disposition: keep - answered in the plan, Done-when details item 1, Proof, Seed: two attention items are recorded so Waiting on you has a table to measure.

## Round 2

No findings.
