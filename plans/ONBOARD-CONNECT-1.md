# Fix the onboarding Connect workspace step

4 parts · Risks: local installs keep their sign-in fresh while a console page is open · New moving parts: a background sign-in refresh on local installs

## What changes for you

- On a local install (this computer only, opened with the local sign-in link), Gantry never asks you to sign in again while a console page is open or you are using it. The page refreshes your sign-in in the background.
- A local install asks you to sign in again only when no console page has been open for more than 1 hour. It then sends you to the existing "Reauthorize this browser" page.
- Installs that people reach over the network keep today's rule: sign in again after 10 minutes before a sensitive change.
- Opening Connect workspace keeps you on Connect workspace. It no longer jumps back to step 1 when Gantry reloads your saved progress.
- When something fails, onboarding shows the reason the server gave. This includes the "request could not be verified" case. A long reason also appears in a pop-up message (a toast), so it has room to be read.
- The Slack step looks and works like the reference design. It has numbered phase cards, a "See what it sets up" panel for the Slack app, and a "Where to find the tokens" panel. It checks the tokens as you type. It also has the reference's workspace choice chips, wording, and Back and Continue footer.
- You no longer type a workspace name. Gantry names the connected account after your Slack workspace, or "Slack workspace" if Slack does not give a name.

Design: none (the approved design basis for the Slack flow and its two panels is the existing reference branch backup/onboarding-ui-v2, which the owner chose: "check the latest one for reference"; this story matches it screen for screen and adds no new design)

## Why

Onboarding asks local users to sign in again while they are still working, jumps back a step, hides why a request failed, and makes Slack setup harder than the approved design.

## Done when

1. **On a local install, you are not asked to sign in again while a console page is open; after more than 1 hour with no console page open, the next change asks you to sign in again through the existing reauthorize page; other installs keep the 10-minute rule.**
2. **Opening Connect workspace stays on Connect workspace when Gantry reloads saved progress, with the first phase card open.**
3. **The Slack step matches the reference: phase cards, the "See what it sets up" panel, the "Where to find the tokens" panel, token checks as you type, workspace chips, wording and footer.**
4. **Connecting Slack needs no workspace name, and the connected account is named after the Slack workspace, or "Slack workspace" when Slack gives no name.**
5. **When a step fails, onboarding shows the server's reason, including for a request that could not be verified, and a long reason also appears in a toast.**

## Risks

<!-- Each one-way step: deleting data, a destructive migration, a new vendor. -->

- Security relaxation, local installs only. This applies only to an install in local mode where the browser and Gantry both use this computer's own address (loopback) and the person signed in through the local sign-in link. There, an open console page renews the recent sign-in in the background, and only within 1 hour of the last sign-in or renewal. After more than 1 hour with no console page open, the next change asks to sign in again. Every other install keeps the 10-minute check unchanged. This removes a click, not a check: today any active local session can already create a new session from "Reauthorize this browser" without a recent sign-in.
- The workspace chips show Slack, Teams, Discord and Telegram logos like the reference, as small image files kept in the console (no new package).
- No data is deleted and nothing needs a database migration.

## For the builders

<!-- Everything from here down is for the agents. The owner doesn't see it when approving, and
tightening it needs no new approval. -->

### Done-when details

<!-- Under each Done-when item's number: its evidence, edge cases and the tests that prove it.
Workers and reviewers get the entries of the items they cover. An item with nothing to add has
no entry. -->

