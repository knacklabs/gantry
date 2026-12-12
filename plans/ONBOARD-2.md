# Browser onboarding for the first AI employee

19 parts · Risks: one new database migration, a Slack permission for joining channels, new notification and font libraries, removing the existing web unit tests · New moving parts: onboarding records, Sonner, local onboarding fonts

## What changes for you

An administrator of a fresh Gantry deployment can set up their first AI employee entirely in the browser:

- name the employee and choose a checked model
- connect Slack
- pick the conversation, its approver and who may get replies
- prove it works with a real Slack message before the Console opens

No terminal step is needed. Progress is saved, so leaving and coming back resumes where they stopped. An administrator who reaches the Console early sees a reminder to finish. If something unexpected breaks, they see a recovery screen instead of a blank page.

The flow completes through Slack only. Teams and other channels are shown as coming soon.

## Why

Today the first AI employee can only be set up from the terminal, which blocks non-technical administrators and slows every new deployment. Two earlier attempts at browser onboarding went stale and conflict with each other and with main. This story rebuilds the flow on current main in small, separately reviewed parts. It reuses the browser security, model, Slack and approver features main already has.

## Done when

1. **A signed-in administrator of a fresh deployment can create the first AI employee and pick a model that has passed its check, all in the browser.**
2. **The administrator can connect a Slack workspace, sees clear guidance when a token or permission is wrong, and can pick a channel the bot is in or choose to join a visible public channel.**
3. **The administrator can pick the conversation, its approver and who may get replies, while everyone's messages are still saved, and switching conversations stops the employee replying in the earlier one.**
4. **The Console opens only after a real Slack reply to the onboarding challenge and a successful runtime update, and a failed update can be retried without losing progress.**
5. **Leaving and returning resumes at the last valid step, changing an earlier choice resets only the steps that depend on it, and repeated clicks never create duplicates.**
6. **Secrets typed during onboarding are never shown back, logged or recorded, and every onboarding change needs a recent, same-site administrator session.**
7. **The onboarding screens match the approved V2 design in light and dark themes, with and without reduced motion, at every supported screen size, and existing Console pages look the same as before.**
8. **An administrator who reaches the Console before onboarding is finished sees a reminder they can dismiss, which takes them back to where they left off.**
9. **An unexpected error in the web app shows a recovery screen with Retry and Reload instead of a blank page.**

## Risks

- **Database migrations.** The first adds the onboarding tables and one nullable column on messages, and is additive only. A second, small migration then drops one table the first added that turned out to be unneeded (reminder dismissals). Nothing ever wrote to that table, so no real data is lost, but the drop cannot be undone.
- **Joining public channels needs Slack's `channels:join` permission.** Workspaces whose Slack app predates this must update the app's permissions before Join works. Until then, onboarding shows guidance to invite the bot.
- **New dependencies:** Sonner for on-screen notifications, and locally packaged onboarding fonts, both as the approved design requires. Nothing is loaded from the internet at runtime.
- **The existing web unit tests are removed** (owner decision, 2026-11-26). Coverage for non-onboarding web pages returns in later work. Core, Postgres and end-to-end tests keep the sign-in and runtime proof.

## For the builders

Governing documents (all on main):
- the spec: `docs/specs/v2-first-agent-onboarding.md`
- the visual contract: `docs/specs/v2-first-agent-onboarding-visual-contract.md`
- the design reference: `docs/reference/onboarding/gantry-onboarding-v2.dc.html` (its SHA-256 is pinned in the spec)
- the decision: `docs/decisions/2027-onboarding-v2-fresh-rebuild.md`

Behaviour references only, never merged or transplanted:
- `archive/onboarding-v2-1-t1-2026-09`: browser boundary, compact setup and verification model, run and thread correlation, projection retry
- `backup/onboarding-ui-v2`: Slack validation errors (`d2a78845e`), discover and join (`c66ca52cd`), eligible approvers (`206fb8d87`), reminder (`9fc4e353f`), critical-error recovery (`68cab7282`)

The known bloat in both branches must not return:
- a repository facade that only forwards calls
- a 1,200-line route handler
- duplicated fetch code
- dead components and CSS
- a re-export of `sonner`
- root typography changes

### Done-when details

