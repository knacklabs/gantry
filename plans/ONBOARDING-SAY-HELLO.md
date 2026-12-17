# Restore the Say Hello design

1 part · Risks: none · New moving parts: none

## What changes for you

- Step 4 looks and reads like the requested branch. The heading is "Ping" and the employee's name. The text under it is "Open the selected Slack conversation and send this exact message from the approver account. Gantry waits here until it lands." Then come the message box with a Copy button, the Gantry mark, a thin moving green bar and a status line with a check mark. (Source: owner request, 17 December 2026: "for this step 4 i want exact design, animations illustrations and copy from the onboarding-ui-v2 branch.")
- The Slack message and its code are ready as soon as step 4 opens, for example "@Alex are you there? · GANTRY-…". Copy it and send it in Slack. There is no button to create a code any more. (Source: owner request, 17 December 2026: "and it should already create a verification message and code like the reference bracnh")
- The status line shows "Waiting for your Slack message", then "Message received", then "Ready". Gantry finishes setup by itself after the reply, so the "Apply runtime update" button goes away. The bottom button reads "Open the console" and works only at "Ready".
- If the code expires or the message cannot be made, "Retry with a new challenge" makes a new message.
- A few things differ from the requested branch, because Gantry's checking works differently today and this story does not change it:
  - The code is longer (GANTRY- plus 32 letters and numbers), so the message can wrap onto two lines.
  - Gantry never saves the code. Reloading step 4 makes a new message, and the old one stops working. After the message has reached Gantry, a reload makes no new one.
  - The steps "Employee is responding" and "Reply is being delivered" do not show. Gantry cannot see those steps today.
  - If the last setup update fails after the reply, the status reads "The verification run failed" and a "Retry runtime update" button appears. The requested branch has no button for this case.
- The step list on the left and its small progress picture stay as they are today. They are shared by all four steps, and they already light up the same squares for step 4.

Design: docs/design/ONBOARDING-SAY-HELLO/ (e27ed65bcd8e6c5ade5233d734f97a9b56c8688e)

## Why

Step 4 today looks different from the requested design, and people must press a button to create a verification code.

## Done when

1. **Step 4 matches the requested branch's design, illustration, animation and copy in light and dark, on phone and desktop. With reduced motion on, nothing moves.**
2. **When step 4 opens, the Slack message with a fresh code is already shown and can be copied. If the code expires or the message cannot be made, "Retry with a new challenge" makes a new one.**
3. **After the message is sent in the Slack channel saved in step 3, the status moves from "Waiting for your Slack message" to "Message received" to "Ready" without any click. "Open the console" works only at "Ready". If the final setup update fails, "Retry runtime update" finishes it.**

## Risks

Risks: none

## For the builders

### Done-when details

**What is there today (found while planning).**

- Step 4 is `VerificationScreen` in `apps/web/src/features/onboarding/steps/verification/verification-screen.tsx`. It is registered for the `verification` and `complete` stages in `steps/registry.ts`. Its logic is in `use-verification.ts` and its styles in `verification.css`. It has its own footer: Back goes to `assignment`, and "Open Console" is an `<a href="/ui/">` only when `canOpenConsole(status)` (`verification-state.ts`) is true.
- The server API stays as it is:
  - `onboardingApi.createChallenge({ expectedVersion, reissue }, { idempotencyKey })` → `POST /ui/api/onboarding/challenge`. It returns the plain code `challenge` (`GANTRY-` + 32 upper-case hex) only in that response (`verification-store.postgres.ts:104`). Only its SHA-256 is stored.
  - `onboardingApi.verification()` → `GET /ui/api/onboarding/verification`. It correlates inbound evidence on every read. Its statuses are `pending | inbound_received | satisfied | completed | expired | invalidated`, plus `projectionStatus: pending | failed | applied`.
  - `onboardingApi.project({ expectedVersion, verificationId }, { idempotencyKey })` applies the runtime update.