1. Local sign-in stays fresh.
   - **What happens today.**
     - `RECENT_REAUTH_MS` (10 minutes) and `isRecentlyReauthenticated` in `apps/core/src/application/auth/auth-foundations.ts` gate every console change. Onboarding uses them at `apps/core/src/control/server/routes/browser-onboarding.ts:87-95`. About 15 other callers in agents, MCP, skills, channel accounts, model providers and `browser-auth.ts` use them too.
     - `reauthenticatedAt` is set only when a session is created, in `issueSession` in `browser-auth.ts`.
     - `PostgresAuthenticationRepository.getActiveSession` moves `idleExpiresAt` forward on each request but never `reauthenticatedAt`.
     - So the 10 minutes count from the moment the link was used, however active the person is.
   - **Server change.** Add `POST /ui/api/auth/session/renew` in `apps/core/src/control/server/routes/browser-auth.ts`:
     - It goes through `requireBrowserMutationSession`, which checks the session, the origin and CSRF.
     - It works only when `authentication.mode === 'local'` and `localHostIsValid(req, canonicalOrigin)` passes. It returns 404 in hosted mode and 403 when the host is not loopback.
     - It sets `reauthenticated_at = now` with one conditional UPDATE. The condition is `id = session.id`, `revoked_at is null` and `reauthenticated_at > cutoff`. Compute `now` and `cutoff = now - 60 minutes` in Node and pass both in, as the repository already does with `input.now`. Do not use SQL `now()`, so tests that fake Date stay correct. Add `renewRecentSignIn({ sessionId, now, windowMs })` to `authentication-repository.postgres.ts`, and `LOCAL_SIGN_IN_RENEW_WINDOW_MS = 60 * 60 * 1000` to `auth-foundations.ts`.
     - If a row matches, it returns 200 with `{ renewedAt }`. Otherwise it returns 403 `REAUTHENTICATION_REQUIRED` with the existing "Sign in again" copy.
     - Leave `isRecentlyReauthenticated`, `RECENT_REAUTH_MS` and all callers unchanged. Hosted sessions and their gates do not change.
   - **Web change.** Add `apps/web/src/lib/auth/local-session-renewal.ts`, a hook that runs only when the session mode is `local`:
     - Call it once, from `RootLayout` in `apps/web/src/app/root-route.tsx`, so it covers both the console and onboarding.
     - It renews on mount, every 4 minutes while the page is open (visible or hidden; browsers still run a 4-minute timer in a background tab), when the tab becomes visible again (`visibilitychange`), and on `pointerdown` or `keydown` at most once a minute.
     - It ignores failures. When renewal is refused, the next change gets the normal "Sign in again" panel, which links to `/ui/auth/local/reauthorize`.
     - It removes its listeners and timer on unmount.
   - **Edge cases.**
     - Two tabs renew at once: both conditional updates succeed, which is harmless.
     - A tab stays open in the background: the 4-minute timer keeps renewing, so the person is not asked again when they return.
     - A laptop wakes from sleep within 1 hour: the timer, the visibility renewal or the activity renewal fires first.
     - A laptop asleep for more than 1 hour, or a browser that has fully suspended the tab for more than 1 hour, is the only case with a page open that still asks to sign in again. No timer can run in it.
   - **Tests.**
     - New Postgres integration test `apps/core/test/integration/local-session-renewal.postgres.integration.test.ts`. It runs against the real control server with Date faked and checks both directions:
       - A local loopback session renewed at +9 minutes passes the gate for an onboarding POST at +18 minutes.
       - With no renewal for 61 minutes, both the renew call and the onboarding POST return 403 `REAUTHENTICATION_REQUIRED`.
       - A hosted session gets 404 from renew, and its onboarding POST at +11 minutes still returns `REAUTHENTICATION_REQUIRED`.
       - In local mode with a non-loopback Host, renew returns 403.
     - New end-to-end test `apps/core/test/e2e/local-session-renewal.postgres.e2e.test.ts`:
       - Sign in through the local link and open Connect workspace.
       - Advance the server clock (`vi.useFakeTimers({ toFake: ['Date'] })`) and the browser clock (Playwright `page.clock`) by 11 minutes, so the renewal timer really fires.
       - Save an onboarding change. It succeeds with no "Sign in again".
       - Close the page and advance the server clock by 61 minutes. Open a new page and save a change. The "Sign in again" panel appears, and its link opens the "Reauthorize this browser" page.
     - In `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts`, the case "keeps a connect intent through recent reauthentication..." (about line 659) jumps +11 minutes with the page open. That no longer prompts on a local install. Change it to close the page, jump more than 60 minutes and reopen. Keep its explicit-retry checks.
   - **Old "Sign in again" panel (part 3).** Today the workspace error panel (`workspace-screen.tsx:54-93`) keeps the "Sign in again" alert and link after the person reauthorizes in another tab. It stays until an explicit retry, so a sign-in prompt can appear long after a fresh sign-in.
     - When the tab gets focus or becomes visible again, drop the "Sign in again" alert and link.
     - Keep the "Retry connect" button and the typed values. Nothing is submitted automatically.
     - Part 3 owns this because the panel lives in `steps/workspace/`.
     - Test: in the repurposed reauthentication case, after the reauthorize popup closes, the `/sign in again/` alert is gone and Retry is still shown.
   - **Blocked-request copy for item 5.** This part also changes the 403 message in `requireBrowserMutationSession` (`browser-auth.ts:166`) to "This request could not be verified. Reload the page, then try again."
     - The new copy covers a missing session, a wrong origin and a stale CSRF token.
     - Today the web maps `FORBIDDEN` to "Ask an administrator to finish this setup.", which is wrong for these cases.