1. Reuse main's model credential facade, model catalog and preflight (`apps/core/src/adapters/llm/model-provider-preflight.ts`, `apps/core/src/application/model-credentials/model-credential-service.ts`) and main's Bedrock Runtime routing. Do not port the earlier Bedrock endpoint code.

   The initial save atomically creates:
   - the custom role, the Agent and the service-kind Person
   - the desired-state revision and the audit event
   - the app's single onboarding setup

   Rules:
   - `agentHarness` accepts only `auto`, `anthropic_sdk` and `deepagents`. Multi-mode providers need an explicit auth method.
   - Aliases stay locked until the configuration check passes.
   - A failed check keeps the prior healthy credential.
   - A policy-disabled browser credential write reports deployment-deferred.
   - Re-test the stuck-turn scenario from `backup/onboarding-ui-v2` `1cee4768c` against main's Bedrock path.

   Proof:
   - backend: `creates one setup atomically and replays an identical retry` (B3, Postgres integration), `accepts only supported harness values and compatible models` (B4, unit)
   - browser end-to-end: `apps/core/test/e2e/onboarding-step-one.postgres.e2e.test.ts` (W5). It submits the splash and Step 1 through the real screens, reloads, and resumes.
2. Today `ProviderConversationDiscoveryPort.discover` returns a whole array, with no cursor and no joined marker.

   B6 pins a paged discovery contract:
   - it takes `{ cursor?, limit }` and returns `{ items, nextCursor }`
   - each item carries a `joined` flag
   - B6 also updates the existing callers

   The Slack adapter:
   - fetches one Slack page per request
   - includes visible public channels the bot has not joined
   - adds `join(conversationId)` for public channels

   Errors and limits:
   - Token and scope failures map to typed codes: `SLACK_WRONG_TOKEN_TYPE`, `SLACK_MISSING_SCOPE`, `SLACK_TOKEN_REVOKED`, `SLACK_UNKNOWN_WORKSPACE`. Each has guidance text.
   - Empty discovery returns `CONVERSATION_DISCOVERY_EMPTY` and never completes the step.
   - A failed join leaves the step incomplete.
   - Private channels need an invite.
   - Only Slack can complete. Other providers are listed as setup-only.

   Proof:
   - B6 unit tests, with Slack faked at HTTP: one request fetches exactly one upstream page; joined and unjoined marking; join success and failure; each error code
   - browser end-to-end: `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` (W6)
3. Persist through Provider Account → Conversation → Conversation Installation, using main's approver binding.

   Member paging:
   - Today `listConversationMemberIds` returns the whole list, and Slack's implementation exhausts every page.
   - B8 pins a paged member contract, `{ cursor?, limit } → { members, nextCursor }`, and updates the existing callers.

   Approvers:
   - A DM counterpart becomes the approver automatically.
   - A group approver comes from discovered members, or from validated manual entry when member discovery is not available.

   Reply list:
   - It is the conversation's existing `senderPolicy` in `trigger` mode (decision 0090), written through the desired-state path with no new table.
   - The approver is always included. An empty list means everyone can trigger a reply.

   Switching conversations:
   - It disables only the installation onboarding created for the earlier choice, and removes it, with its reply list, from the runtime projection.
   - Installations that existed before onboarding are untouched.

   Proof:
   - B8: `requesting one member page fetches one upstream page` (unit), `switching conversation disables only the onboarding installation` (Postgres integration)
   - browser end-to-end: `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` (W7). It proves a non-listed member's message is saved but triggers no reply, and that the earlier conversation stops replying.
4. The server creates the challenge and stores only its hash.

   Showing the code:
   - The plaintext is returned in the creation response only.
   - Challenge creation carries an `Idempotency-Key` like every other mutation, and stores a secret-free receipt (challenge id and expiry, never the code). Retrying the same key returns that receipt with `CHALLENGE_ALREADY_ISSUED` and never replaces the active challenge.
   - "Show code again", or a reload after the code was lost, is a separate explicit reissue with its own key. It creates a fresh challenge and invalidates only unsatisfied earlier challenges for the setup.
   - A challenge already satisfied by the correct reply, but waiting on a runtime-update retry, is never invalidated by a reissue or a reload. A reload resumes it and offers the projection retry.
   - The employee, installation and earlier steps are never recreated.

   Readiness:
   - It needs the correlated inbound message from a reply-allowed person in the installed conversation and thread, plus the Agent's correlated outbound reply.
   - Correlation covers the account, conversation, canonical thread, code, inbound message, outbound message and run.

   Outbound run id (B10):
   - adds `runId` to `NewMessage`
   - sets it in `createConversationOutboundProjection` (`apps/core/src/app/bootstrap/conversation-outbound-projection.ts`) and in the streamed-reply construction in `apps/core/src/runtime/group-processing.ts`
   - persists it on the earliest insert
   - keeps existing metadata on upsert, with no extra UPDATE per reply

   Outcomes:
   - Typed: expiry, replay, mismatch, outbound-before-inbound, `RUNTIME_PROJECTION_FAILED`.
   - Transitions are monotonic, and projection retry keeps a satisfied challenge.

   Proof:
   - B10: `a real runtime reply carries its run id from the first insert` (integration through the runtime path)
   - B11: `correlates challenge reply and run before projection`, `preserves a satisfied challenge while projection retries`, including after a reload, `a reissued challenge invalidates the lost one without recreating setup`, `a repeated creation request cannot replace the active challenge` (Postgres integration)
   - browser end-to-end: `apps/core/test/e2e/onboarding-verification.postgres.e2e.test.ts` (W8)