- The server matches any inbound text in the saved conversation that contains `\bGANTRY-[A-F0-9]{32}\b` with the right hash (`verification-store.postgres.ts:385-390`). The sender must be on the channel's reply list (`allowsOnboardingVerificationReply`). Step 3 always adds the approver to that list (`channel-settings.ts:50`).
- The employee starts a turn when the text starts with its trigger. The default trigger is `@<agent name>`, matched as `^@Alex\b` ignoring case (`shared/trigger-pattern.ts`). The current e2e sends `@Alex <code>`.
- `create` with `reissue: true` invalidates every unsatisfied verification, `inbound_received` included (`verification-store.postgres.ts:84-103`). With `reissue: false`, a live `pending` or `inbound_received` one returns `CHALLENGE_ALREADY_ISSUED` with no code.
- The verified channel is `setup.conversationId`, the first saved channel, which step 3 marks "Say Hello channel" (`channel-settings-list.tsx:99`).
- **The reference branch** (`origin/feat/onboarding-ui-v2`):
  - `apps/web/src/features/onboarding/steps/say-hello-step.tsx`;
  - the `.onboarding-heading`, `.onboarding-card`, `.onboarding-hello`, `.onboarding-ping`, `.onboarding-status-check`, `.onboarding-sweep`, `.onboarding-actions`, `.onboarding-primary`, `.onboarding-secondary`, `.gantry-mark`, `.gantry-mark-hero`, `@keyframes onboarding-sweep` and `@keyframes onboarding-rise` rules in `apps/web/src/features/onboarding/onboarding.css`;
  - `GantryMark` in `apps/web/src/features/onboarding/components/onboarding-shell.tsx`;
  - the "Open the console" footer in `components/onboarding-footer.tsx`.
  - Read them with `git show origin/feat/onboarding-ui-v2:<path>`.
  - Its server stored the message in plain text as `@<slug> are you there? · <8-char nonce>`. This story does not port that.