2. Connect workspace keeps its step.
   - **What moves the visible step today.**
     - `onboardingControllerReducer` (`apps/web/src/features/onboarding/state.ts:28-44`) resets the visible step to the server's `status.step` whenever the setup version or the server step changes.
     - `route.tsx` dispatches `loaded` twice for one refresh: once in the effect at `route.tsx:40-43`, and once in `refresh` at `route.tsx:48-51`. Window-focus refetches (`route.tsx:36`) go through the effect.
     - Screens then call `navigate()` to undo the reset. In `use-model-setup.ts:129-130`, `resume` uses the stale `status.step` from before `refresh`. `use-workspace.ts:129-130`, `167-168` and `185-186` do the same.
     - Any load that lands outside those handlers, or whose server step is behind the screen, moves the person back.
   - **Reproduce first.** Reproduce the jump in the end-to-end test below before fixing it.
     - A likely trigger: open Connect workspace from a saved step 1, follow the Slack link so the window loses and regains focus, then return.
     - Record in the pull request which load moved the step.
     - If the server's `status.step` itself drops to `model` (`validModel` in `browser-onboarding-status.ts:111-136`), fix that cause in the status route instead, and say so.
   - **Fix.** The visible step changes only on first load, on explicit `navigate`, or when it is ahead of the server's step:
     - Make `loaded` keep `state.step` in every other case.
     - Dispatch `loaded` from one place.
     - A server step that moved backwards on a newer version is upstream invalidation. The screen follows it, as today.
     - Keep the explicit "Reload saved progress" button working. `refresh` returns the freshly loaded status. `resume` in `use-model-setup.ts:127-130` navigates to that status's step, not the stale `status.step` captured before the reload.
     - Remove the other "refresh, then navigate back" calls in the model step. Part 4 removes the ones in `use-workspace.ts`.
   - **First phase card.** "Create the app" is open when the step opens. Part 4 builds the cards.
   - **Tests.**
     - Extend the existing owner test `apps/web/src/features/onboarding/onboarding-model-setup.test.ts`. The constitution keeps the web app at its three onboarding unit tests, so add no new web unit test file. Add two expectations to "keeps an earlier screen on an unchanged refresh and follows upstream invalidation":
       - A newer version whose server step is the same or later keeps the visible step.
       - A load whose server step is behind the visible step moves the screen to it.
     - Lines 88-92 (server step moved from verification back to workspace, the visible step follows) stay true under this rule. Update them only if the rule the builder lands differs.
     - End-to-end case in `apps/core/test/e2e/onboarding-saved-progress.postgres.e2e.test.ts`: from a saved step 1, open Connect workspace and cause a status reload, first with a focus change. The heading stays on Connect workspace. The existing check stays passing: go back to Create Employee, then "Reload saved progress" returns to Connect workspace (`onboarding-saved-progress.postgres.e2e.test.ts:261-275`).

