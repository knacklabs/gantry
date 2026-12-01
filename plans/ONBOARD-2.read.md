---
reader: codex (gpt-6.1-sol)
read_at: 2026-12-01T06:30:36+00:00
read_hash: 46ec1670132418a74b0d54b93a45cbe7ffc62b26
round: 14
passed: yes
doc_seen: 46ec1670132418a74b0d54b93a45cbe7ffc62b26
spec_seen: d6214df2008693420bbd44835e974c0326f833d5
notes_seen: eae87d864fdedd5722b2d4c5398104e8c78b4b8f
---
# Cold read notes

Written by `forge read`. Under every finding, write one disposition line, amend the doc, then run
`forge read <doc>` again for the next round, until a round finds nothing:

- `Disposition: cut` when the doc was edited to remove it;
- `Disposition: defer` when the item moved to the spec's Out of scope;
- `Disposition: keep <one-line reason>` otherwise.

Only a genuine trade-off goes to the human, as a question with options.

## Round 1

1. Unproven: items 4–5: a lost challenge response leaves no defined way to resume.
   The challenge plaintext is returned once, only its hash survives, and idempotency results must be secret-free. After a timeout or reload, replay cannot recover the instructions. Pin an explicit replacement rule that invalidates the inaccessible challenge, and have T6’s verification test prove recovery without recreating the employee or installation.

   Disposition: keep. Item 4 now pins the reissue rule: a new challenge invalidates every unconsumed earlier one, challenge creation is excluded from result replay (`CHALLENGE_REISSUE_REQUIRED`), and B11 tests `a reissued challenge invalidates the lost one without recreating setup`.

2. Unproven: item 5: an old verification can finish after an upstream choice changes.
   Monotonic completion prevents late failures from downgrading success, but does not prevent late success from completing an invalidated setup. Require completion and projection results to match the current choice revision. T6 should prove that a verification started before a model or conversation change cannot authorize Console handoff afterward.

   Disposition: keep. Item 5 adds a setup `version` fence: completion and projection results are accepted only for the current version, and B11 tests `a verification from an older setup version cannot complete`.

3. T6 does not cover the callers that must supply `run_id` on the first outbound insert.
   `NewMessage` has no run field. `createConversationOutboundProjection` builds messages without it, and `runtime/group-processing.ts` separately constructs streamed replies. Changing only the persistence helper and repository cannot supply the missing value. Include these paths and prove correlation through an actual runtime reply, including its earliest insert.

   Disposition: keep. New task B10 owns `NewMessage.runId`, `conversation-outbound-projection.ts` and `runtime/group-processing.ts`, and is proven by `a real runtime reply carries its run id from the first insert`.

4. Unproven: items 2–3: the reused discovery interfaces cannot deliver the promised bounded pages.
   `ProviderConversationDiscoveryPort.discover` returns an array without a continuation cursor or joined marker. `ConversationMembershipValidator.listConversationMemberIds` returns a whole array, and Slack’s implementation exhausts every page before returning. Pin the conversation-page contract in T4 and the member-page contract in T5, including their callers. Their tests must prove that requesting one page does not load the entire list.

   Disposition: keep. B6 pins the paged discovery contract, with the joined flag, and its callers. B8 pins the paged member contract and its callers. Both test that one request fetches one upstream page.

5. The per-administrator reminder has no pinned storage or server mutation owner.
   A single dismissal timestamp on the app’s unique setup cannot distinguish administrators. T1 must pin an actor-keyed representation or an existing preference mechanism before its sole migration lands. Assign the dismissal route to a backend task; T11 currently scopes only browser work. Its end-to-end test should show that one administrator’s dismissal leaves another’s reminder visible.

   Disposition: keep. B1's migration adds `onboarding_reminder_dismissals (setup_id, person_id, dismissed_at)`, B12 owns the dismissal route, and W9's end-to-end test proves per-administrator dismissal.

6. The shared API contract is incomplete for the parallel backend and browser tasks.
   T3 pins dispatch, layout and error codes, but not the workspace, assignment and verification request/response shapes. T8 creates the shared client while T4–T6 may still be building those endpoints; T9–T11 then own step files but need client methods. Have T3 pin those DTOs and route contracts, and explicitly assign later additions to `api.ts` and OpenAPI to their owning tasks.

   Disposition: keep. B5 now pins the whole contract (all request and response types, error codes, route stubs, OpenAPI entries and the dispatch line), and W4 writes every `api.ts` client method. Later tasks touch only their own files.