1. Design, illustration, animation and copy.
   - **Layout and copy.** Follow `docs/design/ONBOARDING-SAY-HELLO/say-hello.html` and the reference files.
     - The step root has the v2 `onboarding-rise` entrance (0.42s, `--ease-gantry`).
     - Heading: `<h1>` `Ping ${status.agent?.name || 'your agent'}`, with the v2 body text word for word.
     - The card is `onboarding-card onboarding-hello`, padded 22px 18px, centred. Its rows, in order:
       - **Message row.** A dashed `--surface-muted` box. It holds the message in a `<code>` and the shared `CopyButton` (`ui/primitives/copy-button.tsx`, `label="Copy"`, `size="sm"`, `variant="outline"`). The `<code>` wraps with `overflow-wrap: anywhere` instead of v2's ellipsis (see Rulings).
       - **Mark.** The hero Gantry mark: a 3x3 grid of 13px cells with a 3px gap. Cells 3, 5 and 7 are `--ink`, cell 9 is the accent green, and the rest are `--surface-strong`.
       - **Bar.** The sweep: 230px by 3px on `--surface-strong`, with a 40% accent bar running `onboarding-sweep` over 1.9s, ease-in-out, forever. It shows in every state except "Ready".
       - **Status line.** `<p role="status" aria-live="polite">` holding the label. Before the label comes a 16px lucide `Check` in `--status-success`, for "Message received" and "Ready".
       - **Retry button.** In the v2 `onboarding-secondary` style.
       - **Inline error.** `<small role="alert">`.
     - The footer has a v2 secondary "Back" button and a v2 primary "Open the console" with a 15px `ChevronRight`. When `canOpenConsole(status)` is true it is an `<a href="/ui/">`; otherwise it is a disabled `<button>`.
     - Drop today's card icon, the `<h2>`, the "Expires at" line and the "The Console unlocks…" note.
   - **Colours and font.** Set these on the step root only:
     - the accent `#1c5c46` in light and `#5fae8c` in dark (`[data-theme='dark']`). The reference branch's `--status-attention` is this green, but onboarding's is amber on main.
     - `--font-mono: 'DM Mono', ui-monospace, monospace`, as the reference branch uses.
     - Every other token (`--surface`, `--border`, `--text`, `--ink` and so on) already has the same value on main and v2.
   - **Mark component.** Add a `GantryGridMark` with a `size` variant (`'hero'`, 13px cells) next to `GantryMark` in `apps/web/src/ui/compositions/gantry-logo.tsx`. Main's `GantryMark` is a one-colour mask of the brand mark and cannot draw the grid. Keep the grid's styles in the component (Tailwind classes), with the accent colour taken from a CSS variable the step sets. Leave `GantryMark` and its three callers unchanged.
   - **Reduced motion.** The existing rules at the end of `onboarding.css` already stop every animation inside `.onboarding` for both `prefers-reduced-motion: reduce` and `:root[data-motion='reduced']`. The sweep and the entrance need no rule of their own. Keep that coverage.
   - **Forge UI checks.**
     - Put a `/* forge-ui-ignore slow-motion: … */` comment on the 1.9s sweep, as main does for the rail pulse (`onboarding.css:191`).
     - Put a `/* forge-ui-ignore bold-text: … */` comment on the 700-weight heading.
     - All text stays 12px or larger (code 12.5px, body 14.5px, buttons 13px, Copy 12.8px).
     - Text meets WCAG AA in light and dark.
   - **Tests.** Rewrite, in `apps/core/test/e2e/onboarding-verification.postgres.e2e.test.ts`, "matches the verification contract in every viewport, theme and motion preference" as "matches the Say Hello design in every viewport, theme and motion preference":
     - Capture states `waiting`, `received`, `expired`, `runtime-failed` and `ready` across every viewport, theme and motion. Wait for the status text, not a heading: "Waiting for your Slack message", "Message received", "This challenge expired", "The verification run failed", "Ready".
     - Mask `.onboarding-ping code` (the code is random).
     - For each capture, before `assertOnboardingVisualBaseline` (its freeze adds `animation: none !important`, `onboarding-visual.ts:108-120`):
       - `expectReadableText` on the `role="status"` line;
       - no horizontal scroll;
       - motion `none`: `document.getAnimations()` holds a running animation named `onboarding-sweep` (except in `ready`, where the bar is gone);
       - motions `system` and `saved`: it holds none.
     - Re-record `apps/web/visual-baselines/verification/` with `GANTRY_UPDATE_ONBOARDING_BASELINES=1` on Linux x64, and check them by eye against the design. Delete the PNGs of states the case no longer captures (`code-lost-*`, `pending-*`, `inbound-*`, `satisfied-*`, `completed-*`). The new `ready-*` files replace the old ones.
     - Update "keeps verification controls visibly focused from the keyboard" to focus Copy, "Retry with a new challenge", Back and "Open the console". Re-record `keyboard-focus-*`.

