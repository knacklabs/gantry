---
reader: claude (opus), a subagent of this Claude Code session because the reader is this session's tool
read_at: 2026-12-13T17:59:12.582294+00:00
seconds:
read_hash: 85892b150c158c257e1a4f667510cfccceb05bb6
round: 2
passed: yes
doc_seen: 85892b150c158c257e1a4f667510cfccceb05bb6
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: c9dab813ebe71ccc57d56b1c08b52f698ec52a12
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation:
session:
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

1. Blocking: T4 cannot close with Done-when 3 unmet, and T4 has to merge before Done-when 3 can be met. The work deadlocks on its last part.
   Raise: Plan gap. T4 covers items "1, 2, 3" (/plans/FULLTEST-1.md:40). Item 3's details (line 31) need a scheduled Forge run on main that contains all repairs, T4's included, with both the job and the `forge-full-suite` status green. They also say "Leave this item open if the run fails or has yet to finish." The status can only be posted for the default branch (`full-suite-result` checks `github.ref == ... default_branch`, /.github/workflows/forge.yml:131-133). So no proof can exist while T4 is still on its own branch.
   Forge's close brief says an unmet covered Done-when item blocks a story task even below the score bar (/Users/caw/.claude/plugins/marketplaces/forge/src/forge/templates/brief.md:129-132). The repo allows merging only after close says Ready (/AGENTS.md:19). This contradicts the Notes line "Forge can merge the repairs before that scheduled evidence exists" (plans/FULLTEST-1.md:46). Close holds T4 as `Not done: item 3`, T4's 8 repairs never reach main, and the scheduled run can never contain all repairs.
   T4's `After` link to T1, T2 and T3 exists only for this final check. It also makes T4's own four unit-file repairs wait for the other three parts for no other reason.
   Forge has a path for checks that can only run after merge: a read-note disposition `keep - must prove after merge <part> (owner <who>): <check>` (/Users/caw/.claude/plugins/marketplaces/forge/src/forge/read_notes.py:167-176, 196-210). The plan does not use it. Two ways to fix this:
   - Route item 3's scheduled-run check through that after-merge owner check.
   - Or narrow item 3, as T4 covers it, to what T4 can prove before merge, and drop the `After` link that exists only for that check.
   Case: normal use - T4 is the last part to close, and close finds item 3 unproven because the scheduled run on main cannot include T4's own unmerged repairs.
   Gain 4, Work 1, Harm 2
   Disposition: keep - must prove after merge T4 (owner kl-ashirwad): link the first scheduled Forge run on main that contains T4's merge, and confirm the full job and the forge-full-suite status both succeed.

## Round 2

No findings.