7. Unproven: items 1–4: their end-to-end proofs are assigned before their browser screens exist.
   T3–T6 own these tests, while T8–T11 deliver the screens later. API-only tests could pass while the browser cannot submit, resume or advance. Keep backend boundary tests with the API tasks and assign each browser end-to-end proof to the task delivering its screen, with the required dependencies.

   Disposition: keep. Backend tasks keep integration and unit tests. Each browser end-to-end file now belongs to its screen task (W5–W9), which depends on its backend task.

8. Trap: no network in CI: item 7’s reference is not a self-contained visual fixture.
   The checked-in HTML requires absent `support.js` and `image-slot.js`, uses `DCLogic`, and fetches Google fonts and Iconify assets remotely. The named onboarding fonts are also absent from the current package manifest. Assign an offline reference renderer or reviewed reference captures, local assets, and deterministic baseline generation before T8’s pixel comparisons depend on them.

   Disposition: keep. Item 7 now uses owner-reviewed baselines rendered offline, as the spec permits. W2 packages fonts and icons locally, and W4 owns the deterministic network-disabled harness. The reference HTML is the human reference only.

9. Unproven: items 1, 7–8: no repository check runs the three retained web tests.
   Root `npm test`, Forge’s configured checks and the nightly end-to-end lane exclude `apps/web/src/**/*.test.ts`. CI builds, lints and typechecks the web app without running its tests. Assign an explicit execution command and lane, including browser preparation for visual acceptance; otherwise broken handoff and visual tests can remain unnoticed.

   Disposition: keep. W2 adds `npm run test:web` to the root `test` script, which CI and close run. Visual acceptance runs as Playwright cases in the existing nightly `apps/core/test/e2e` lane.

10. Simpler: remove the screen-to-screen dependency chain created by shared wiring and visual acceptance.
    T10 needs T5 and T8’s controller, not T9’s workspace component. T11 needs T6 and the shared controller, not T10’s assignment component. Give shared route registration and visual-test registration to one owner or a small final wiring task, then let the independent screens build together.

   Disposition: keep. B5 owns all route registration and W4 owns the step registry and harness, so W5–W8 depend only on W4 plus their own backend task, and build in parallel.

11. Split: several task scopes exceed the requested roughly 400-line shape.
    T1 → schema/ports and repositories; T2 → atomic creation/idempotency and model validation; T4 → Slack adapter discovery/join and workspace orchestration/routes; T5 → assignment persistence and browser routes; T6 → outbound correlation plumbing and verification/projection; T7 → onboarding shell and app recovery; T8 → client/controller and splash/model screens; T11 → verification/handoff and reminder. Move browser end-to-end ownership as described above rather than duplicating it.

   Disposition: keep. Tasks are split into B1–B12 and W2–W9 along the suggested lines, each at most three items and about 400 lines.
   
    Read-only review: no files changed and no builds or tests run; runtime behavior remains unverified.

## Round 2

12. Disputed keep 1: challenge replay detection requires a key that item 5 explicitly exempts.
    Item 4 says a replayed key returns `CHALLENGE_REISSUE_REQUIRED`, while item 5 excludes challenge creation from carrying an `Idempotency-Key`. The unchanged confirmed spec requires one on every mutation. Require the key for creation, persist a secret-free receipt, and distinguish retrying that request from explicitly issuing a replacement. B11 should prove a repeated creation request cannot replace the active challenge.

    Disposition: keep. Challenge creation now carries an `Idempotency-Key` with a secret-free receipt. A retry returns `CHALLENGE_ALREADY_ISSUED` without replacing the active challenge, a reissue is a separate explicit action, and B11 tests `a repeated creation request cannot replace the active challenge`.

13. Unproven: item 4: reloading after a projection failure can invalidate the satisfied challenge.
    Reload after losing the displayed code issues a replacement and invalidates every unconsumed challenge. The confirmed spec says failed projection cannot consume the challenge, so this includes a satisfied challenge awaiting projection retry. Pin reissue to unsatisfied challenges; resumed satisfied challenges must retain their proof and offer projection retry. Add that reload scenario to B11’s existing projection-recovery test.

    Disposition: keep. A reissue now invalidates only unsatisfied challenges. A satisfied challenge awaiting projection is resumed on reload with a projection retry, and B11's projection-recovery test includes the reload.