5. One setup per app. The setup carries a `version` that every dependent change increments, plus explicit choice fingerprints and versioned references instead of loose progress JSON.

   Invalidation:
   - provider, auth mode, model or harness: invalidates validation and Steps 2–4
   - channel or account: invalidates conversation, approver and verification
   - conversation or approver: invalidates verification

   Version fence:
   - A verification records the setup version it was created under.
   - Completion and projection results are accepted only while that version is current. A verification started before an upstream change can never authorize Console handoff.

   Idempotency:
   - Every mutation carries an `Idempotency-Key`. It is stored in `onboarding_operations` with a request hash and a secret-free result.
   - A reused key with a changed payload returns `IDEMPOTENCY_CONFLICT`.
   - Navigation without changes performs no writes.

   Proof:
   - B3: `conflicts on a reused key with a changed payload`
   - B4: `invalidates only dependent onboarding progress`
   - B11: `a verification from an older setup version cannot complete`
   - resume after a reload, in W5 and W8's browser end-to-end tests
6. Every `/ui/api/onboarding/**` mutation uses main's browser trust boundary (`apps/core/src/control/server/browser-auth-boundary.ts`, `requireBrowserMutationSession`): canonical Origin, synchronizer CSRF, an administrator role, recent re-authentication. Responses are `no-store` and Bearer credentials are rejected.

   - Expired re-authentication never auto-replays a mutation.
   - OpenAPI documents every onboarding route with an `x-gantry-browser-auth` extension.
   - Responses, logs and audit metadata never contain secret values or raw upstream bodies.
   - The status endpoint reads one setup plus its referenced records.

   Proof: `apps/core/test/unit/control/server/browser-onboarding.test.ts` (B5), covering each trust control on every route stub, plus redaction assertions.
7. The splash and Steps 1–4 follow the visual contract.

   Design reference:
   - The checked-in design reference HTML depends on scripts and remote fonts and icons that are not in the repo, so it cannot render offline in CI. It is the human reference, not a pixel oracle.
   - The pixel proof uses reviewed baselines, as the spec allows ("the applicable reference or reviewed contract baseline").

   W4 adds a deterministic baseline harness:
   - Playwright in the existing `apps/core/test/e2e` browser lane
   - local fonts and icons, with network disabled
   - frozen animation frames and the named viewports
   - light and dark themes, saved and system reduced motion

   Each screen task commits that screen's baseline PNGs under `apps/web/visual-baselines/<screen>/`. The owner reviews them against the design reference in that screen's pull request, and later runs fail on any unexpected pixel.

   Styles and modules:
   - Onboarding fonts (packaged locally), assets and styles are scoped to onboarding.
   - Console typography and pages stay unchanged, and main's phone drawer keeps working.
   - Use main's UI primitives. Route and page modules stay under 300 lines. Fetch lives only in `apps/web/src/features/onboarding/api.ts`.

   Proof:
   - the visual acceptance cases in each screen's browser end-to-end file
   - `phone-console-navigation.postgres.e2e.test.ts` stays green
