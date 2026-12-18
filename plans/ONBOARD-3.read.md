---
reader: codex (gpt-6.1-sol)
read_at: 2026-12-16T12:09:46.978564+00:00
seconds: 145.436
read_hash: 92901922517ac07dc7c8a439af2498be450c47ea
round: 3
passed: yes
doc_seen: 92901922517ac07dc7c8a439af2498be450c47ea
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: 8afd6ae0da3a1908bc34f8a27c6b8ccfea5ed443
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation: 01a27eab-0217-7f63-8a7d-63c27ee034da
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

1. Blocking: [P1] The dropped-channel recipe omits information the unchanged settings editor requires.
   Raise: Functional.
   Case: normal use - save two channels, then remove one.
   `plans/ONBOARD-3.md:194` specifies passing the dropped install as `previousInstallation`, but omits its `previousConversation`. The unchanged editor skips disabling settings entries without that conversation’s external ID (`apps/core/src/config/settings/onboarding-assignment-settings.ts:22–29`). Settings reconciliation can then reactivate the removed install (`apps/core/src/config/settings/desired-state-conversation-reconcile.ts:228–250`). Pin both arguments for each dropped channel.
   Gain 4, Work 1, Harm 3
   Disposition: keep the plan now passes `previousConversation` (loaded by the install's conversation ID) with each dropped install and stops with CONFLICT if it is missing.

2. Blocking: [P1] Restored private channels lack the information needed for the promised membership checks.
   Raise: Plan gap.
   Case: normal use - return to Assign Work with a saved private channel outside the first loaded page, then press Refresh channels.
   The status shape at `plans/ONBOARD-3.md:198` omits `isPrivate`, while Join eligibility depends on it (`:141–142`) and Refresh clears previous checks (`:157`). Public and private channels both have `kind: 'channel'`; the current restore code defaults `isPrivate` to false (`apps/web/src/features/onboarding/steps/assignment/assignment-step.tsx:39–46`). T1 and T3 need a defined source for restored channels’ privacy before classifying them. The planned private-channel test only covers a newly discovered selection.
   Gain 4, Work 2, Harm 3
   Disposition: keep restored channels now have unknown privacy until a loaded row supplies it; while unknown they get a membership check, never a public join, with a test after Refresh.

3. Blocking: [P1] “Design: none” covers a changed interaction flow.
   Raise: Gate.
   Case: normal use - select several channels, press Join, inspect mixed results and retry.
   `plans/ONBOARD-3.md:15` claims the design exemption, but T3 introduces this flow. The referenced design stores one `workChannel` and replaces it directly on selection (`docs/reference/onboarding/gantry-onboarding-v2.dc.html:2510–2517`). The current picker likewise selects one joined channel (`apps/web/src/features/onboarding/steps/assignment/conversation-picker.tsx:65–72`). Reusing the pill appearance does not cover the new selection, Join and retry interaction required by items 4–6.
   Gain 4, Work 2, Harm 3
   Disposition: keep a static mockup of the new step 3 is committed at docs/design/ONBOARD-3/ and the Design line now points to its tree.

4. Blocking: [P1] The planned request test breaks the repository’s explicit review rule.
   Raise: Gate.
   Case: normal use - implement T1’s required route test.
   `plans/ONBOARD-3.md:214` requires a test naming the removed `externalConversationId` field to prove its rejection. `AGENTS.md:57` expressly forbids naming removed fields in tests, including tests proving they stay gone. Exercise unknown-key rejection using a neutral unexpected field.
   Gain 4, Work 1, Harm 1
   Disposition: keep the route test now uses a neutral unexpected field, `unexpectedField`, and names no removed field.

## Round 2

5. Advisory: Split: T1 → workspace validation and multi-channel assignment.
   Raise: Plan gap.
   `plans/ONBOARD-3.md:245–246` bundles two independently demonstrable outcomes: connecting without a joined channel, and saving several assignments. They have separate implementation boundaries in `workspace-store.postgres.ts:235–242` and `assignment-service.ts:6–22`. T1 spans ten hand-edited production files and about 450 changed lines (`plans/ONBOARD-3.md:266`). Put workspace validation first, followed by multi-channel assignment.
   Gain 2, Work 2, Harm 2

## Round 3

6. Advisory: The new error responses need changes at onboarding’s actual error boundary.
   Raise: Plan gap.
   `plans/ONBOARD-3.md:253–254` changes the generic HTTP mapper, but onboarding catches errors itself (`apps/core/src/control/server/routes/browser-onboarding.ts:131–175`). That handler turns `RATE_LIMITED` into HTTP 500 and discards the channel-specific message and details required at plan line 247. The browser API also drops error details (`apps/web/src/features/onboarding/api.ts:135–159`), and `ApplicationError.details` currently accepts only strings (`apps/core/src/application/common/application-error.ts:29`). Pin T1’s safe onboarding response shape and T3’s browser parsing so T5 can open the refused channel’s row. Preserve the existing protection against exposing arbitrary exception details.
   Gain 4, Work 2, Harm 3

7. Advisory: The automatic-check test cannot prove that the browser respects Retry-After.
   Raise: Test.
   `plans/ONBOARD-3.md:169` schedules checks five seconds apart, while its test at lines 186–197 supplies `Retry-After: 3` and checks only that three seconds pass. An implementation that ignores the header entirely passes. Use a retry delay longer than the normal interval and verify that no request occurs during that delay.
   Gain 3, Work 1, Harm 2

8. Advisory: Split: T3 → manual batch joining and automatic invite checks.
   Raise: Plan gap.
   `plans/ONBOARD-3.md:311–314` now bundles four demonstrable outcomes. Automatic checking adds timers, visibility handling and rate-limit waiting to the manual selection, Join and save work; T3 estimates about 560 changed lines (`:330`). The existing Join path is a single explicit request (`apps/web/src/features/onboarding/steps/workspace/use-workspace.ts:213–245`). Build selection, manual Join and save first, then automatic invite checks as a dependent part.
   Gain 2, Work 2, Harm 2