14. Unproven: item 9: W3 omits the router wiring needed to recover routed render errors.
    W3 owns `app.tsx` and an outer error boundary, but TanStack Router catches route-render errors internally and selects its own error component. Neither `root-route.tsx` nor `router.ts` currently supplies the required recovery component, and neither belongs to W3. Assign that wiring to W3 and make its existing end-to-end case throw inside a routed page.

    Disposition: keep. W3 now owns the router's default error component wiring in `router.tsx` and `root-route.tsx` (after W2), and its end-to-end test throws inside a routed page. [TanStack’s error-handling contract](https://tanstack.com/router/latest/docs/guide/data-loading) documents this interception.
    
    No files changed; builds and tests were not run. Runtime behavior remains unverified.

## Round 3

15. No findings.

    Disposition: keep. The reader reported no findings; this numbered entry is not a finding and needs no change.

Read-only review; builds and tests were not run. Runtime behavior remains unverified.

## Round 4

16. Forge’s status requires a split decision before another read, although my previous round had no findings and the diff is empty. Keep one story (recommended), or split it?

    Disposition: keep. Decided: keep ONBOARD-2 as one story (owner, 2026-11-30); see Notes.

No further review or tests run; no files changed.

## Round 5

No findings.

## Round 6

No findings.

## Round 7

17. No findings.

    Disposition: keep. The reader reported no findings; this numbered entry is not a finding and needs no change.

Skipped unchanged sections; no new risks found.

## Round 8

18. W2 and W4 leave the onboarding route registration seam unpinned.
    W2 owns `app/router.tsx`, but W4 creates `features/onboarding/route.tsx` without permission to register it. Pin the route export and registration stub in W2, or give W4 ownership of that wiring; otherwise the screens can exist without a reachable route.

    Disposition: keep. W4 now owns the onboarding route and its single registration line in `app/router.tsx`, and runs after W3, which also edits that file.

19. B8 changes member paging without allowing its existing browser callers to migrate.
    `browser-conversation-members.ts` wraps the service result as `{ memberIds }`, while `channel-account-queries.ts` and `agent-create-route.tsx` expect an array. Returning `{ members, nextCursor }` breaks that Console flow. Assign those caller changes to B8 and name a boundary test proving members remain selectable.

    Disposition: keep. B8's scope now includes `browser-conversation-members.ts`, `channel-account-queries.ts` and `agent-create-route.tsx`, with the boundary test `the agent-create member picker still lists selectable members`.
    Tests were not run; these are plan findings.

## Round 9

20. W4 now waits for W3 solely because both edit `router.tsx`.
    The client, controller and baseline harness do not depend on error recovery. Move route registration and router error wiring into a small final wiring task, leaving W4 dependent on B5 and W2.
    Tests were not run; this is a scheduling finding that otherwise delays all four screen tasks.

    Disposition: keep. The W3 edge delays nothing: W4 also waits for B5, at the end of the B2→B3→B4→B5 chain, while W3 is a small task startable as soon as W2 merges, so it merges long before B5. Adding a separate wiring task would add a pull request without shortening the critical path.

## Round 10

21. No findings.

    Disposition: keep. The reader reported no findings; this numbered entry is not a finding and needs no change.

Tests were not run; this was a read-only plan review.

## Round 11

No findings.

## Round 12

22. B2’s second, destructive migration contradicts the confirmed spec and the story’s risk disclosure.
    The new exception amends the decision only; the confirmed spec still requires exactly one migration, and Risks promises additive changes with no deletion. Update both to permit and disclose this specific table drop.
    No migration was run. The drop permanently removes any stored reminder dismissals.

    Disposition: keep. Risks now discloses the second migration and the irreversible drop of the never-written table. B2's scope now includes the one-line spec Non-goals amendment, which the owner re-confirms in that task, alongside the decision amendment.

## Round 13

23. No findings.

    Disposition: keep. The reader reported no findings; this numbered entry is not a finding and needs no change.

Document review only; no tests or migrations run.

## Round 14

No findings.