3. Slack step matches the reference.
   - **Reference files.** Copy the reference UI pixel for pixel, but not its server wiring. Read the files with `git show backup/onboarding-ui-v2:<path>`, from `apps/web/src/features/onboarding/`:
     - `steps/connect-workspace-step.tsx`
     - `slack-manifest-drawer.tsx`
     - `slack-token-guide-drawer.tsx`
     - `onboarding-workspace-content.ts`
     - `components/onboarding-footer.tsx`
     - the rules these use in `onboarding.css`
   - **Server calls.** Keep main's calls.
     - Connect goes through `onboardingApi.connectWorkspace` (`/ui/api/onboarding/slack/connect`).
     - The reference's `/provider-candidates` and `/channel-manifest` routes do not exist on main. Do not add them.
   - **Manifest drawer data.**
     - The manifest JSON comes from the `manifest_json` parameter of `status.slackCreateManifestUrl`, which `slackCreateManifestUrl` builds (`apps/core/src/channels/slack/setup-discovery.ts:107`). Show it pretty-printed.
     - The permission groups come from a new status field, `slackPermissionGroups`, filled by `slackManifestPermissionGroups()`. Copy that function from the reference into `apps/core/src/cli/slack-install-scopes.ts`, built from `SLACK_REQUIRED_BOT_SCOPES` and `SLACK_FEATURE_BOT_SCOPES`.
   - **Drawers.** Build both drawers on one reusable side-drawer composition, `apps/web/src/ui/compositions/side-drawer.tsx`.
     - The composition holds the eyebrow, title, description, header actions and a scrolling body.
     - It uses the existing `Dialog` `drawer` mode and the existing `web-drawer` and `shadow-popover` styles.
     - Each drawer holds only its own content.
   - **Phase cards (Slack only).**
     - "Create the app" is open by default. "Create Gantry Slack App" opens the Slack link in a new tab and moves to phase 2. "See what it sets up" opens the manifest drawer.
     - "Connect it" holds the "App-level token" and "Bot user OAuth token" fields, with their path hints and placeholders. It also has "Where to find the tokens", which opens the guide drawer. Its "Connect" button reads "Validating Slack…" while pending.
   - **Token checks.**
     - Copy `slackTokenError`: each token is required, and they start with `xapp-` and `xoxb-`.
     - The checks run on blur and on Connect, as in the reference. Once a field shows an error, the error updates as the person types, so a fixed token clears it. Errors show inline with `role="alert"`.
     - Main supports named `env:` and `aws-sm:` references, so skip the prefix check for values that start with them.
   - **After connecting.**
     - The Connect card shows the reference's "Slack connected" pill.
     - Keep main's channel list (`workspace-channels.tsx`) below the cards, restyled to the card look. Main needs a joined channel before Continue.
     - Add a quiet "Use different tokens" text button that shows the fields again, so the person can reconnect.
   - **Workspace chips.** Show Slack, Microsoft Teams, Discord and Telegram in the reference chip style, with brand logos from local SVG files in `apps/web/src/assets/providers/`, exported from its `index.ts`. Only Slack can be selected. The others stay disabled with "Coming soon", because main's onboarding connects only Slack.
   - **Footer.** Copy the reference footer into a reusable `OnboardingFooter` in `apps/web/src/features/onboarding/shell/onboarding-footer.tsx`.
     - It shows "Back", and "Continue" with a chevron. While pending, it shows a spinner and "Saving…".
     - Wire it to main's `navigate('model')` and the existing `continue()`, which confirms the joined channel.
   - **Wording.** Use the reference exactly: the heading "Give {name} a place to work", the Slack intro, and the phase titles, summaries and time labels.
   - **Design rules.**
     - Follow the Roster, Tools (MCP) and Onboarding design language.
     - Use primitives (`Button`, `CopyButton`, `Dialog`) where they render the same pixels.
     - Run unslop and simplify on the changed UI before review.
   - **Tests.**
     - Story end-to-end test: rewrite the main flow of `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts`. It runs on a local install with only Slack HTTP faked:
       1. Sign in through the local link and open Connect workspace.
       2. Check that the first card is open and that only Slack can be selected.
       3. Open and close both drawers. Check that the manifest drawer shows the scope groups.
       4. Enter a bad token and see the inline check.
       5. Connect and see "Slack connected".
       6. Join a channel, then Continue to reach Assign Work.
     - Re-record the workspace visual baselines with `GANTRY_UPDATE_ONBOARDING_BASELINES=1`, and check them by eye against the reference.
     - Prove the token rule in the story flow: a wrong prefix, an empty field, a named `env:` reference that is accepted, and an error that clears as the person types. Add no new web unit test file.