8. Dismissal is a per-browser preference, stored in the browser the same way as the existing theme and reduced-motion preferences (`apps/web/src/features/preferences/`). There is no table, column or API for it (owner decision, 2026-11-30).

   - The dismissal key is scoped to the app and setup, so a new setup shows the reminder again.
   - Storage reads and writes are wrapped so that unavailable browser storage simply shows the reminder.
   - The reminder disappears for everyone on completion, which comes from the server's status.
   - A status fetch failure shows retry and never counts as complete.
   - The brand mark and every other onboarding link stay gated until completion.

   Proof:
   - `apps/web/src/onboarding-step-one.test.ts`, for the Console-handoff gate (W8)
   - browser end-to-end: `apps/core/test/e2e/onboarding-console-reminder.postgres.e2e.test.ts` (W9). It proves that dismissing hides the reminder in that browser, that a second browser session still sees it, and that completion hides it everywhere.
9. One recovery screen shows Retry (re-render) and Reload, with no stack traces, secrets or raw upstream bodies. It is used both as the app-level error boundary and as the router's default error component, because TanStack Router catches route-render errors itself.

   Proof: browser end-to-end `apps/core/test/e2e/web-error-recovery.postgres.e2e.test.ts` (W3). It forces a render error inside a routed page.

### Shared seams and wiring

- **B1** pins the table names, domain types and repository ports.
- **B5** pins the whole onboarding API contract in `apps/core/src/control/server/routes/browser-onboarding-contract.ts`:
  - every request and response type for status, setup, model, workspace (discover, join, connect), assignment, members, and verification (create, get, project)
  - the error codes
  - the one `browser-route-dispatch.ts` entry
  - every route's stub file, returning `NOT_IMPLEMENTED`
  - every route's OpenAPI entry

  Later backend tasks replace only their own stub files. No task after B5 edits the dispatch line, the contract file or the OpenAPI module.
- **W4** pins the web side:
  - `api.ts`, with one client method per B5 contract endpoint
  - the step controller and the step registry, with placeholders for all four steps
  - the onboarding route and its single registration line in `apps/web/src/app/router.tsx` (after W3, which also edits that file)
  - the visual baseline harness

  The screen tasks own only their own step folders, baseline folders and end-to-end files, so W5–W8 can be built in parallel once their backend task merges.

### Web tests

