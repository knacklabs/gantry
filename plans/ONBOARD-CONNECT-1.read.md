---
reader: codex (gpt-6.1-sol)
read_at: 2026-12-15T09:57:51.795937+00:00
seconds: 30.096
read_hash: 968c4d6efd5324c7881c0c653814e70e452a43a8
round: 2
passed: yes
doc_seen: 968c4d6efd5324c7881c0c653814e70e452a43a8
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: 906b85cb6d1a384d42265b12eef37991481889cb
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation: 01a2791d-df6c-7172-b310-b15e10e2d356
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

1. Blocking: Preserve the explicit “Reload saved progress” navigation.
   Raise: Functional.
   Case: normal use - return to Create Employee, then reload saved progress to resume Connect workspace.
   `plans/ONBOARD-CONNECT-1.md:101-104` makes refresh preserve the visible step and removes the model step’s refresh/navigation pair. However, `use-model-setup.ts:127-130` uses that navigation to implement the explicit resume button. Removing it leaves the user on Create Employee. The existing end-to-end test requires this button to return to Connect workspace (`apps/core/test/e2e/onboarding-saved-progress.postgres.e2e.test.ts:261-275`). Preserve explicit resume using the freshly loaded step.
   Gain 4, Work 2, Harm 3
   Disposition: keep - fixed: `refresh` returns the fresh status and `resume` navigates to its step; the existing saved-progress Reload check (261-275) must keep passing.

2. Blocking: The logo files are outside every task’s Scope.
   Raise: Plan gap.
   Case: normal use - build the workspace chips with the required local logos.
   The ruling at `plans/ONBOARD-CONNECT-1.md:249` requires SVG files in `apps/web/src/assets/providers/`, but T4’s Scope at line 217 excludes that directory. The current directory contains only an empty asset map (`apps/web/src/assets/providers/index.ts:1-4`). T4 cannot deliver the logos within its allowed files. Add the asset directory and its export file to T4’s Scope.
   Gain 4, Work 1, Harm 2
   Disposition: keep - fixed: `apps/web/src/assets/providers/*` added to T4's Scope, and the package files removed.

3. Blocking: Constitution: “The web app keeps only its three onboarding unit tests.”
   Raise: Gate.
   Case: normal use - implement and run the planned web tests.
   `docs/product/CONSTITUTION.md:63` limits these tests, while `plans/ONBOARD-CONNECT-1.md:107,157` adds two files alongside the two existing files. The reducer already has its owner test in `apps/web/src/features/onboarding/onboarding-model-setup.test.ts:35-124`; its expectation at lines 88-92 also contradicts the proposed reducer rule. Extend and update that existing owner test instead of introducing another reducer test file.
   Gain 4, Work 2, Harm 2 (floor: constitution)
   Disposition: keep - fixed: no new web unit test files; reducer cases extend `onboarding-model-setup.test.ts` (88-92 stays true as upstream invalidation), and token checks move into the story e2e.

4. Blocking: [P1] Design: none does not cover the changed Slack setup flow.
   Raise: Gate.
   Case: normal use - create the Slack app, move between phases, and open either new drawer.
   `plans/ONBOARD-CONNECT-1.md:15` declares “Design: none”, but lines 124-142 add two drawer flows and change phase progression. Today phase two starts open (`apps/web/src/features/onboarding/steps/workspace/workspace-connect.tsx:28,63`); the plan starts phase one and advances after opening Slack. These are flow changes, so the stated exception for small screen changes does not apply. Record the existing reference branch as the design basis.
   Gain 4, Work 1, Harm 2
   Disposition: keep - fixed: the Design line names backup/onboarding-ui-v2 as the owner-chosen design basis for the Slack flow and both panels.

5. Advisory: Split: T2 → saved-progress navigation and server-error presentation.
   Raise: Plan gap.
   `plans/ONBOARD-CONNECT-1.md:215` combines independently demonstrable outcomes. Navigation is owned by `apps/web/src/features/onboarding/state.ts:23-51`; error transport is owned by `apps/web/src/features/onboarding/api.ts:130-147`. Neither outcome needs the other. Give each its own task and proof.
   Gain 3, Work 2, Harm 2

6. Advisory: Split: T3 → account naming, workspace drawers, and stale sign-in feedback.
   Raise: Plan gap.
   `plans/ONBOARD-CONNECT-1.md:216` combines three separate outcomes across at least twelve named production files plus the workspace directory. Account naming changes `workspace-store.postgres.ts:175`; drawer entry points belong in `workspace-connect.tsx`; stale sign-in feedback lives in `workspace-screen.tsx:54-93`. Each can be demonstrated independently. Split their ownership and tests.
   Gain 3, Work 2, Harm 2

7. Advisory: Token-check timing contradicts the owner-facing promise.
   Raise: Not done.
   `plans/ONBOARD-CONNECT-1.md:12,25,217` promises checks “as you type”, but line 133 specifies only blur and Connect. The reference also validates on blur; its change handler only stores text (`backup/onboarding-ui-v2:apps/web/src/features/onboarding/steps/connect-workspace-step.tsx:246-262`). Following the builder instructions leaves errors unchanged while the user edits. Make the promised timing and builder rule agree.
   Gain 3, Work 1, Harm 2

## Round 2

8. Advisory: The new refresh result requires a shared type file outside T2’s Scope.
   Raise: Plan gap.
   The repair at `plans/ONBOARD-CONNECT-1.md:105` makes `refresh` return status so `resume` can read its step. However, `apps/web/src/features/onboarding/steps/registry.ts:16` declares `refresh: () => Promise<void>`. T2’s Scope excludes that file, so the repaired caller cannot type-check within its allowed files. Add `registry.ts` to T2’s Scope and update the return type.
   Gain 3, Work 1, Harm 2
