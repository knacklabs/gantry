---
reader: claude (opus), a subagent of this Claude Code session because forge.toml's tools is claude
read_at: 2026-12-22T17:01:59.162242+00:00
seconds:
read_hash: 2f9fd76c478b06ddd6aa0dd3f86b9df99d42d349
round: 2
passed: yes
doc_seen: 2f9fd76c478b06ddd6aa0dd3f86b9df99d42d349
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: cffd5dd3676211204c29c1ca85f2580ad6dd5b10
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation:
session:
loop_choice:
loop_reason:
read_bar: narrow
run_started_at: 2026-12-22T17:01:05.873222+00:00
run_ended_at: 2026-12-22T17:01:59.085735+00:00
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

1. Blocking: T3's named proof expects an "Added to … employee" toast on the connect journey, but the plan's own design never raises that toast there.
   Raise: Plan gap. console-mcp-connect.postgres.e2e.test.ts:343-347 runs in the picker opened by mcp-connect-server-dialog.tsx:129-135, whose onAttached only invalidates the query; the plan raises the toast in mcp-server-detail.tsx and keeps mcp-connect-server-dialog.tsx out of scope. The same step fakes a lost PUT with route.abort('failed'), so T1's browserFetch rule shows "Can't reach Gantry" while the recheck confirms the attach: two contradicting toasts.
   Case: normal use - an owner connects a new MCP server and attaches employees in the picker that follows.
   Gain 4, Work 1, Harm 2
   Disposition: keep - answered in the plan: Done-when details item 1 (MCP pages, T3: the attachments dialog raises the attach toast for both callers and handles a lost response with `reportNetworkFailure: false`), Shared pieces (`browserFetch` option), item 1 Proof (T3, `console-mcp-connect:343-347` asserts one success toast and no network toast), and the Notes Ruling.
2. Blocking: Design: none is declared, but parts change existing flows.
   Raise: Gate. T1 changes session loss from a redirect to a toast plus new-tab sign-in; T2 adds a sidebar element in three forms; T3 replaces the Disable old source button and dialog with a toast action. The stated reason covers only visuals and no Ruling settles it.
   Case: normal use - every signed-out recovery and every MCP replacement goes through the changed flows.
   Gain 4, Work 2, Harm 2
   Disposition: keep - answered in the plan: the Design line under What changes for you names the three flow changes, two What changes bullets name the new-tab sign-in and the moved Disable old source action, and a Notes Ruling quotes the owner's words for each flow.

## Round 2

No findings.
