---
reader: codex (gpt-6.1-sol)
read_at: 2026-12-14T19:19:36.344526+00:00
seconds: 209.173
read_hash: fe37b34396a8b985dd875352383e117de3192294
round: 1
passed: no
doc_seen: fe37b34396a8b985dd875352383e117de3192294
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation: 01a275fb-d5bb-7762-9c6c-e5cb1f3b52dc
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

1. Blocking: Browser-profile ownership matching can delete another employee’s saved logins.
   Raise: Data loss. `plans/EMPLOYEE-DELETE.md:47` instructs deletion by the `c-<folder>-` prefix. [browser-profile-scope.ts:51](/apps/core/src/shared/browser-profile-scope.ts:51) produces names where `c-sales-support-<hash>` also matches `c-sales-`. Both folders are valid under [runtime-settings-agents-parser.ts:73](/apps/core/src/config/settings/runtime-settings-agents-parser.ts:73). The generator also normalizes and truncates folders, contradicting the plan’s literal-prefix assumption.
   Case: normal use - deleting `sales` when `sales-support` also has saved browser logins.
   B1 needs an exact ownership match; its test must establish that the second employee’s browser profile survives.
   Gain 5, Work 2, Harm 5
   Disposition: keep B1 now deletes browser profiles by exact names computed from this employee's conversation routes, and its test keeps a second employee whose folder shares the prefix.

2. Blocking: Deleting only the current browser snapshot leaves stored login credentials behind.
   Raise: Security. `plans/EMPLOYEE-DELETE.md:47` returns only the indexed `storage_ref` for cleanup. [browser-profile-bundle.ts:104](/apps/core/src/adapters/artifacts/browser-profiles/browser-profile-bundle.ts:104) gives each content version a different storage path. [browser-profile-sync.ts:398](/apps/core/src/runtime/browser-profile-sync.ts:398) writes the new version, and [browser-profile-snapshot-repository.postgres.ts:164](/apps/core/src/adapters/storage/postgres/repositories/browser-profile-snapshot-repository.postgres.ts:164) replaces the indexed reference without removing the previous bytes.
   Case: normal use - an employee’s browser state has changed across two completed turns before deletion.
   B2 removes the latest snapshot while earlier snapshots containing cookies remain in local or S3 storage. These are saved credentials, outside the explicitly retained worker copies. The single-snapshot proof passes despite this leak.
   Gain 5, Work 3, Harm 4
   Disposition: keep B2 now removes the whole `browser-profiles/<profile>/` folder or S3 prefix, so every stored version goes, and the route test checks two versions.

3. Blocking: Not done: item 4 promises unchanged state after failures that occur after permanent deletion.
   Raise: Not done. `plans/EMPLOYEE-DELETE.md:54` commits deletion before writing settings, removing files and browser snapshots, and reloading runtime settings. Those operations can fail after rollback is impossible. The referenced [group-offboard.ts:90](/apps/core/src/cli/group-offboard.ts:90) explicitly distinguishes a committed operation from a failed settings-file write. The browser handler’s [catch-all:689](/apps/core/src/control/server/routes/browser-agents.ts:689) instead returns an error. B2 defines neither the committed-failure response nor its proof.
   Case: normal use - S3 rejects snapshot removal after the employee and credentials have already been deleted.
   - Open question: What should the console report when deletion commits but cleanup fails?
     Touches: Deletion result and Done-when item 4.
     Why we ask: The employee can no longer stay unchanged.
     Default: Report that deletion committed and identify the incomplete cleanup.
     Why this default: It accurately describes the permanent result.
     If the default stands: Item 4 must distinguish failures before and after commit, with a named test.
     Due: 2026-12-22
   Gain 4, Work 2, Harm 4
   Disposition: keep Item 4 and B2 now separate failures before the commit (nothing changes) from cleanup failures after it (200 with `cleanupFailed`, a warning toast and a named test), adopting the stated default.

4. Blocking: P1 — `Design: none` does not cover the new deletion flow.
   Raise: Gate. `plans/EMPLOYEE-DELETE.md:15` declares no design, but W1 adds a destructive confirmation, refusal states, and navigation to the Roster after success. The existing [agent-settings.tsx:94](/apps/web/src/features/agents/components/agent-settings.tsx:94) only offers availability changes. Reusing its dialog styling does not settle the new deletion flow. This exceeds the stated allowance for small changes to existing screens.
   Case: normal use - an administrator confirms permanent deletion from Settings.
   Gain 4, Work 2, Harm 3
   Disposition: keep No new layout: the deletion reuses the AgentStatusDialog confirmation, the Settings tab Availability panel, the existing toast and the dialog's error line; the Design line now says so.
