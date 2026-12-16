# Select Slack channels in Assign Work

2 parts · Risks: none · New moving parts: none

## What changes for you

- Connect the workspace in step 2 and select Slack channels using pills in step 3.
- Search Slack channels directly, load more as the person scrolls, and join a public channel when its pill is clicked.

Design: [Approved onboarding V2](../docs/reference/onboarding/gantry-onboarding-v2.dc.html), Connect Workspace and the “Give it one place to start” search and pills in Assign Work.

## Why

Channel selection is split across two steps, and adding a channel can prevent a person from returning to step 2.

## Done when

1. **Step 2 connects the workspace without showing a Slack channel table.**
2. **Step 3 searches Slack channels and shows pills, loading 20 initially and 10 at a time as the person scrolls, with skeletons and short Slack pages filled.**
3. **Clicking a public channel pill joins and adds the channel; private channels show that an invite is needed.**
4. **After adding a Slack channel, the person can return to step 2.**

## Risks

Risks: none

## For the builders

### Done-when details

1. **Connect without choosing a channel.** Today `workspace-store.postgres.ts` validates the workspace only if its discovery sample includes an active joined conversation. The status route requires that proof to unlock assignment. Separately, `useWorkspace` requires a joined result and sends a confirmation on Continue. Removing only the table would leave people stuck.
   - Keep Slack identity, credential and discovery checks, including rollback for empty or invalid discovery. On successful connect, record the existing account fingerprint and workspace version even when every returned channel is unjoined. Keep same-account saves stable and invalidate dependent choices on credential replacement. Assignment still checks live membership.
   - Remove the workspace channel component, its styles, query, join and confirmation state, and instructions to check channels. Keep reconnect, unsaved edits, credential clearing and sign-in retry. After refreshing status, allow Continue from a saved, valid workspace without a channel request. Preserve the server limit on forward navigation.
   - In the workspace browser suite, **“Connects Slack and continues to Assign Work without choosing a channel”** starts with no joined channel on the first page. Assert connected workspace, no channel table or picker request in step 2, no join or confirmation on Continue, and step 3 on reload. Distinguish the server's connection check from picker traffic. Update Postgres expectations for connection, replacement and join replay against the same validated account.

2. **Search and scroll in Assign Work.** The assignment picker filters only loaded names and requests 50 at a time. Move the working search and paging logic from the workspace step into the assignment feature. Reuse the shared search field, skeletons and the existing Slack discovery endpoint. Keep member paging separate.
   - Key results by account and search text. Debounce typing, reset scroll and the visible count on a changed or cleared query, and ignore stale results. Keep keyboard access and the selected conversation while filtering.
   - Show 20 unique pills initially and increase the target by 10 near the end. Keep surplus results for later. The store reads up to five Slack pages per request. Follow its next cursor to fill a short batch, including empty intermediate pages. Keep the existing bounded pause and resume for sparse searches. Only report no matches at exhaustion. Show skeletons for outstanding places without hiding existing results. Keep refresh and retry available.
   - In the assignment browser suite, **“Finds an unloaded Slack channel and fills 20 then 10 pills across short pages”** uses delayed Slack pages, surplus and duplicate IDs, checks both loading states and exact counts, then searches beyond the loaded results and clears the search. Adapt the existing direct message, member and visual cases to the picker.

3. **Join and select in one action.** The picker disables every unjoined choice today. Use the existing join request for an unjoined public channel with the current account, setup version and a retry key for that intent. Prevent duplicate submission. Only select on success, then load members for that channel and reset the previous approver and reply choices. Keep selection through a status refresh if the version changes. The form currently remounts on version changes.
   - Already joined conversations remain selectable without joining. An unjoined private channel explains the Slack invitation and can be refreshed after the invite. Never attempt a public join for a private channel, group message or direct message. Preserve failure and explicit sign-in retry without falsely selecting a failed join. Continue still saves one assignment with its approver and reply rules.
   - In the assignment browser suite, **“Shows the private invite and joins and selects a public pill before saving work”** checks no private join, one successful public join, pressed state, member loading and successful assignment of that same channel. Extend the assignment Slack fake beyond its always-joined responses and carry the explicit retry after sign-in case here from the workspace suite. Reuse existing Slack failure and replay proof in the workspace integration suite.

