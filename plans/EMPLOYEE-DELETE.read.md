---
reader: codex (gpt-6.1-sol)
read_at: 2026-12-15T06:59:48.148029+00:00
seconds: 186.084
read_hash: 39d8d585c060303c87a6878ea14fc836ecb1e1d7
round: 4
passed: yes
doc_seen: 39d8d585c060303c87a6878ea14fc836ecb1e1d7
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: f16132f7e5c191c595be0725903a2ad4caffbdda
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation: 01a275fb-d5bb-7762-9c6c-e5cb1f3b52dc
session:
loop_choice: accept
loop_reason: round limit: builders must prove the open notes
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

## Round 2

5. Disputed keep 1: The replacement lookup hashes qualified route keys and misses the employee’s current browser logins.
   Raise: Security. `plans/EMPLOYEE-DELETE.md:48` passes each route’s `jid` directly as `conversationId`. [desired-state-service.ts:332](/apps/core/src/config/settings/desired-state-service.ts:332) creates route keys containing agent and account qualifiers. The actual browser finalizer strips those qualifiers before deriving the profile name at [live-turn-browser-finalizer.ts:68](/apps/core/src/app/bootstrap/live-turn-browser-finalizer.ts:68). The repair therefore computes a different hash and leaves the real profile row and stored credentials behind.
   Case: normal use - deleting an employee with a Slack conversation installed through settings reconciliation.
   B2 must derive the name from the parsed `chatJid`, as the finalizer does. Its proof must seed a profile with the runtime’s inputs, independently of the deletion lookup.
   Gain 5, Work 2, Harm 4
   Disposition: keep - must prove all: add a test that proves it

6. Disputed keep 3: A reported settings-file cleanup failure still causes the subsequent projection sync to return an error.
   Raise: Not done. `plans/EMPLOYEE-DELETE.md:55` now catches a failed `settings.yaml` write, then unconditionally calls `syncSettingsFromProjection`. New evidence: [restart-sync.ts:173](/apps/core/src/config/settings/restart-sync.ts:173) reloads that unchanged file and passes it as `previousSettings`. [settings-import-service.ts:295](/apps/core/src/config/settings/settings-import-service.ts:295) rejects it because it differs from the committed deletion revision. Retrying reads the same file and eventually throws.
   Case: rare - the settings-file write fails after deletion commits.
   The handler then returns 400 instead of the promised 200 warning, although permanent deletion succeeded. B2 must handle this subsequent sync failure within its committed-result contract; the browser-store failure test does not exercise it.
   Gain 4, Work 2, Harm 4
   Disposition: keep - must prove all: add a test that proves it

## Round 3

7. Blocking: Deleting a re-created employee can erase files kept in an earlier archive.
   Raise: Data loss. [The plan:96](/plans/EMPLOYEE-DELETE.md:96) leaves archived bytes in place, but [item 3:120](/plans/EMPLOYEE-DELETE.md:120) removes the whole employee folder when Files is ticked. [agent-folder-id.ts:3](/apps/core/src/domain/agent/agent-folder-id.ts:3) derives the same employee id from the same folder, and [local-file-artifact-bytes.ts:45](/apps/core/src/adapters/artifacts/files/local-file-artifact-bytes.ts:45) places both generations’ files beneath that same directory.
   Case: normal use - keep an employee’s files, re-create that employee in the same folder, then delete it with the default choices.
   The earlier archive remains listed, but its files are permanently erased. Employee deletion must remove only its own indexed bytes when that directory also contains archived files. The named test checks the reverse direction only.
   Gain 5, Work 2, Harm 5
   Disposition: keep removal now deletes only the deleted generation's indexed files, with a named test for the re-created case
   Disposition: keep - must prove all: add a test that proves it

8. Disputed keep 4: P1 — Archives now adds a new screen while retaining `Design: none`.
   Raise: Gate. The earlier disposition covered reuse within the existing Settings panel. [W2:193](/plans/EMPLOYEE-DELETE.md:193) now adds navigation, an Archives page, a detail view and permanent-deletion confirmations. These screens are absent from [administration-routes.ts:75](/apps/web/src/app/routes/administration-routes.ts:75). Reusing table and page components does not make this a small change to an existing screen.
   Case: normal use - opening Archives, inspecting retained data and permanently deleting it.
   The new screen falls outside the stated `Design: none` allowance and needs design evidence before approval.
   Gain 4, Work 2, Harm 3
   Disposition: keep - must prove all: add a test that proves it

## Round 4

9. Blocking: The chosen attachment cleanup cannot remove downloaded Slack files.
   Raise: Security. [The plan:188](/plans/EMPLOYEE-DELETE.md:188) uses the provider attachment reclaimer, including when permanently deleting archived attachments. Live Slack downloads instead use workspace-relative `attachments/...` refs: [inbound-attachment-download.ts:26](/apps/core/src/channels/slack/inbound-attachment-download.ts:26). The chosen reclaimer only accepts `provider-attachments/...` and rejects those refs at [provider-attachment-materialization.ts:251](/apps/core/src/shared/provider-attachment-materialization.ts:251).
   Case: normal use - permanently deleting an archived Slack conversation containing a downloaded document.
   The archive records disappear while the document remains on disk. Specify cleanup for workspace attachments, preserve the owning workspace information, and prove that an actual `attachments/...` file is removed.
   Gain 4, Work 2, Harm 4
   Disposition: keep cleanup now also removes workspace attachments/ files, keeps the workspace folder on archived messages, and has a named test
   Disposition: keep - must prove all: add a test that proves it

10. Advisory: Split D into connection disconnection and saved-login cleanup.
    Raise: Plan gap. [D:270](/plans/EMPLOYEE-DELETE.md:270) combines two independently demonstrable outcomes across eleven production files. Connection removal changes [channel-wiring.ts:666](/apps/core/src/app/bootstrap/channel-wiring.ts:666); browser ownership and disk cleanup change [browser-profiles.ts:44](/apps/core/src/runtime/browser-profiles.ts:44). They already have separate proofs.
    Split D into account disconnection and browser-profile ownership/sweeping. The first task should own and pin the shared settings callback.
    Gain 2, Work 2, Harm 2
