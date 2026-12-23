---
reader: claude (opus), a subagent of this Claude Code session because forge.toml's tools is claude
read_at: 2026-12-23T03:29:18.526529+00:00
seconds:
read_hash: e4674d9a1d766504b8e0f687112f1b90045a9b21
round: 2
passed: yes
doc_seen: e4674d9a1d766504b8e0f687112f1b90045a9b21
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: 4a1c30d343054d05159bfef68b9e3b94c812d125
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation:
session:
loop_choice:
loop_reason:
read_bar: narrow
run_started_at: 2026-12-23T03:28:40.151606+00:00
run_ended_at: 2026-12-23T03:29:18.461081+00:00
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

1. Blocking: T1's Scope makes the builder grow `provider-conversation-control-use-cases.ts` past its 700-line budget, and that budget is never waived.
   Raise: Plan gap. `apps/core/src/application/provider-conversations/provider-conversation-control-use-cases.ts` already has 697 lines; `scripts/architecture-map.json` gives it no budget entry so `defaultLineBudget: 700` applies, `docs/review-instructions.md:8` says line-budget violations are never waived, and `forge.toml` runs `npm run check:architecture` in test and fast_test. T1 adds `minimumMatches`, the empty-page search result and `isPrivate` to `DiscoverProviderConversationsService.execute` (`:383-460`) and moves in the 21-line `discoverPages` loop from `workspace-store.postgres.ts:341-361`, with no other file in `application/provider-conversations/` in Scope. Fix: name a new file in that folder in T1's Scope (for example `apps/core/src/application/provider-conversations/discover-conversation-pages.ts`) for the moved loop.
   Case: normal use - any build of T1.
   Gain 4, Work 1, Harm 2
   Disposition: keep added discover-conversation-pages.ts to T1's Scope for the moved loop and the scan branch, so the use-cases file stays under its 700-line budget

## Round 2

No findings.