- **W2** deletes every `apps/web/**/*.test.ts`, sets the `apps/web` test script to `vitest run --passWithNoTests`, and adds `npm run test:web` to the root `test` script, so CI and `forge close` run the retained web tests.
- **W5** adds `onboarding-model-setup.test.ts`.
- **W8** adds `onboarding-step-one.test.ts`.
- Visual acceptance needs a browser, so it runs as Playwright cases in the existing nightly `apps/core/test/e2e` lane, through each screen's end-to-end file.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing |
|---|---|---|---|---|---|---|---|
| B1 | Onboarding schema and ports | The one migration (`onboarding_setups` with `version`, `onboarding_operations`, `onboarding_verifications`, `messages.run_id`), the schema files and the domain ports | 5 | `apps/core/src/adapters/storage/postgres/schema/onboarding.ts`, `schema/messages.ts`, `schema/index.ts`, `schema/migrations/**`, `apps/core/src/domain/onboarding/**`, `apps/core/test/integration/onboarding-schema.postgres.integration.test.ts` | Constraints, unique active setup and challenge, latest-verification index | - | No |
| B2 | Onboarding repositories | Postgres implementations of B1's ports, with no facade; removes the unused reminder-dismissals table that B1 merged, through one follow-up migration | 5 | `apps/core/src/adapters/storage/postgres/repositories/onboarding/**` and their integration tests; the follow-up migration that only drops `onboarding_reminder_dismissals` (with its snapshot and journal entry); removing that table from `schema/onboarding.ts`, `apps/core/src/domain/onboarding/**` and `onboarding-schema.postgres.integration.test.ts`; the amendment line in `docs/decisions/2027-onboarding-v2-fresh-rebuild.md`; the matching one-line Non-goals amendment in `docs/specs/v2-first-agent-onboarding.md`, re-confirmed by the owner | Repository round-trips and version fencing; the migration chain applies cleanly and the table is gone | B1 | No |
| B3 | Atomic setup and idempotency | First save creating the Agent, Person, revision, audit and setup; operation replay and conflict | 1, 5 | `apps/core/src/application/onboarding/setup-*.ts`, `operations.ts`, tests | `creates one setup atomically and replays an identical retry`, `conflicts on a reused key with a changed payload` | B2 | No |
| B4 | Model choice and invalidation | Model validation through main's preflight; choice fingerprints; dependent invalidation | 1, 5 | `apps/core/src/application/onboarding/model-*.ts`, `invalidation.ts`, tests | `accepts only supported harness values and compatible models`, `invalidates only dependent onboarding progress` | B3 | No |
| B5 | Secure onboarding API and contract | The full API contract, the dispatch entry, every route stub, OpenAPI with browser auth, and live status, setup and model routes | 1, 6 | `apps/core/src/control/server/routes/browser-onboarding*.ts`, one entry in `browser-route-dispatch.ts`, `apps/core/src/control/server/openapi-onboarding-routes.ts`, `apps/core/test/unit/control/server/browser-onboarding.test.ts` | Trust-control and redaction unit tests across all routes | B4 | No |
| B6 | Slack paged discovery and join | Paged discovery contract and its callers, the joined marker, join, typed Slack errors | 2 | `apps/core/src/application/provider-conversations/provider-conversation-control-use-cases.ts`, `apps/core/src/channels/control-provider-catalog.ts`, `apps/core/src/channels/slack/setup-discovery.ts`, `apps/core/src/cli/slack-chat-discovery.ts`, `apps/core/src/cli/setup-add-conversation.ts`, `apps/core/src/control/server/routes/browser-channel-accounts.ts`, `apps/core/src/control/server/routes/provider-conversation-routes.ts`, `apps/core/test/unit/application/provider-conversation-control-use-cases.test.ts`, `apps/core/test/unit/channels/control-provider-catalog.test.ts`, `apps/core/test/unit/channels/slack-setup-discovery.test.ts`, `apps/core/test/unit/cli/setup-add-conversation.test.ts`, `apps/core/test/unit/control/provider-conversation-live-routes.test.ts`, `apps/core/test/unit/control/server/browser-channel-accounts.test.ts` | One-page fetch, joined marking, join, error codes | - | No |
| B7 | Workspace onboarding | Workspace orchestration and the workspace, discover and join routes | 2 | `apps/core/src/application/onboarding/workspace-*.ts`, `routes/browser-onboarding-workspace.ts`, tests | Workspace service unit tests | B5, B6 | No |
| B8 | Assignment and reply list | Paged member contract and its callers; installation; approver binding; trigger-only reply list; disabling on switch | 3 | `apps/core/src/application/provider-conversations/conversation-administration-service.ts` (member paging), `apps/core/src/channels/conversation-membership-validation.ts`, the existing member callers `apps/core/src/control/server/routes/browser-conversation-members.ts`, `apps/web/src/features/channel-accounts/channel-account-queries.ts` and `apps/web/src/features/agents/routes/agent-create-route.tsx`, `apps/core/src/application/onboarding/assignment-*.ts`, tests | `requesting one member page fetches one upstream page`, `switching conversation disables only the onboarding installation`, `the agent-create member picker still lists selectable members` (route boundary test) | B2 | No |
| B9 | Assignment routes | Assignment and members browser routes | 3 | `routes/browser-onboarding-assignment.ts`, `routes/browser-onboarding-members.ts`, tests | Route unit tests | B5, B8 | No |
| B10 | Run id on outbound messages | `NewMessage.runId` set by the outbound projection and streamed replies and kept on upsert | 4 | `apps/core/src/domain/types.ts` (`NewMessage`), `apps/core/src/app/bootstrap/conversation-outbound-projection.ts`, `apps/core/src/runtime/group-processing.ts`, `apps/core/src/application/messages/bot-message-persistence.ts`, `apps/core/src/adapters/storage/postgres/repositories/canonical-message-repository.postgres.ts`, tests | `a real runtime reply carries its run id from the first insert` | B1 | No |
| B11 | Verification and runtime update | Challenge with reissue; correlation; version fence; monotonic projection with retry; verification routes | 4, 5 | `apps/core/src/application/onboarding/verification-*.ts`, `projection-*.ts`, `routes/browser-onboarding-verification.ts`, tests | `correlates challenge reply and run before projection`, `preserves a satisfied challenge while projection retries`, `a reissued challenge invalidates the lost one without recreating setup`, `a verification from an older setup version cannot complete`, `a repeated creation request cannot replace the active challenge` | B5, B9, B10 | No |
| W2 | Onboarding layout and web test lane | Onboarding layout outside the Console; scoped styles; local fonts and icons; Sonner host; web test reset; root test runs web tests | 7 | `apps/web/src/app/router.tsx`, `apps/web/src/app/root-route.tsx`, `apps/web/src/features/onboarding/shell/**`, `apps/web/src/features/onboarding/onboarding.css`, `apps/web/public/onboarding/**`, `apps/web/package.json`, root `package.json` test script, `package-lock.json`, deleting `apps/web/**/*.test.ts` | Web test script passes with no tests; `phone-console-navigation` stays green | - | Yes |
| W3 | Web error recovery | Recovery screen used as the app error boundary and the router's default error component | 9 | `apps/web/src/app/error-recovery.tsx`, `apps/web/src/app/app.tsx`, the error-component wiring in `apps/web/src/app/router.tsx` and `apps/web/src/app/root-route.tsx`, `apps/core/test/e2e/web-error-recovery.postgres.e2e.test.ts` | Item 9 browser end-to-end, with the error thrown inside a routed page | W2 | Yes |
| W4 | Onboarding client, controller and baselines | `api.ts` for every contract endpoint; step controller and registry; onboarding route; visual baseline harness | 5, 7 | `apps/web/src/features/onboarding/api.ts`, `state.ts`, `route.tsx` and its registration line in `apps/web/src/app/router.tsx`, `steps/registry.ts`, `apps/core/test/e2e/support/onboarding-visual.ts` | Controller unit test inside `onboarding-model-setup.test.ts`, which W5 extends; harness self-check | B5, W2, W3 | Yes |
| W5 | Splash and step 1 | Splash and the identity and model step | 1, 7 | `apps/web/src/features/onboarding/splash/**`, `steps/model/**`, `apps/web/src/features/onboarding/onboarding-model-setup.test.ts`, `apps/web/visual-baselines/splash/**`, `apps/web/visual-baselines/model/**`, `apps/core/test/e2e/onboarding-step-one.postgres.e2e.test.ts` | Model-setup test; item 1 browser end-to-end with visual cases | W4 | Yes |
| W6 | Step 2 | Slack workspace step with error guidance, the unjoined marker and Join | 2, 7 | `apps/web/src/features/onboarding/steps/workspace/**`, `apps/web/visual-baselines/workspace/**`, `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` | Item 2 browser end-to-end with visual cases | W4, B7 | Yes |
| W7 | Step 3 | Conversation, approver and reply-list step with paged lists | 3, 7 | `apps/web/src/features/onboarding/steps/assignment/**`, `apps/web/visual-baselines/assignment/**`, `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` | Item 3 browser end-to-end with visual cases | W4, B9 | Yes |
| W8 | Step 4 and Console gate | Verification step with "show code again"; gated Console handoff | 4, 7 | `apps/web/src/features/onboarding/steps/verification/**`, `apps/web/src/app/routes/foundation-routes.tsx`, `apps/web/src/onboarding-step-one.test.ts`, `apps/web/visual-baselines/verification/**`, `apps/core/test/e2e/onboarding-verification.postgres.e2e.test.ts` | Console-handoff test; item 4 browser end-to-end with visual cases | W4, B11 | Yes |
| W9 | Console reminder | Dismissible Console reminder that resumes onboarding | 8 | `apps/web/src/features/onboarding/reminder/**`, the reminder mount point in `apps/web/src/app/app-shell.tsx`, `apps/core/test/e2e/onboarding-console-reminder.postgres.e2e.test.ts` | Item 8 browser end-to-end | W4 | Yes |

New moving parts: onboarding records (three tables and one nullable column, item 5); Sonner (item 7); locally packaged onboarding fonts (item 7).

## Notes

- Decided: Slack-only completion, a trigger-only reply list per decision 0090, and one onboarding migration owned by B1 (owner, 2026-11-26).
- Decided: reset the web unit tests to the onboarding tests the spec names, and run them in CI (owner, 2026-11-26).
- Decided: rebuild fresh on main; the two earlier branches are references only (owner, 2026-11-26).
- Decided: the design reference HTML is not self-contained, so pixel proof uses owner-reviewed baselines rendered offline, as the spec permits (coordinator, from the spec's acceptance criteria, 2026-11-30).
- Decided: keep ONBOARD-2 as one story; its parts still ship as separate small pull requests (owner, 2026-11-30).
- Decided: the Console reminder's dismissal is stored in the browser like other UI preferences, with no table or API; B12 is cut (owner, 2026-11-30).
- Decided: B1 merged with the reminder-dismissals table, before the switch to browser-stored dismissal landed. B2 removes it with one follow-up migration that only drops that table, and the fresh-rebuild decision is amended to allow exactly that second onboarding migration (owner, 2026-12-01).