4. No workspace name; the account is named from Slack.
   - **What happens today.**
     - The web form requires `label` (`use-workspace.ts:12`, `workspace-connect.tsx:101-105`).
     - The route also requires it (`browser-onboarding-workspace.ts:93,116`). `readOnboardingBody` rejects unknown keys, so the server and the form must change in the same part.
     - The store saves `input.label ?? 'Workspace'` (`workspace-store.postgres.ts:175`).
   - **Change.**
     - Add `team: z.string().optional()` to `SlackPayloadSchema`. Return `teamName` from `SlackSetupDiscoveryClient.identify` (`setup-discovery.ts:144-159`), which reads Slack's `auth.test`.
     - The store labels the account `identity.teamName?.trim() || 'Slack workspace'`.
     - Remove `label` from the connect request in each of these: the route, `OnboardingWorkspaceConnectInput`, the request hash, `browser-onboarding-contract.ts`, `openapi-onboarding-routes.ts` and `apps/web/src/features/onboarding/api-types.ts`.
     - Regenerate `packages/sdk/src/generated/openapi.ts` with `npm run generate --workspace @gantry/sdk`. The `check:generated` script guards this file.
     - Remove the "Workspace name" field from the current form.
     - Reconnecting with the same tokens updates the label to the current team name.
   - **Tests.**
     - Postgres integration test `apps/core/test/integration/onboarding-workspace.postgres.integration.test.ts`: fake `auth.test` with `team: 'Acme Support'` and expect the account label "Acme Support". Fake it without `team` and expect "Slack workspace".
     - Remove the `{ label: ' ' }` case in `apps/core/test/unit/application/onboarding/workspace-service.test.ts`. Remove every `label` sent on an onboarding connect request in other tests; search for `slack/connect` and `connectWorkspace`. Remove the "Workspace name" fills in the end-to-end tests. Add no test that asserts the field is gone.
     - End-to-end: after connecting, the flow opens `/ui/channel-accounts` and sees "Acme Support".

5. Server reasons are shown.
   - **What happens today.**
     - `OnboardingApiError` drops the server's message and uses a fixed table keyed by error code (`apps/web/src/features/onboarding/api.ts:37-90,130-147`).
     - The server sends only its own copy at this boundary. `browser-onboarding.ts:137` never passes exception text, and its messages are fixed strings or `setupDiscoveryErrorGuidance`. So the web can show `body.error.message`.
   - **Change.**
     - `OnboardingApiError` carries the server's `error.message` when it is a non-empty string. The code table stays only as a fallback, for network and parse failures and for missing messages.
     - Add `apps/web/src/features/onboarding/errors.ts` with one helper that every step uses. It always shows the reason inline with `role="alert"`. When the reason is longer than 140 characters, it also shows a toast with the full text. Use one id per step, so toasts do not stack.
     - Add `apps/web/src/ui/primitives/toast.ts`, the one shared wrapper over sonner: `export { toast, Toaster } from 'sonner'`. Move every direct `sonner` import to it. Part 2 moves all of them except `use-workspace.ts`, which part 4 moves.
     - The blocked-request copy comes from part 1.
   - **Tests.**
     - End-to-end test in `apps/core/test/e2e/onboarding-step-one.postgres.e2e.test.ts`: clear the CSRF cookie, save step 1, and see "This request could not be verified. Reload the page, then try again." inline.
     - The story flow in item 3 makes Slack return `missing_scope` on Connect. It checks that the long `SLACK_MISSING_SCOPE` guidance appears inline and in a toast.

## Tasks

