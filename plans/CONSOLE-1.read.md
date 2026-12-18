---
reader: codex (gpt-6.1-sol)
read_at: 2026-12-10T10:43:37.582991+00:00
seconds: 40.559
read_hash: c41f02fb41202439007a8d849ab531755870ee8f
round: 5
passed: yes
doc_seen: c41f02fb41202439007a8d849ab531755870ee8f
spec_seen: 4d54ce749143e2fde6cefaf424da3097bb76bad8
notes_seen: e0b8c2b2e77f45cb9dcf796927cb7c692e65dc6a
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation: 01a25f8c-9435-7262-9e31-5b9516f7f90e
session:
loop_choice:
loop_reason:
read_bar: narrow
---
# Cold read notes

Written by `forge read`. Under every finding, write one disposition line, amend the doc, then run
`forge read <doc>` again for the next round, until a round finds nothing:

- `Disposition: cut` when the doc was edited to remove it;
- `Disposition: defer` when the item moved to the spec's Out of scope;
- `Disposition: keep <one-line reason>` otherwise.

Only a genuine trade-off goes to the human, as a question with options.

## Round 1

1. W3 needs the workflow-map query that W4 adds only after W3.
   Jobs must read map data before W3 can pass. Move `agentWorkflowMapQuery` and its response types into W3; W4 should consume them.
   Disposition: cut

2. W3 waits for W2 only because both edit `agents-queries.ts`.
   Put the Roster query in its own file. W3 can then depend on B1 and W1 without waiting for the unrelated Roster implementation.
   Disposition: cut

3. Required route wiring is outside the owning tasks’ scopes.
   W3 needs `agents-search.ts`: its current schema rejects `jobs`. W6 needs `app/routes/operations-routes.ts`: MCP currently has no search validator. Assign those edits explicitly so Jobs links and MCP dialog URLs work.
   Disposition: cut

4. B1 names the wrong storage files for audit pagination.
   `listRuntimeEvents` lives in `repositories/runtime-event-repository.postgres.ts`, and `RuntimeEventFilter` in `domain/events/events.ts` has no offset. Add those files to B1’s scope and pin the paging order there; `runtime-store.ts` alone does not own this read.
   Disposition: cut

5. The required MCP capability fix is not an enforced prerequisite.
   The confirmed spec says it ships first, but its changes are absent from this checkout and W6 can start after W1 alone. Record and enforce the merged prerequisite without importing the grant work into this story.
   Disposition: cut

6. Split: several tasks substantially exceed the requested roughly 400 changed lines.
   The reference already contains about 568 non-test lines for the map, about 984 changed lines for Skills, and over 1,800 for MCP, before browser proof. Use smaller boundaries:
   - B1 → workflow-map/audit reads and profile/directory endpoints.
   - W3 → employee tabs and profile settings.
   - W4 → map model/layout and interactive rendering.
   - W5 → Skills browsing/details and installation/attachment.
   - W6 → MCP browsing/details and connection/attachment.
   - W7 → real directory/person views and removal of unused previews.
   Update the backend ownership restriction and shared seams to match.
   Disposition: keep B1, W3, Skills, MCP and People are split as suggested; the map stays one part because its model and layout have no observable result without rendering and the owner allows no web unit tests.

7. Unproven: item 4: a missing version can bypass conflict protection.
   `AgentProfileService.writeProfileFile` accepts an optional `expectedVersion`. Require the browser route to reject missing or invalid versions before writing, and name that refusal in B1’s integration test. A stale-version test alone would pass with this bypass.
   Disposition: cut

8. Unproven: item 4: Working instructions can remain broken while the persona test passes.
   W3’s named browser case saves only a persona. Extend that case to save instructions independently and verify that each editor reads and writes its own profile file.
   Disposition: cut

9. Unproven: item 3: the map can omit MCP sources or its empty states.
   The test seeds “a skill or MCP source”; an implementation supporting only skills could pass. Include both source kinds and a relationship-free employee in the same suite, checking the specified placeholders.
   Disposition: cut

10. Unproven: item 3: the diagram’s interaction restrictions have no named proof.
    Seeing nodes and clicking tabs would pass with draggable nodes, broken fullscreen Escape handling, or mouse-only activation. Add those assertions to W4’s existing browser case, including focus on the destination tab.
   Disposition: cut

11. Unproven: item 5: attachment failure after successful installation or connection has no defined recovery.
    Both tests cover success only. Pin the rule that the created resource remains available and retrying attachment does not create it again; prove that failure and retry in each owning flow.
   Disposition: cut

12. Unproven: item 5: MCP’s retained management actions can disappear while its test passes.
    Connecting and attaching proves none of validate, replace, disable, reconnect or detach. Name a management sequence in W6’s browser proof that exercises those retained actions and reopening the selected dialog/tab from its URL.
   Disposition: cut

13. Unproven: item 6: repeated-cursor termination is specified but untested.
    Normal multi-page directory data never exercises it. Add a repeated-cursor response to W7’s browser case and pin the visible outcome so it cannot loop indefinitely or present an incomplete directory as complete.

    No files changed; tests were not run. Implementation and runtime behaviour remain unverified.
   Disposition: cut

## Round 2

14. The backend restriction still forbids B2’s work.
    “No backend change outside B1” remains under exclusions, contradicting B2’s endpoints and scope. Change it to permit both backend tasks.
    Disposition: cut

15. W4’s Settings integration is missing from its Scope.
    Shared wiring says W4 changes the Settings tab’s line, but its Scope omits `agent-detail-route.tsx`. Assign that line explicitly, as W5’s map mount line already is.
    Disposition: cut

16. W7’s dependency on W6 still rests on a shared wiring line.
    The install dialog already has an interface on main. Give W6 sole ownership of its route wiring, pin the dialog props, and let W7 change the dialog independently; otherwise name the actual new code W7 needs from W6.
    Disposition: cut

17. Unproven: item 4: newest-first audit ordering could break runtime event consumption.
    `listRuntimeEvents` currently returns ascending event IDs; subscriptions and job-action pagination advance from the last returned ID. Pin audit ordering as an explicit, separate read mode and preserve that default. B1’s test must prove ordinary cursor reads still return successive batches correctly; audit-only assertions would pass after breaking them.
    Disposition: cut

18. Unproven: item 5: an attachment can commit before its response is lost.
    The new promise that closing leaves the resource unattached is false in that case. Main’s Skills dialog already reconciles ambiguous failures. Preserve reconciliation, show the confirmed attachment state, and extend the failure test to lose the response after the server commits; intercepting before dispatch proves only a definite refusal.
    Disposition: cut

19. Disputed keep 6: splitting off connection still leaves MCP browsing substantially oversized.
    W8 retains roughly 1,294 changed reference lines across the grid, details, attachment dialog and picker, before queries or browser proof. Split W8 into browsing/details and attachment management/picker, with the earlier task pinning their interface. The reason for keeping the map together does not resolve this remaining size problem.

    No files changed; tests were not run. Runtime effects remain unverified.
    Disposition: cut

## Round 3

20. No findings.
    Disposition: keep the reader reported no findings; nothing to change.

No files changed; tests were not run. Runtime behaviour remains unverified.

## Round 4

No findings.

## Round 5

No findings.
