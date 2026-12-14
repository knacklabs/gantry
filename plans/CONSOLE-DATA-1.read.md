---
reader: codex (gpt-6.1-sol)
read_at: 2026-12-14T12:09:37.259415+00:00
seconds: 31.411
read_hash: ff7eb96f47a13a9b87166bcd2d3277467a7bf88b
round: 2
passed: yes
doc_seen: ff7eb96f47a13a9b87166bcd2d3277467a7bf88b
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: c772cf22116fd5157c51c7f6619bbfe237b88d50
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation: 01a2746d-cef9-7642-bc68-6c65a358c0f7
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

1. Blocking: Constitution: viewers must be able to read the audit trail.
   Raise: Functional.
   Case: normal use - a signed-in viewer opens Activity.
   `plans/CONSOLE-DATA-1.md:44` requires `agents:admin`, which denies viewers in [browser-scope-policy.ts](/apps/core/src/control/server/browser-scope-policy.ts:27). This contradicts the viewer audit permission in `docs/product/CONSTITUTION.md:45`. Copying the existing employee endpoint’s restriction carries that conflict into the new route. Activity needs a viewer-readable authorization rule.
   Gain 4, Work 2, Harm 3 (floor: constitution)
   Disposition: keep Activity now uses the viewer-readable `sessions:read` scope, and its browser case checks a viewer can read it.

2. Blocking: Capacity combines process limits with installation-wide usage.
   Raise: Functional.
   Case: normal use - the Console runs on a control process while another process executes jobs.
   `plans/CONSOLE-DATA-1.md:46–49` labels the figures runtime-wide but derives limits from the serving process. [host-capacity.ts](/apps/core/src/shared/host-capacity.ts:51) returns zero background capacity for the control role, while the slot query reads jobs across processes. The screen can therefore show jobs running against a zero limit. Live usage likewise counts all workers against one host’s limit. Pin matching scopes for limits and usage; the planned single-process test does not expose this mismatch.
   Gain 4, Work 2, Harm 3
   Disposition: keep Capacity limits and use are now both installation-wide: configured limits times the healthy workers that can run that work, against slots and backlog across all workers, with a multi-worker test case.

3. Blocking: The background-slot rule includes duplicate host reservations.
   Raise: Plan gap.
   Case: normal use - one background job holds its workspace and host slots.
   `plans/CONSOLE-DATA-1.md:47` defines background usage as the remaining unexpired slots after live slots. A background job acquires two host reservations plus its workspace reservation in [concurrency.ts](/apps/core/src/jobs/concurrency.ts:152). Counting all remaining rows reports three slots for one job; live work also creates non-live-prefixed host reservations. The existing metrics query explicitly excludes both prefixes in [system-health.ts](/apps/core/src/control/server/system-health.ts:555). Preserve that exclusion explicitly and include the real reservation shape in the existing Capacity case.
   Gain 4, Work 2, Harm 3
   Disposition: keep the background count now reuses the metrics query's exclusions of both prefixes, and the Capacity case seeds a job's real three reservations.

4. Advisory: Split: T2 → Models and Guardrails; T3 → Activity and Capacity.
   Raise: Plan gap.
   The task rows at `plans/CONSOLE-DATA-1.md:77–78` each combine independently demonstrable outcomes. Models reads the catalog and credentials; Guardrails reads settings. Activity reads events and shares the audit table; Capacity extracts metrics calculations. Those boundaries already exist in `routes/models.ts:695`, `browser-agent-observability.ts:77` and `system-health.ts:434`. T3 spans 12 production files with about 570 added and 630 removed lines. Separate these outcomes into smaller tasks, keeping ownership of shared query and route files explicit.
   Gain 2, Work 2, Harm 2

## Round 2

No findings.
