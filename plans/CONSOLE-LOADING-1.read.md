---
reader: claude (opus), a subagent of this Claude Code session because the reader is this session's tool
read_at: 2026-12-15T12:10:33.009781+00:00
seconds:
read_hash: 1f4a286d511be968541d48770c6ec0c03c335271
round: 1
passed: yes
doc_seen: 1f4a286d511be968541d48770c6ec0c03c335271
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: 6f2365e9d8c98c33ebb9c220d4d4d0aa0500f720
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

No findings.