<!-- One row per task. Covers: the Done-when numbers it delivers, at most three. Scope: the paths
it may change. Before writing each Scope, search the code for the files the task needs. The plan
check refuses two tasks whose Scope paths have the same prefix up to the first wildcard, unless
one waits for the other through After, directly or through another task; it names both tasks.
Paths with a segment named `tests`, `test`, `__tests__` or `spec` do not cause Scope overlaps
and can be shared without an After link. Explicit After links still apply.
When tasks need the same production file, put it in the first task's Scope with the shared names and stubs;
tasks that need them wait for that task through After and then own only their files. Keep a file
that a script can make at build time out of the repo and out of every Scope; when the repo keeps such
a file on purpose, give its change to one part that the others wait for. Tests: the
tests it adds or changes. After: the tasks it waits for. When two tasks share a function, field,
file format or command, the first task pins it: it commits the shared names and stubs plus one
test that crosses both sides, and the tasks that use it list it under After. Split tasks so each
owns its files; shared lines (command table, guide list, registry) go to one task or a small last
wiring task; After only when a task needs another task's code. The
Developer column is optional: the lead fills or changes a GitHub username here, below For the
builders, without another approval. Leave it blank for an unassigned part. Forge next uses
the caller's GitHub login; another developer may start it with a warning. Existing tables
without Developer still work. The moving-parts line stays last: "none", or each new dependency, service, datastore,
queue, background job or abstraction layer, with the Done-when item that needs it. -->

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Keep local sign-in fresh | Renew route for local loopback sessions (60-minute window, one conditional update). Console heartbeat that renews while a page is open. The "could not be verified" copy. About 200 changed lines. | 1 | `apps/core/src/control/server/routes/browser-auth.ts`, `apps/core/src/adapters/storage/postgres/repositories/authentication-repository.postgres.ts`, `apps/core/src/application/auth/auth-foundations.ts`, `apps/web/src/lib/auth/local-session-renewal.ts`, `apps/web/src/app/root-route.tsx` | New `apps/core/test/integration/local-session-renewal.postgres.integration.test.ts` and `apps/core/test/e2e/local-session-renewal.postgres.e2e.test.ts`; the reauthentication case in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` changed to more than 60 minutes with no page open | | yes | |
| T2 | Show server reasons and keep the step | Shared toast wrapper. Server messages in onboarding errors, with the 140-character toast rule. Step reducer fix, so a reload keeps Connect workspace open. About 250 changed lines. | 2, 5 | `apps/web/src/ui/primitives/toast.ts`, `apps/web/src/features/onboarding/api.ts`, `apps/web/src/features/onboarding/errors.ts`, `apps/web/src/features/onboarding/state.ts`, `apps/web/src/features/onboarding/route.tsx`, `apps/web/src/features/onboarding/shell/notification-host.tsx`, `apps/web/src/features/onboarding/steps/model/*`, `apps/web/src/features/onboarding/steps/assignment/*`, `apps/web/src/features/onboarding/steps/verification/*`, `apps/web/src/app/app-shell.tsx`, `apps/web/src/features/agents/components/agent-persona-editor.tsx`, `apps/core/src/control/server/routes/browser-onboarding-status.ts` (only if the reproduction shows the server step drops) | Reducer expectations added to the existing `apps/web/src/features/onboarding/onboarding-model-setup.test.ts`; the Connect workspace reload case, with the existing "Reload saved progress" check kept passing, in `apps/core/test/e2e/onboarding-saved-progress.postgres.e2e.test.ts`; the blocked-request case in `apps/core/test/e2e/onboarding-step-one.postgres.e2e.test.ts` | T1 | yes | |
| T3 | Name the Slack account and explain the app | Server names the account from the Slack team, or "Slack workspace". Workspace name field and `label` request field removed. Status gains `slackPermissionGroups`, and SDK types are regenerated. The two reference drawers are added to the current screen, on a shared side-drawer composition. The old "Sign in again" alert is dropped when the tab regains focus. About 350 changed lines. | 1, 3, 4 | `apps/core/src/channels/slack/setup-discovery.ts`, `apps/core/src/cli/slack-install-scopes.ts`, `apps/core/src/application/onboarding/workspace-service.ts`, `apps/core/src/adapters/storage/postgres/repositories/onboarding/workspace-store.postgres.ts`, `apps/core/src/control/server/routes/browser-onboarding-workspace.ts`, `apps/core/src/control/server/routes/browser-onboarding-status.ts`, `apps/core/src/control/server/routes/browser-onboarding-contract.ts`, `apps/core/src/control/server/openapi-onboarding-routes.ts`, `packages/sdk/src/generated/openapi.ts`, `apps/web/src/features/onboarding/api-types.ts`, `apps/web/src/ui/compositions/side-drawer.tsx`, `apps/web/src/features/onboarding/steps/workspace/*`, `apps/web/visual-baselines/workspace/*` | Team-name and fallback cases in `apps/core/test/integration/onboarding-workspace.postgres.integration.test.ts`; the label case removed from `apps/core/test/unit/application/onboarding/workspace-service.test.ts` and from other onboarding connect requests in tests; `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` connects with no name, sees "Acme Support" on `/ui/channel-accounts`, and opens both drawers; in the reauthentication case, after the reauthorize popup the "Sign in again" alert is gone and Retry stays | T1, T2 | yes | |
| T4 | Rebuild the Slack step from the reference | Phase cards, token checks as you type, workspace chips with logos, the reusable onboarding footer and the reference wording. Channel list restyled under the cards. Workspace errors through the T2 helper and toast wrapper. Re-recorded baselines. About 450 changed lines. | 2, 3, 5 | `apps/web/src/features/onboarding/steps/workspace/*`, `apps/web/src/features/onboarding/shell/onboarding-footer.tsx`, `apps/web/src/assets/providers/*`, `apps/web/visual-baselines/workspace/*` | The main flow of `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` rewritten as the story test: local install, first card open, both drawers, inline check, connect, the long Slack reason inline and in a toast, token rule cases, join, Continue to Assign Work | T2, T3 | yes | |

New moving parts: background sign-in refresh, made of the local renew route and the console heartbeat (item 1)

## Notes

- **Cause of the early "Sign in again" (item 1).** Evidence from the owner's runtime database (`gantry` schema), in UTC:
  - The local link was created at 08:52:14 and used at 08:53:08.
  - Step 1 was saved at 08:57:24 and passed the gate, 4 minutes 16 seconds after sign-in.
  - No Connect workspace request was stored.
  - At 09:20:10 a new authorization code was created and used 100 ms apart. That is the in-app "Reauthorize this browser" flow, not a new command-line link. The old session was last touched 6 ms before.
  - No session was revoked.
  - I ran `isRecentlyReauthenticated` on the stored value (`2026-12-15 08:53:08.81+00`). It gives "allowed" up to 9.99 minutes and "required" from 10.01 minutes, in both UTC and Asia/Kolkata. So time zones and parsing are not the cause.
- **The cause has two parts.**
  - The first refusal: the 10-minute window counts from the moment the link was used, and nothing refreshes `reauthenticatedAt` while the person works (`getActiveSession` moves only `idleExpiresAt`). Step 1, then creating the Slack app and copying two tokens, takes more than 10 minutes. So the first Connect attempt on that newest link was refused.
  - The "within minutes" sighting: after "Reauthorize this browser" (09:20:10), the second session could not have been refused, because its last request came at 09:29:34, under 10 minutes later. The panel the owner saw was the first refusal's "Sign in again" alert, still on screen. The workspace error panel keeps that alert until an explicit retry, and today's e2e even asserts it stays after the popup reauthorize.
- **The fixes.** T1 keeps the sign-in fresh. T3 drops the old alert when the tab regains focus.
- Ruling: renewal is one server route plus a page heartbeat; `isRecentlyReauthenticated` and its callers stay unchanged - one place to reason about, and hosted installs are untouched.
- Ruling: every session on a local-mode install counts as a local-link session - local mode creates sessions only through `/auth/local/authorize`, so there is no new session column and no migration.
- Ruling: renewal is refused once the last sign-in or renewal is more than 60 minutes old, enforced by one conditional update - this is the owner's "no console page open for more than 1 hour" rule, and the update cannot race.
- Ruling: the heartbeat renews on load, every 4 minutes while the page is open (hidden tabs included), when the tab becomes visible, and on activity at most once a minute - this keeps the sign-in well inside 10 minutes, covers a console tab left in the background while setting up Slack, and renews before the first click after the person returns.
- Ruling: copy the reference branch (2 Slack phases, "Continue" footer), not the design file on main (`docs/reference/onboarding/gantry-onboarding-v2.dc.html` has a third "Install it" phase and a "Verify connection" label) - the owner said to copy the branch pixel for pixel.
- Ruling: the shared 403 copy becomes "This request could not be verified. Reload the page, then try again." - it is true for a missing session, a wrong origin and a stale CSRF token, and no test names the old copy.
- Ruling: the web shows the server's own error message - the onboarding boundary already sends only fixed copy, so no upstream text reaches the browser.
- Ruling: reasons longer than 140 characters also go to a toast, and the inline reason stays - the owner asked for a toast when the reason needs more room.
- Ruling: the manifest JSON comes from the existing Slack link, and only the permission groups are added to status - this is the smallest contract change, and the JSON shown is exactly what the link sends.
- Ruling: the non-Slack chips stay disabled with "Coming soon" - main's onboarding connects only Slack, and the reference's Teams, Discord and Telegram cards would lead to a Connect button that cannot work.
- Ruling: after connecting, keep main's channel list and add "Use different tokens" - main needs a joined channel before Continue, and the reference has no way to reconnect.
- Ruling: named `env:` and `aws-sm:` references skip the token prefix check - main supports them and the server resolves them.
- Ruling: the `label` removal is one part, on both the server and the form - `readOnboardingBody` rejects unknown fields, so splitting the change would break Connect between merges.
- Ruling: T3 and T4 both re-record the workspace visual baselines, in that order through After - each part changes the screen, and re-recording in each keeps the nightly visual run green between merges.
- Ruling: the trigger of the Connect workspace jump (item 2) is not pinned yet; T2 must reproduce it first and fix the cause it finds - the code shows the reducer reset and the stale `resume` navigation, but the stored data cannot show page navigation.
- Ruling: provider logos are local SVG files in `apps/web/src/assets/providers/` rendered with a plain img, matching the reference's iconify logos visually - avoids adding `@iconify/react` and `@iconify-icons/logos` for four icons (simpler approach first).