2. The message is ready on arrival, can be copied, and can be made again.
   - **Message text.** `@${status.agent.name} are you there? · ${code}`, where `code` is the `challenge` returned by `createChallenge`. It is built in the browser. The plain code still lives only in the screen's React state, never in the query cache, storage or the URL (today's rule in `use-verification.ts:13`).
   - **Creating on arrival.** On mount, decide from a fresh `GET /verification` (the check query's first fetch), not from `status.verification`:
     - None, or `pending`, or `invalidated`: call `createChallenge({ reissue: true })` once. A `pending` one is reissued because its code was lost when the page was left.
     - `inbound_received`, `satisfied`, `completed` or `expired`: do not create. An `expired` one waits for the person to press "Retry with a new challenge".
     - If `status.verification` is null, there is nothing to check, so create at once.
     - Guard with a ref so React's double mount and refetches send one request per screen mount. Each new attempt gets a new idempotency key.
     - Remove the "Verification code created" toast.
   - **Retry with a new challenge.** It shows when the create request failed, when the status is `expired`, or when the screen's own verification turned `invalidated` (another tab made a newer one). It calls `createChallenge({ reissue: true })` with a new key. The inline error shows the `OnboardingApiError` message, or "Gantry could not prepare your Slack message. Retry with a new challenge." for a network failure.
   - **Labels before the message exists.** The box and the status line both read "Preparing your Slack message…", and there is no Copy button.
   - **Message row after a reload.** The box keeps the message this screen made, in every state, as the reference branch does. If the screen holds no message (a reload in `inbound_received` or later), the box is left out.
   - **Tests.** In `onboarding-verification.postgres.e2e.test.ts`, replace "shows expiry recovery without opening the Console or recreating the employee" and the lost-code part of the Console case with "prepares the Slack message on arrival, copies it and makes a fresh one when needed". Grant `clipboard-read` and `clipboard-write` to the context. Then:
     - Record `POST /ui/api/onboarding/challenge` requests. Open step 4. Exactly one is sent with no click. Its body has `reissue: true`, and its `challenge` matches `^GANTRY-[A-F0-9]{32}$`.
     - `.onboarding-ping code` reads exactly `@Alex are you there? · <challenge>`.
     - Press Copy. The button reads "Copied", and `navigator.clipboard.readText()` equals the message.
     - `expectNoPersistedPlaintext(page, challenge)`.
     - Reload. Exactly one more POST is sent with a different idempotency key and a different `challenge`. `GET /verification?verificationId=<first id>` is `invalidated`.
     - Lose the next arrival's response with `route.fetch()` then `route.abort('failed')`. The inline alert and "Retry with a new challenge" show. Unroute and press it. A new message shows, and `savedStatus().verification.id` is the newest one.
     - Move the clock past `expiresAt` (`vi.useFakeTimers({ toFake: ['Date'] })`, as today). The status reads "This challenge expired" and "Open the console" is disabled. Press "Retry with a new challenge". A new message shows with "Waiting for your Slack message", and `savedStatus().setup.id` is unchanged.
     - Restore real timers and reload. The retry above made a verification whose `createdAt` is in the future, and the correlate filter `gte(messages.createdAt, verification.createdAt)` would skip a real-time message. The reload sees `pending` and reissues at real time.
     - Send the current message through `runtimeProof` with the reply paused, and wait for `inbound_received`. Reload. No POST is sent, the status reads "Message received", and the message box is gone. Release the reply.

3. Status, finishing by itself, and the console.
   - **Status labels.** The label comes from one pure function in `verification-state.ts` that the screen calls. Its inputs are the latest check, `canOpenConsole(status)`, whether this screen holds a message, whether the last create failed, and whether the last runtime update request failed in the browser (a network error or an error answer, kept like today's `failedAction === 'project'`, `use-verification.ts:89`). Rows are checked from the top, and the first match wins. A failed create beats a `pending` check: if the create response was lost, the server holds a `pending` verification but the screen has no code, so it shows the error and "Retry with a new challenge", not an empty box under "Waiting for your Slack message".

     | Today's state | Status line | Check | Bar | Button |
     |---|---|---|---|---|
     | last create failed, and the check is none, `pending` or `invalidated` | "Preparing your Slack message…" | no | yes | "Retry with a new challenge" |
     | no message held yet, and the check is none, `pending` or `invalidated` | "Preparing your Slack message…" | no | yes | none |
     | `pending` with a message held | "Waiting for your Slack message" | no | yes | none |
     | `inbound_received` | "Message received" | yes | yes | none |
     | `satisfied`, update running or not started | "Message received" | yes | yes | none |
     | `satisfied` with `projectionStatus: failed`, or `satisfied` and the last update request failed in the browser | "The verification run failed" | no | yes | "Retry runtime update" |
     | `completed`, but `canOpenConsole` not yet true | "Message received" | yes | yes | none |
     | `canOpenConsole(status)` | "Ready" | yes | no | none |
     | `expired` | "This challenge expired" | no | yes | "Retry with a new challenge" |
     | the screen's own message `invalidated` | "A newer challenge replaced this one" | no | yes | "Retry with a new challenge" |

   - **Finishing by itself.** When the check reads `satisfied` with `projectionStatus: pending`, call `project()` once per verification ID, keeping today's per-verification idempotency key. Then `refresh()` the status, so `canOpenConsole` turns true. Keep today's `working` guard, so a poll cannot start a second update.
   - **Failed update.** On `projectionStatus: failed`, or when the update request fails in the browser before the server records anything (network error, aborted request, error answer), show the error inline and "Retry runtime update". The automatic call is still made only once per verification, so this button is the only way on. It calls `project()` again with the same key, as today, so a request that did reach the server is replayed, not run twice. For a network failure the inline error is "Gantry could not finish setup. Retry runtime update."
   - **Polling.** Keep polling the check every 2 seconds until `completed`, `expired` or `invalidated`. A failed check shows its message inline and keeps polling, so no extra button is needed (the reference branch keeps polling too).
   - **Channel.** The verification already uses `setup.conversationId`, the channel saved in step 3. Nothing changes here.
   - **Tests.** In `onboarding-verification.postgres.e2e.test.ts`, rewrite "opens the Console only after a Slack reply and runtime update, preserving lost-code and satisfied retry progress" as "finishes setup by itself after the Slack reply and opens the console only at Ready":
     - Keep its start: the browser-local reminder, Resume setup, Dismiss.
     - Open step 4 and read the message. "Open the console" is a disabled button.
     - The server does not add the approver to the reply list; the web form does (`channel-settings.ts:50`). So `createAssignedSetup` sends `replyAllowedExternalUserIds: [APPROVER, REPLIER]`, as the form would.
     - Send the exact message text from `APPROVER` (not `REPLIER`) in `CHANNEL` through `runtimeProof`, with the reply paused. The status reads "Message received" with no click.
     - Automatic projection starts the moment any open step 4 page sees `satisfied`, so each failure must be set up before step 4 opens. Pin this order on the one verification:
       1. Navigate the page away from step 4 (for example to `/ui/overview`), then release the reply and wait for `satisfied` through `GET /verification`.
       2. **Browser-side failure.** `page.route('**/ui/api/onboarding/verification/project', (route) => route.abort('failed'))`. Open step 4. The automatic request fails without reaching the server. The status reads "The verification run failed", the inline alert shows, "Retry runtime update" is enabled and "Open the console" stays disabled. `GET /verification` still reads `projectionStatus: pending`. Unroute.
       3. **Server-side failure.** Freeze `Date` and create the `.settings.yaml.<pid>.<now>.tmp` directory, as `failRuntimeProjection` does today. Press "Retry runtime update". The `POST /onboarding/verification/project` answers `RUNTIME_PROJECTION_FAILED`, the status still reads "The verification run failed", and the alert holds the server message. Both POSTs carry the same idempotency key.
       4. Unblock, restore real timers and press "Retry runtime update".
       - `failRuntimeProjection` changes from clicking Apply to step 3's setup. The visual matrix's `runtime-failed` capture sets up the block before opening step 4 and waits for the automatic POST.
     - The status reads "Ready". "Open the console" is a link to `/ui/`.
     - The reply in Slack contains "Verification answer". The sent outbound row has a `run_id`.
     - Opening the console shows no "Finish employee setup" reminder.
   - Update the `Say Hello` heading waits in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` (about lines 441 and 741) and in the verification file's helpers (about lines 273 and 414) to `Ping Alex`. The rail button `{ name: /Say Hello/ }` (about line 692) stays, because the rail is unchanged.

## Tasks

**T1 is done when**

- Step 4 shows the reference branch's heading, text, message box with Copy, Gantry mark, moving green bar and status line in every viewport and theme, and nothing moves with reduced motion.
- The message `@<name> are you there? · GANTRY-…` is made on arrival with no click and can be copied. A reload makes a fresh one, except after the message has reached Gantry. Expiry and failures offer "Retry with a new challenge".
- After the Slack reply, Gantry applies the runtime update by itself and shows "Ready", and only then does "Open the console" open the console. A failed update offers "Retry runtime update".

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Say Hello in the requested design | The step 4 screen rebuilt to the reference layout, copy and motion, with step-scoped accent and mono font. A `GantryGridMark` hero variant. The message built from today's code and created on arrival. "Retry with a new challenge" for expiry, a failed create and a newer challenge. The runtime update applied automatically once satisfied, with "Retry runtime update" on failure. A pure state-to-label function. The "Open the console" footer. Toast, card icon, expiry line and note removed. The verification baselines re-recorded. About 220 production lines and 250 changed test lines, excluding PNGs. | 1, 2, 3 | `apps/web/src/features/onboarding/steps/verification/*`, `apps/web/src/ui/compositions/gantry-logo.tsx`, `apps/web/visual-baselines/verification/*` | End-to-end "matches the Say Hello design in every viewport, theme and motion preference" (item 1) and the updated "keeps verification controls visibly focused from the keyboard" in `apps/core/test/e2e/onboarding-verification.postgres.e2e.test.ts`; end-to-end "prepares the Slack message on arrival, copies it and makes a fresh one when needed" (item 2) in the same file; end-to-end "finishes setup by itself after the Slack reply and opens the console only at Ready" (item 3) in the same file; heading waits updated in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` | | yes | |

New moving parts: none

## Notes

- **One part.** Everything changes the same three web files and one test file, and the server does not change. Splitting would only make two parts wait on each other.
- **Design rules.**
  - Follow `docs/design/ONBOARDING-SAY-HELLO/say-hello.html` and the reference files listed above. When they differ, the reference files win, except where a Ruling below says otherwise.
  - Build the mark as a reusable component with a variant. Do not copy the v2 shell export.
  - Run unslop and simplify on the changed UI before review. Do not let them change the reference design.
  - The pull request shows screenshots at 1440x900 and 375x812, in light and dark, of the "Waiting for your Slack message" and "Ready" states.
- **Proof.**
  - End-to-end tests run nightly. The named cases in `apps/core/test/e2e/` are the proof for review.
  - No Postgres integration test is added, because storage does not change.
  - The state-to-label function is covered by the three end-to-end cases. A unit test would replay the same table.
- Ruling: no server change. The browser builds `@<name> are you there? · <code>` from today's `GANTRY-` code. The server already finds the code anywhere in the text, and today's rule that the plain code is never saved stays true. The reference branch saved the message in plain text with an 8-character code; porting that would weaken that rule and need a migration.
- Ruling: the name in the message is the employee's name exactly as saved (`@Alex`, `@Donna Smith`), not the reference branch's lower-case, dash-joined handle. The default trigger is `^@<name>\b`, ignoring case, so `@donna-smith` would not start a turn for a two-word name.
- Ruling: the message wraps inside its box instead of being cut with an ellipsis. Today's code is 39 characters, and the whole message is too wide for the 430px box. A cut-off message cannot be checked by eye before sending.
- Ruling: arriving at step 4 reissues the code when the latest one is `pending`. The plain code exists only in the screen that made it, so a reload cannot show the old one again. It never reissues after `inbound_received`, because a reissue would cancel a message Gantry has already seen. The gap between the fresh read and the new code is under a second; if a message lands in it, the person sees a new message and sends again.
- Ruling: the runtime update runs by itself once the reply is seen. The reference branch has no Apply button, and "Ready" there means setup is finished. The same endpoint, key and checks are used as today.
- Ruling: "Employee is responding" and "Reply is being delivered" are not shown, because today's server does not report those steps. Adding them would need new server states. "Message received" covers the time until "Ready".
- Ruling: a failed runtime update shows the reference label "The verification run failed" with today's "Retry runtime update" button. The reference button, "Retry with a new challenge", cannot fix this case: the server returns `CHALLENGE_ALREADY_ISSUED` once the reply is seen.
- Ruling: "A newer challenge replaced this one" also offers "Retry with a new challenge". On the reference branch it had no button, which would leave a second tab stuck.
- Ruling: the footer reads "Open the console", as on the reference branch. Tests use the new name.
- Ruling: the accent green and DM Mono are set on the step 4 root only. Main's onboarding uses an amber `--status-attention`, which would change the reference look. Changing the global token would recolour other onboarding screens the owner did not ask about.
- Ruling: the rail illustrations are out of scope. The rail is shared by all four steps, and main already draws the same 3x3 picture with theme colours and lights the same squares for step 4. The reference SVGs use fixed dark-theme greys (`#3b3833`), and swapping them in would change steps 1 to 3 and every screen's baselines. Reduced motion is already handled for the whole onboarding page, so the `-reduced` SVG is not needed. The rail's step 4 caption also stays as it is.
- Ruling: the body text keeps the reference words "the selected Slack conversation", although step 3 can now save several channels. The owner asked for exact copy, and the first saved channel (marked "Say Hello channel" in step 3) is the one checked, as today.