4. **Return to the connected workspace.** The footer and step list both already navigate to workspace. The reducer permits earlier steps. The reported failure is not established by that code alone. Reproduce the journey with the real controller and saved status before changing navigation. Check for a delayed refresh, remount or form submission that takes the person forward again. Keep pills as non-submit buttons and keep join separate from assignment and forward navigation.
   - In the workspace browser suite, **“Returns to the connected workspace after adding a public Slack channel”** connects, continues, joins from a pill, uses Back and waits for status to settle. Verify step 2 stays visible with the same account, then continue again, select the joined channel and return via the step list without another join or credential entry. Back does not undo Slack membership. Extend the workspace Slack fake to answer member lookups triggered by selection. It currently throws on those requests.

## Tasks

**T1 is done when**

- Assign Work searches Slack and fills scrollable batches of 20 then 10 pills.
- A public pill joins and selects its channel. A private pill explains the invite.

**T2 is done when**

- A connected workspace can continue without choosing or confirming a channel.
- After adding a channel, Back and the step list both return to the connected workspace.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Choose a Slack channel in Assign Work | Search, paging and join on selection using the existing Slack requests. 4 hand-edited production files, about 400 changed lines excluding snapshots. | 2, 3 | `apps/web/src/features/onboarding/steps/assignment/assignment-step.tsx`, `apps/web/src/features/onboarding/steps/assignment/conversation-picker.tsx`, `apps/web/src/features/onboarding/steps/assignment/use-assignment-channels.ts`, `apps/web/src/features/onboarding/steps/assignment/assignment.css`, `apps/web/visual-baselines/assignment/*` | `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` — search and short batches, private invite and public selection through save, existing assignment and visual checks | | yes | |
| T2 | Connect and revisit the workspace | Make connection sufficient for Assign Work and retire step 2 channel controls. 5 hand-edited production files, about 400 lines removed plus changes to existing test cases. | 1, 4 | `apps/core/src/adapters/storage/postgres/repositories/onboarding/workspace-store.postgres.ts`, `apps/web/src/features/onboarding/steps/workspace/workspace-screen.tsx`, `apps/web/src/features/onboarding/steps/workspace/use-workspace.ts`, `apps/web/src/features/onboarding/steps/workspace/workspace-channels.tsx`, `apps/web/src/features/onboarding/steps/workspace/workspace.css`, `apps/web/visual-baselines/workspace/*` | `apps/core/test/integration/onboarding-workspace.postgres.integration.test.ts` — workspace proof, reconnect, rollback and stable version on join. `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` and `apps/core/test/e2e/support/workspace-browser.ts` — connect and resume, return after joining, reconnect, retry and workspace visual checks | T1 | yes | |

New moving parts: none

## Notes

- Ruling: Reuse the approved V2 screens and shared controls - the reference shows workspace connection and single-choice pills in Assign Work at lines 669–708. The owner's batch sizes and pill actions govern the interaction.
- Ruling: Use the existing discovery and join routes - the server already searches Slack and returns cursors. No new API, storage or navigation layer is needed.
- Ruling: Build the assignment picker first - removing the workspace controls first would leave people without a way to join. T1 owns the picker and its tests. T2 removes the superseded workspace UI and replaces its table-specific tests after the new journey exists. No started, unmerged part of another story reserves these paths.
- Reuse the existing browser fixtures and Slack HTTP fakes. Adapt paging and join scenarios instead of duplicating them in both suites. Budget about 180 new test lines for T1 and 100 for T2. Keep connection and sign-in recovery coverage when removing table assertions. Refresh only affected tracked visual baselines for each screen. Browser tests run nightly and Postgres integration tests run in pull request CI.
