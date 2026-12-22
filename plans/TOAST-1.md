# Action results show as toasts at bottom right, and sign-in trouble shows as a note in the sidebar

4 parts · Risks: none · New moving parts: a small sign-in state store in the browser

## What changes for you

- Every message that reports the result of an action becomes a short toast at bottom right, with an icon for its kind (done, problem, info, offline, signed out), and the matching page banner goes away.
- When the session ends or is about to end, a note with a sign-in icon and a Sign in again button appears in the left sidebar, instead of a page redirect or a corner banner. Sign in again opens sign-in in a new tab, so the page and any unsaved edits stay; the note clears when you come back signed in.
- After you replace a tool server, the Disable old source button moves into the done toast as an action. It opens the same confirmation before anything is disabled.
- When an action fails because there is no network, or because the user is signed out, one toast says so, and the page-wide offline banner goes away.
- Errors on form fields, errors inside a dialog the user still has open, and pages that cannot load keep their message on the page.

Design: none (no new screens; the owner described each flow change himself, see the Ruling in Notes: result banners become toasts, signed-out recovery is a sidebar note (expanded, collapsed and phone menu) whose Sign in again opens a new tab instead of redirecting, and Disable old source moves into the replace toast. Each follows the flow the owner described and reuses sonner already installed, lucide icons, the sidebar and the shared confirmation dialog, in the Roster, Tools and Onboarding design language)

## Why

Action results appear as banners at different places on each page, some actions succeed or fail with no message at all, and when a session expires the page jumps to sign-in and unsaved edits are lost.

## Done when

1. **Deleting, connecting, attaching, detaching, saving or dismissing anywhere in the Console shows one short toast at bottom right with a fitting icon, and no result banner shows on the page.**
2. **When the session has ended or ends within a few minutes, the sidebar shows a sign-in note with an icon and a Sign in again button, in the expanded sidebar, the collapsed sidebar and the phone menu.**
3. **An action tried while offline or signed out shows one toast that explains what happened and what to do, and stays on the page without redirecting.**
4. **Field errors, errors in open dialogs and page load errors still show where they are today.**

## Risks

Risks: none

## For the builders

### Done-when details

All web paths are under `apps/web/src/`. All test paths are under `apps/core/test/`.

**What is there today (found while planning).**

- **Toasts.**
  - `sonner` 2.0.8 is installed (`apps/web/package.json`) and re-exported from `ui/primitives/toast.ts`.
  - The only `Toaster` is `NotificationHost` in `features/onboarding/shell/notification-host.tsx`. It sits at bottom right, has a close button and takes the onboarding class. `app/root-route.tsx:94` mounts it for every screen.
  - 8 files call `toast` today:
    - Console: `app/app-shell.tsx:274` (full screen), `features/agents/components/agent-persona-editor.tsx:77`, `features/agents/detail/agent-delete-dialog.tsx:40,54` (uses `toast.warning`), `features/archives/archive-details.tsx:40,47` (uses `toast.warning`).
    - Onboarding: `features/onboarding/errors.ts`, `features/onboarding/steps/workspace/use-workspace.ts`, `features/onboarding/steps/assignment/assignment-step.tsx`, `features/onboarding/steps/model/use-model-setup.ts`.
  - No toast has an icon. Sonner renders toasts in a region named "Notifications" (`containerAriaLabel`), with `aria-live="polite"`. A toast has no `status` or `alert` role. Each toast is an `li[data-sonner-toast]` with `data-type` (success, error, info, warning). The `Toaster` takes an `icons` prop, and a toast takes an `icon` option.
  - lucide-react 0.468.0 has `CircleCheck`, `CircleAlert`, `Info`, `TriangleAlert`, `WifiOff` and `LogIn`.
- **Signed out.**
  - `lib/auth/browser-auth.ts:39-55` `browserFetch` runs `window.location.assign(expiredSessionPath(mode))` on any 401 with code `UNAUTHORIZED`. Reads answer that way when the session is gone: for example `browser-mcp-servers.ts:81` in `apps/core/src/control/server/routes/`.
  - **Actions do not get a 401.** Every browser change goes through `requireBrowserMutationSession` (`apps/core/src/control/server/routes/browser-auth.ts:152-176`, used in 11 route files). With no session it answers **403 `FORBIDDEN`**, "This request could not be verified. Reload the page, then try again." That is the same answer as a bad CSRF token or origin. So today a signed-out action shows a vague error, and only the next read jumps to sign-in.
  - `GET /ui/api/auth/session` answers 401 `{ mode }` with no session, and 200 with `absoluteExpiresAt` when there is one (`browser-auth.ts:1266-1282`).
  - `app/root-route.tsx:98-160` `beforeLoad` checks the session on each load and navigation, and redirects when there is none. **This redirect stays.**
  - `app/root-route.tsx:40-62` shows an "expires soon" corner banner. It reads `absoluteExpiresAt` once at render and has no timer, so it almost never shows. Its links are `/ui/auth/local/reauthorize` (local) and `/ui/auth/reauthenticate` (hosted).
  - `app/root-route.tsx:64-68` shows an sr-only "Signed in again" status when the URL has `?reauthenticated`.
  - `lib/auth/local-session-renewal.ts` renews a local session on activity. It does not change `absoluteExpiresAt`.
  - Onboarding calls `browserFetch` through `features/onboarding/api.ts`. It reads the 403 itself and shows its own "sign in again" alert, with a link that opens in a new window (`local-session-renewal.postgres.e2e.test.ts`). **Onboarding stays as it is.**
- **Offline.**
  - `lib/query/query-client.ts` uses the default `networkMode` (`online`). A mutation started while offline pauses with no message.
  - `app/app-shell.tsx:106-125` tracks `navigator.onLine` and shows a page banner at `:232-239`. The same `online` value also feeds the runtime state at `:110-115`. That use stays.
  - Four Console files check `navigator.onLine` themselves: `features/agents/agents-queries.ts:135`, `features/agents/components/agent-persona-editor.tsx:83`, `features/operations/routes/skills-admin-dialogs.tsx:174` and `features/operations/routes/skill-install-attachments.tsx:113`. Onboarding has its own check in `use-workspace.ts:24`, which stays.
- **Many actions call `browserFetch` directly.** They do not go through `useMutation`, so a query-client `MutationCache` would not see them. Examples: `mcp-server-detail.tsx` `request()`, `mcp-server-overview.tsx`, `mcp-connection-receipt.tsx`, `mcp-agent-attachments-dialog.tsx`, `provider-dialogs.tsx` and `use-authentication-access-actions.ts`. Only 5 Console files use `useMutation` for changes.
- **`provider-dialogs.tsx` never catches a network failure.** The four requests at `:186`, `:220`, `:249` and `:275` set `saving` and have no `try`/`finally`. One failed fetch leaves the dialog stuck on "Saving".
- **ConnectionGate.** `ui/compositions/connection-gate.tsx` draws its own bottom-right `Alert` popup, "Connect Gantry to continue". Its 11 chat callers call `requestConnection(action)`: `chat-composer.tsx` (2), `chat-inspector.tsx` (2), `content-interaction-renderer.tsx` (1), `interaction-renderer.tsx` (5) and `chat-route.tsx:51` "New chat". `ui/lab/foundation-lab.tsx` is a twelfth caller. The e2e test `connection-popup-position.postgres.e2e.test.ts` clicks a "Run checks" button on `/ui/diagnostics`, which no longer exists in the source, so that test is stale.
- **Result banners that become toasts.**
  - MCP:
    - `features/operations/routes/mcp-connection-receipt.tsx` is the connect, replace, delete and disable-old receipt rendered by `mcp-servers-route.tsx:66-80`. It takes focus (`:37-40`) and holds the "Disable old source" button with its own confirm dialog.
    - `mcp-server-detail.tsx:73,131,145-158,290` shows notices for detach and attach.
    - `mcp-server-overview.tsx:61` `onNotice` shows them for test, disable and reconnect.
    - `mcp-allowed-tools-editor.tsx:115-170` shows "Allowed tools saved".
    - `mcp-agent-attachments-dialog.tsx:214-224` shows a "confirmed" footer status and keeps the dialog open.
  - Waiting on you: `features/operations/routes/interactions-route.tsx:150-170` shows "Your answer was saved." and both errors on the page when the drawer is closed. `:190-192` is an sr-only "Item dismissed."
  - Skills: one attachment save shows up to three receipts: `skill-attachments-dialog.tsx:227` (in the dialog), `skills-route.tsx:111-122` (page banner) and `skill-detail-dialog.tsx:174-183` (detail banner). `skill-install-attachments.tsx:139-141` shows "Attachments checked. You can close this step."
  - `provider-dialogs.tsx:236,418-424` shows the verify notice.
  - Authentication & Access: `features/auth/authentication-access-route.tsx:47,122-125,206-214` shows a receipt that takes focus, plus a page error. Both are fed by `features/auth/use-authentication-access-actions.ts`, including the `REAUTHENTICATION_REQUIRED` case behind the "Sign in again" button at `:215-223`.
  - `features/agents/components/custom-roles-table.tsx:40-54`: a role delete that fails shows nothing.
- **Actions that succeed with no message today:**
  - provider save, disable and remove (`provider-dialogs.tsx`);
  - employee name and model save (`features/agents/components/agent-settings.tsx:28`);
  - role save (`role-editor-dialog.tsx:49`);
  - role assign (`features/agents/detail/agent-role-assignment.tsx:108`);
  - role delete (`custom-roles-table.tsx`);
  - setup save (`features/agents/components/agent-setup-manager.tsx:90`);
  - employee enable and disable (`features/agents/routes/agent-detail-route.tsx:50`).
- **Messages that stay where they are:**
  - field and form errors: `agent-create-route.tsx`, `agent-role-selector.tsx:160`, `agent-conversation-picker.tsx:78`, `ui/compositions/person-picker.tsx`, `slack-setup/slack-app-setup.tsx:42` (also in SLACK-CREATE-GUIDE-1's Scope), and the skill ZIP checks in `skills-admin-dialogs.tsx`;
  - errors inside a dialog that is still open, including the Waiting on you answer error while its drawer is open, and the busy-employee alert in `agent-delete-dialog.tsx`;
  - page load states: `PageState`, `AgentDetailReadState` and route error states with Retry;
  - the persona editor's 409 conflict with Reload latest;
  - guidance panels, the public sign-in pages and onboarding;
  - chat content such as `ResultReceipt` in `interaction-renderer.tsx`, which is a message body, not an action result;
  - the "Finish employee setup" reminder (`features/onboarding/reminder/console-onboarding-reminder.tsx`). See the Ruling in Notes.

**Shared pieces (T1 pins them; T2, T3 and T4 use them).**

- **`ui/compositions/notify.tsx`** is the one way the Console raises a toast. It exports:
  - `notify.success`, `notify.error`, `notify.info` and `notify.warning`, each `(title, { description?, action? })`. A toast has a short title and at most one short description line.
  - `notify.failed(error, title, description?)`. It does nothing when `isReportedRequestError(error)` is true, because that toast has already shown. Otherwise it raises `notify.error`.
  - `notifyConnection(kind)` with kinds `offline`, `action-offline` and `unreachable`, under the fixed id `connection`, with the `WifiOff` icon.
  - `notifySignedOut()` under the fixed id `signed-out`, with the `LogIn` icon and a "Sign in" action that opens `expiredSessionPath(mode)` in a new tab (`window.open(..., '_blank', 'noopener')`).
  - `useConnectionToasts()`, which `AppShell` calls once (see item 3). Besides the offline toasts, it watches the store: when `signedOut` turns from true to false, it dismisses `signed-out` and raises "Signed in again" under the fixed id `signed-in`.
  - Durations: success, info and warning use sonner's default. Errors stay 8 seconds. The offline toast stays while offline. The signed-out toast stays 10 seconds, because the sidebar note stays after it.
- **`ui/compositions/notification-host.tsx`** replaces `features/onboarding/shell/notification-host.tsx`, which is deleted. It keeps the bottom-right position, the close button, the theme, the surface colours and the `onboarding` class. It adds `icons`: success `CircleCheck`, error `CircleAlert`, info `Info`, warning `TriangleAlert`. Icons are `aria-hidden` and take the matching status colour through `toastOptions.classNames`, so no part needs `styles.css` for toasts.
- **`lib/auth/session-store.ts`** is a small `useSyncExternalStore` store with `{ mode, absoluteExpiresAt, signedOut, endsSoon }`. It imports nothing from `ui/`. It exports:
  - `rememberSession({ mode, absoluteExpiresAt })`, which sets both and clears `signedOut`;
  - `markSignedOut()`;
  - `getSessionState()` and `useSessionState()`;
  - `expiredSessionPath(mode)`, moved here from `browser-auth.ts`;
  - `sessionRenewalPath(mode)`, which returns `/ui/auth/local/reauthorize` for local and `/ui/auth/reauthenticate` for hosted. These are the two links taken from the deleted banner.
  - `useConsoleSessionHandling()`. `AppShell` calls it once. It does three things:
    - **Handling.** While it is mounted, `browserFetch` handles a lost session in place. With no Console shell mounted (onboarding, public pages), `browserFetch` behaves exactly as today.
    - **Timers.** One `setTimeout` sets `endsSoon` at `absoluteExpiresAt` minus 5 minutes. One sets `signedOut` at `absoluteExpiresAt`. Both are clamped to the largest `setTimeout` delay and reset when the expiry changes.
    - **Session check on return.** On window `focus` or `visibilitychange` to visible, it checks `GET /ui/api/auth/session` with plain `fetch`. It checks every time while `signedOut` or `endsSoon` is set, and otherwise at most once a minute. It keeps one check in flight at a time. A 401 calls `markSignedOut()`. A 200 calls `rememberSession` with the new `absoluteExpiresAt`. This check is what catches a session that ended from inactivity: `local-session-renewal.postgres.e2e.test.ts` shows an idle end separate from `absoluteExpiresAt`, and the renewal heartbeat ignores its own result.

  `rememberSession` replaces `rememberBrowserAuthenticationMode`, and `browser-auth.ts` reads the mode from the store. `BrowserAuthenticationMode` stays in `browser-auth.ts`, and the store imports it as a type only. Imports run one way: `browser-auth.ts`, then `notify.tsx`, then `session-store.ts`.
- **`lib/auth/browser-auth.ts`** adds:
  - `OfflineError extends TypeError`, so existing `instanceof TypeError` checks keep working;
  - `SignedOutError`;
  - `isReportedRequestError(error)`;
  - an optional third argument, `browserFetch(input, init, { reportNetworkFailure: false })`. It skips the connection toast for that one request and still throws `OfflineError`. Only a caller that rechecks the result itself uses it: T3's attachments dialog.
- **Test helper `harness/console-toasts.ts`.** `toastRegion(page)` is `page.getByRole('region', { name: /^Notifications/ })`. `waitForToast(page, text, kind?)` finds the `li[data-sonner-toast]` with that text and, when a kind is given, checks its `data-type` and its lucide icon class (`lucide-circle-check`, `lucide-circle-alert`, `lucide-info`, `lucide-wifi-off` or `lucide-log-in`). Every part asserts toasts through this helper. A toast is portalled outside `main` and outside any dialog, so "no banner on the page" is checked by looking for the same text inside `getByRole('main')`.

**Message wording.** Short, plain, past tense for done. The names come from the item.

| Action | Toast (title, then description) | Kind |
|---|---|---|
| MCP connect | "`<name>` connected" | success |
| MCP replace | "Replacement connected", "`<old>` still works until you disable it.", action "Disable old source" | success |
| Disable old source (from that action) | "`<old>` disabled" | success |
| MCP delete | "`<name>` deleted" | success |
| MCP attach, from the server page or from the picker after Connect server (also after a recheck) | "Added to N employees", "They can use it from their next run." | success |
| MCP detach | "Removed from `<employee>`" | success |
| MCP test | "Test passed", then the server's plain message if it sent one | success |
| MCP disable, reconnect | "`<name>` disabled", "`<name>` reconnected" | success |
| Allowed tools save | "Allowed tools saved", "Employees get them on their next run." | success |
| Answer a question | "Answer saved" | success |
| Dismiss a stuck item | "Item dismissed" | success |
| Answer or dismiss fails with the drawer closed | "Answer not saved", "The list was refreshed. Check it and try again." / "Couldn't dismiss this item", "Reload and try again." | error |
| Skill attachments save | "Skill attachments saved", "Employees get the change on their next run." (one toast per save) | success |
| Provider save, disable, remove | "`<provider>` saved", "`<provider>` disabled", "`<provider>` removed" | success |
| Provider verify | "Check finished", then the server's message | info |
| Role save, assign, delete | "`<role>` saved", "Role updated", "`<role>` deleted" | success |
| Role delete fails | "Couldn't delete `<role>`", "Try again." | error |
| Employee settings, setup | "Settings saved", "Setup saved" | success |
| Employee enable, disable | "`<name>` enabled", "`<name>` disabled" | success |
| Authentication & Access receipts | Today's receipt cut to its first short clause, for example "Invitation created" | success |
| Authentication & Access errors | Today's error text; `REAUTHENTICATION_REQUIRED` adds action "Sign in again" to `/ui/auth/reauthenticate` | error |
| Goes offline | "You're offline", "Changes won't save until you reconnect." | offline |
| Action while offline | "You're offline", "Your change wasn't saved." | offline |
| Action, server unreachable | "Can't reach Gantry", "Your change wasn't saved. Try again." | offline |
| Back online | "Back online" | success |
| Action while signed out | "You're signed out", "Sign in again to save your change.", action "Sign in" | signed out |
| Signed in again | "Signed in again" | success |
| ConnectionGate | "Not connected to Gantry", "`<action>` wasn't sent. Your draft is kept." | info |

**Focus.** A toast never takes focus. Sonner's Alt+T shortcut reaches the region. When a dialog closes after a successful action, focus returns to the control that opened it, which is Radix's default. When that control is gone, for example a deleted tool server, focus moves to the page's main action. On the tool servers page that is the "Connect MCP server" button.

1. **Action results are toasts (T1 for the shared pieces and ConnectionGate, T3 for the MCP pages, T4 for the rest).**
   - **ConnectionGate (T1).** `ConnectionGateProvider` keeps `requestConnection(action)`. It calls `notify.info` with the ConnectionGate wording above and draws nothing itself, so the 12 callers do not change.
   - **The full-screen error in `app-shell.tsx` (T1)** moves to `notify.error`.
   - **MCP pages (T3).**
     - `mcp-servers-route.tsx` raises the connect, replace and delete toasts and drops the receipt.
     - `mcp-connection-receipt.tsx` is deleted. Its disable request moves to the new `mcp-disable-old-source.tsx`. That file renders the shared `ui/compositions/confirm-dialog.tsx` ("Disable `<old>`?", confirm "Disable server"), and the route owns its open state. The replace toast's "Disable old source" action opens it. An error from the disable request stays inside this open dialog. On close, focus goes to the "Connect MCP server" button.
     - `mcp-server-detail.tsx` drops `notice` and the `feedback` notice half, and raises the detach toast. Its `onAttached` only refreshes; the attach toast is raised by the attachments dialog (below). Its own "could not reach Gantry" catch goes away, because `browserFetch` reports that now. Server refusals still show inline in the open detail dialog.
     - `mcp-server-overview.tsx` drops the `onNotice` prop and raises its toasts itself.
     - In `mcp-allowed-tools-editor.tsx`, the `notice` state becomes a toast.
     - **`mcp-agent-attachments-dialog.tsx` raises the one "Added to N employees" toast itself**, whenever an attach succeeds, before it calls `onAttached(count)` and closes. It is the one picker used by both callers: the server page (`mcp-server-detail.tsx`) and the picker that opens after Connect server (`mcp-connect-server-dialog.tsx:129-135`, whose `onAttached` only refreshes the list). So both journeys show the same toast, and `mcp-connect-server-dialog.tsx` does not change. The "confirmed" state (all selected employees attached after a recheck) takes the same success path: one toast, and the dialog closes. The `retry` and `check` errors stay in the open dialog.
     - **A lost attach response is handled by the dialog, with no global toast.** The attach `PUT` passes `browserFetch(..., { reportNetworkFailure: false })` (T1's option), because the dialog already rechecks the server list after a lost response. If the recheck confirms the attach, the owner sees only "Added to N employees". If the recheck also fails, the dialog shows its own "Attachment status could not be checked" error in the open dialog (item 4). A connect journey that attaches employees shows "Added to N employees", then "`<name>` connected" when the picker closes; these are two separate actions.
   - **Everything else (T4).**
     - `interactions-route.tsx`: answer and dismiss success are toasts. The answer and dismiss errors are toasts only when the drawer is closed. While the drawer is open, they stay in the drawer as today. The sr-only "Item dismissed." goes.
     - Skills: `skill-attachments-dialog.tsx` raises the one "Skill attachments saved" toast where the save succeeds. Its inline status goes, the receipt in `skills-route.tsx` goes, and so does the `receipt` prop in `skill-detail-dialog.tsx`. In `skill-install-attachments.tsx`, "Attachments checked" becomes the same toast and the step closes.
     - `provider-dialogs.tsx`: each of the four requests gets `try`/`finally` around `setSaving`. Save, disable and remove raise toasts. The verify notice becomes the info toast. Errors stay inline while the dialog is open.
     - `authentication-access-route.tsx` and `use-authentication-access-actions.ts`: receipts and page errors become toasts, so `receipt`, `receiptRef`, the focus call and the page `error` paragraph go. `REAUTHENTICATION_REQUIRED` becomes an error toast with the "Sign in again" action, and the page button goes. The `?configuration-test-failed` message becomes an error toast. The configuration and authorization panels stay.
     - `custom-roles-table.tsx` (delete success and failure), `role-editor-dialog.tsx`, `agent-role-assignment.tsx`, `agent-settings.tsx`, `agent-setup-manager.tsx` and `agent-detail-route.tsx` raise their done toasts. Their inline errors use `notify.failed` or skip `isReportedRequestError` errors, so a lost connection or session shows only the shared toast.
     - `agents-queries.ts` drops its `navigator.onLine` check, its "Could not reach Gantry" catch and its 401 branch, because `browserFetch` reports those now. The 409, 413 and other answers stay.
     - `agent-persona-editor.tsx` drops its `navigator.onLine` check in reload and uses `notify.success`. Its 409 conflict with Reload latest stays.
     - `skills-admin-dialogs.tsx` and `skill-install-attachments.tsx` drop their `navigator.onLine` checks and skip reported errors. Their other inline messages stay.
   - **Proof.**
     - **T4.** End-to-end test "shows one short toast with a fitting icon after Console actions and no result banner on the page", in the new `e2e/console-toasts.postgres.e2e.test.ts` (signed-in Console harness `harness/signed-in-console.ts`; seed a question as `console-activity.postgres.e2e.test.ts` does, and a stuck item through `OwnerAttentionService.record` as `console-waiting-on-you.postgres.e2e.test.ts` does).
       - On Waiting on you, answer a question: an "Answer saved" success toast with the check icon, the drawer closes, and `main` has no "Answer saved" text. After reload, the question is gone.
       - Dismiss a stuck item: an "Item dismissed" toast. After reload, the item is gone.
       - Save a model provider credential: a "`<provider>` saved" toast, and the dialog closes.
       - Save the employee's settings with a new name: a "Settings saved" toast. After reload, the new name shows.
       - Delete a custom role that a second page already deleted: a "Couldn't delete `<role>`" error toast with the alert icon. The real server refuses the stale delete.
       - Each step shows exactly one toast.
     - **T3.** The MCP journeys already have end-to-end tests. T3 changes their banner checks to the toast helper and adds the no-banner and focus checks:
       - `e2e/console-mcp-delete.postgres.e2e.test.ts:217-220`: the "ledger-tools deleted" success toast with the check icon, no such text in `main`, and focus on "Connect MCP server".
       - `e2e/console-mcp-connect.postgres.e2e.test.ts:343-347` (the picker after Connect server): in the `lost` scenario (`route.abort('failed')` on the attach `PUT`), exactly one "Added to 1 employee" success toast shows, no "Can't reach Gantry" toast shows, and the picker closes. The `retry` check at `:347` stays. The `attach` scenario also shows the "Added to 1 employee" toast.
       - `e2e/console-mcp-connect.postgres.e2e.test.ts:356-363`: the "`<name>` connected" toast. The focus poll now expects "Connect MCP server", not the receipt.
       - `e2e/console-mcp-allowed-tools.postgres.e2e.test.ts:197` and `:353`: the "Allowed tools saved" toast. The old check looked for a status inside the `detail` dialog, which a portalled toast is not.
       - `e2e/console-mcp-browse.postgres.e2e.test.ts:198`: the "Replacement connected" toast. Then click its "Disable old source" action, confirm in the dialog, and check that the "`<old>` disabled" toast shows and that the old server shows Disabled after reload.
     - **T1.** End-to-end test "shows a not-connected toast at bottom right when a chat action needs a live Gantry connection", in the new `e2e/console-connection-toasts.postgres.e2e.test.ts`. On `/ui/chat`, click "New chat". Check that one info toast "Not connected to Gantry" with the info icon shows inside the bottom-right 24 px of the window, on a desktop width (1440) and a phone width (375), and that the page height does not change. This replaces `e2e/connection-popup-position.postgres.e2e.test.ts`, which is deleted.

2. **Sidebar sign-in note (T2).**
   - **`app/session-note.tsx`** (new) exports `SessionNote({ collapsed })`. `AppNavigation` (`app/app-navigation.tsx`) renders it between the main menu `nav` and the Account `nav` (`:165`). The phone drawer already renders `AppNavigation` (`app-shell.tsx:205`), so T2 never touches `app-shell.tsx`.
   - **`SessionNote` only reads the store.** It has no timers, listeners or toasts. While the phone drawer is open, two copies are mounted. The timers, the session check and the "Signed in again" toast live once in T1's `useConsoleSessionHandling` and `useConnectionToasts`, so nothing runs twice.
   - **States**, read from `useSessionState()`:
     - **Signed out** (`signedOut`). The note has the `LogIn` icon, "You're signed out", one line "Sign in to keep working. This page stays open." and a "Sign in again" link to `expiredSessionPath(mode)`.
     - **Ends soon** (`endsSoon` and not `signedOut`). The note has the `LogIn` icon, "Session ends soon" and a "Sign in again" link to `sessionRenewalPath(mode)`. The reauthorize page cannot work once the session has fully ended, so the signed-out state always uses `expiredSessionPath`.
     - Otherwise nothing renders and no space is taken.
   - **The link opens in a new tab** (`target="_blank" rel="noopener"`), so the page and its unsaved edits stay. This is the same pattern as onboarding's sign-in-again link. When the user comes back to the tab, T1's session check clears the note, and "Signed in again" shows.
   - **Collapsed sidebar.** Only the icon shows, as a 38 px link with `aria-label` "You're signed out. Sign in again" (or "Session ends soon. Sign in again"). It has a `Tooltip` on the right, like `NavigationLink` (`app-navigation.tsx:204-208`).
   - **Look.** A quiet bordered row in the sidebar's spacing, using the existing status tokens: `--status-attention` for ends soon, the danger tokens for signed out. Text is in sentence case. There is no animation beyond a short fade, and none under reduced motion. Styles go in `styles.css` next to `.console-account` (`:387`), including the `[data-collapsed]` rule. The note is `role="status"`, so it is announced once.
   - **Proof (T2).** End-to-end test "shows a sign-in note in the sidebar when the session has ended or ends soon, in the expanded, collapsed and phone sidebar", in the new `e2e/console-session-note.postgres.e2e.test.ts` (`withSignedInConsole`, local mode).
     - **Signed out:**
       - Strip the cookie from one data request with the `withoutSession` pattern from `e2e/console-session-navigation.postgres.e2e.test.ts:11-14`.
       - The URL stays. The sidebar note shows "You're signed out", with a link to `/ui/auth/local?reason=session-expired` and `target="_blank"`.
       - Collapse with the sidebar button: the icon link's accessible name is "You're signed out. Sign in again", and hover shows the tooltip.
       - At 375 px, open "Open navigation": the drawer shows the note.
       - Stop stripping, then dispatch `visibilitychange`: the note goes away, and one "Signed in again" toast shows, even with the phone drawer open.
     - **Ended from inactivity:** clear the browser's cookies without making any request, then dispatch `visibilitychange`. The note shows "You're signed out".
     - **Ends soon:** `page.clock.install()`, then fast-forward to 4 minutes before the session's `absoluteExpiresAt` (read from `GET /ui/api/auth/session`). The note shows "Session ends soon" with a link to `/ui/auth/local/reauthorize`. Fast-forward past the expiry: it changes to "You're signed out".
     - **Hosted:** fulfil the session response with `mode: 'hosted'`, as `console-session-navigation.postgres.e2e.test.ts:106-112` does. The links are `/ui/auth/sign-in` and `/ui/auth/reauthenticate`.

3. **Offline and signed-out actions show one toast and stay (T1).**
   - **`browserFetch` is the one place that detects both.** These rules apply only while `useConsoleSessionHandling` is mounted:
     - **The fetch throws** (network) on a method other than GET or HEAD: raise `notifyConnection(navigator.onLine ? 'unreachable' : 'action-offline')`, then throw `OfflineError`. A GET does not toast, because queries pause offline and `PageState` shows its offline state.
     - **A 401 with code `UNAUTHORIZED`** (reads): `markSignedOut()`, then throw `SignedOutError`. No redirect. The sidebar note (T2) shows it.
     - **A 401 `UNAUTHORIZED` or a 403 on a change:** check `GET /ui/api/auth/session` once with plain `fetch`. On 401: `markSignedOut()`, `notifySignedOut()`, then throw `SignedOutError`. Otherwise return the original response unchanged, so a real CSRF or permission refusal still reaches the page as today.

     With no shell mounted, `browserFetch` keeps today's behaviour exactly: the 401 redirect, the raw 403 and the raw `TypeError`. Onboarding and the public pages do not change.

     Throwing on a lost session is safe for callers. Today the page unloads at that moment, so no caller code runs after a 401.
   - **`useConnectionToasts()`** (called in `AppShell`). On the window `offline` event, raise `notifyConnection('offline')`, which stays. On `online`, dismiss the `connection` toast and raise "Back online". If the page loads while offline, raise the offline toast once. The page banner at `app-shell.tsx:232-239` goes. The `online` state stays for the runtime state.
   - **`query-client.ts`** sets `mutations: { networkMode: 'always' }`, so a change tried offline fails at once and shows the toast instead of pausing silently. Queries keep the default, so their paused state still drives `PageState`'s offline kind. No `MutationCache`: see the Ruling.
   - **`root-route.tsx`:**
     - imports the host from `ui/compositions/notification-host.tsx`;
     - deletes the "expires soon" banner (T2's note replaces it);
     - turns `?reauthenticated` into one "Signed in again" toast (fixed id `signed-in`);
     - calls `rememberSession` in `beforeLoad` with `mode` and `absoluteExpiresAt`;
     - keeps the `beforeLoad` redirect.
   - **Proof (T1).**
     - End-to-end test "shows one toast when an action is tried offline or signed out, and keeps the page and the typed change", in `e2e/console-connection-toasts.postgres.e2e.test.ts`. Use the employee Settings tab (`agent-settings.tsx`, the harness's configured employee), and type a new name.
       - `context.setOffline(true)`: one "You're offline" toast with the wifi-off icon.
       - Save: still exactly one connection toast, now saying "Your change wasn't saved". The URL and the typed name are unchanged.
       - `setOffline(false)`: the offline toast goes, and "Back online" shows.
       - Then end the session on the server (clear the browser's session cookie so that `GET /ui/api/auth/session` answers 401) and save again: one "You're signed out" toast with the sign-in icon and a "Sign in" action. The URL and the typed name are unchanged, and no navigation to `/ui/auth/` happened. The stored employee name, read through `runtime.repositories`, is still the old one. A reload would go to sign-in through `beforeLoad`, so the test does not check the name that way.
     - Change `e2e/console-session-navigation.postgres.e2e.test.ts` "Expired sessions return to sign-in" so that only the `clearCookies` branch expects the redirect (the `beforeLoad` check). Move the data-request branch (`page.route(people, withoutSession)`) into a new case in the same file, "a data request that finds the session ended keeps the page open". It checks that the URL stays `/ui/people`, that no `/ui/auth/` navigation happened, and that the People page shows its load error state.
     - **Smoke check:** `npm run build:web` (TypeScript and the Vite production build), because T1 changes the root route, the app shell and the query client.

4. **Inline messages stay inline (T4, with T3 keeping MCP dialog errors).**
   - The rule for every part: a message about something the user is still looking at stays there. That means a field error, an error in an open dialog or drawer, and a load error with Retry. A message about something that just finished or closed becomes a toast. Errors that `browserFetch` already reported (`isReportedRequestError`) show nowhere else.
   - **Proof (T4).** End-to-end test "keeps field errors, errors in open dialogs and page load errors where they are", in `e2e/console-toasts.postgres.e2e.test.ts`:
     - In the provider credential dialog, Save with an empty value: "Enter a value to update this credential." shows inside the open dialog, and no toast shows.
     - On Waiting on you, answer a question that a second page already answered, using the `stalePage` pattern in `console-activity.postgres.e2e.test.ts`: the error shows inside the open drawer, and no toast shows.
     - Abort `/ui/api/questions` once with `page.route(..., route => route.abort())`: the page shows its load error with Retry and no toast. Retry loads the list.
   - The existing `e2e/console-mcp-delete.postgres.e2e.test.ts` case "shows plain words and a next step when connecting, testing, attaching or deleting a tool server fails" keeps proving that MCP dialog errors stay inline (`:298`). It must stay green after T3.

## Tasks

**T1 is done when**

- Every Console toast goes through one notify module and one host with an icon for each kind. ConnectionGate shows an info toast and draws no popup.
- An action tried offline or signed out shows one toast and leaves the page and the typed change in place. Going offline and coming back show one toast each, and the offline page banner is gone. Reads that find the session ended stay on the page. The store tracks ends soon and signed out from the expiry time and from a session check on return. Onboarding behaves as before.

**T2 is done when**

- The sidebar shows the sign-in note when signed out (after a refused request, at the absolute expiry, or after an idle end found on return) and in the 5 minutes before the session ends, in the expanded sidebar, the collapsed sidebar and the phone drawer. Its link opens sign-in in a new tab, and the note clears itself when the user comes back signed in.

**T3 is done when**

- Every MCP page action result is one toast, and no receipt or notice shows on the page. "Disable old source" works from the replace toast through a page-owned confirm dialog. Errors in open MCP dialogs stay inline.

**T4 is done when**

- Waiting on you, skills, providers, Authentication & Access, roles and employee pages show one toast per action result, including the actions that were silent. No result banner is left.
- Field errors, open-dialog errors and load errors stay in place. In the files T4 changes, a lost connection or session shows only the shared toast.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Shared toasts, offline and signed-out handling | The `notify` module with fixed-id connection and signed-out toasts and `useConnectionToasts`. The host moved to `ui/compositions` with icons. `session-store.ts`. The `browserFetch` rules with `OfflineError`, `SignedOutError`, `isReportedRequestError` and the `reportNetworkFailure: false` option. `expiredSessionPath` moved to the store, next to the new `sessionRenewalPath`. Mutations set to `networkMode: 'always'`. In the root route: the host import, store seeding, the "Signed in again" toast and the expires-soon banner deleted. The offline banner removed from the app shell. ConnectionGate as an info toast. The session timers and the throttled session check on return in `useConsoleSessionHandling`, and the "Signed in again" toast in `useConnectionToasts`. About 360 production lines and 300 test lines. | 1, 3 | `apps/web/src/ui/compositions/notify.tsx`, `apps/web/src/ui/compositions/notification-host.tsx`, `apps/web/src/features/onboarding/shell/notification-host.tsx`, `apps/web/src/ui/compositions/connection-gate.tsx`, `apps/web/src/lib/auth/browser-auth.ts`, `apps/web/src/lib/auth/session-store.ts`, `apps/web/src/lib/query/query-client.ts`, `apps/web/src/app/root-route.tsx`, `apps/web/src/app/app-shell.tsx` | New `apps/core/test/harness/console-toasts.ts`. New `apps/core/test/e2e/console-connection-toasts.postgres.e2e.test.ts` with "shows one toast when an action is tried offline or signed out, and keeps the page and the typed change" (item 3) and "shows a not-connected toast at bottom right when a chat action needs a live Gantry connection" (item 1). Delete `apps/core/test/e2e/connection-popup-position.postgres.e2e.test.ts`. In `apps/core/test/e2e/console-session-navigation.postgres.e2e.test.ts`, the redirect case keeps only the route-check branch, and a new case covers "a data request that finds the session ended keeps the page open". Smoke check: `npm run build:web`. | | yes | |
| T2 | Sign-in note in the sidebar | `SessionNote`, which only reads the store: signed-out and ends-soon states, expanded, collapsed (icon and tooltip) and phone drawer, and a new-tab sign-in link. Rendered in `AppNavigation`. Its styles. About 120 production lines and 220 test lines. | 2 | `apps/web/src/app/session-note.tsx`, `apps/web/src/app/app-navigation.tsx`, `apps/web/src/styles.css` | New `apps/core/test/e2e/console-session-note.postgres.e2e.test.ts` with "shows a sign-in note in the sidebar when the session has ended or ends soon, in the expanded, collapsed and phone sidebar" (item 2), using `apps/core/test/harness/console-toasts.ts` for the "Signed in again" toast | T1 | yes | |
| T3 | MCP pages use toasts | Connect, replace, delete, attach, detach, test, disable, reconnect and allowed-tools results as toasts. The receipt replaced by a page-owned "Disable old source" confirm dialog opened from the replace toast's action. The attachments dialog raises the attach toast for both the server page and the picker after Connect server, and handles a lost attach response itself with `reportNetworkFailure: false`. Network catches removed in favour of `browserFetch`. About 200 production lines and 120 test lines. | 1 | `apps/web/src/features/operations/routes/mcp-servers-route.tsx`, `apps/web/src/features/operations/routes/mcp-connection-receipt.tsx`, `apps/web/src/features/operations/routes/mcp-disable-old-source.tsx`, `apps/web/src/features/operations/routes/mcp-server-detail.tsx`, `apps/web/src/features/operations/routes/mcp-server-overview.tsx`, `apps/web/src/features/operations/routes/mcp-allowed-tools-editor.tsx`, `apps/web/src/features/operations/routes/mcp-agent-attachments-dialog.tsx` | Toast, no-banner and focus checks in `apps/core/test/e2e/console-mcp-delete.postgres.e2e.test.ts` (`:217-220`), `apps/core/test/e2e/console-mcp-connect.postgres.e2e.test.ts` (`:343-347`, `:356-363`), `apps/core/test/e2e/console-mcp-allowed-tools.postgres.e2e.test.ts` (`:197`, `:353`) and `apps/core/test/e2e/console-mcp-browse.postgres.e2e.test.ts` (`:198`, plus disabling the old server from the toast action) (item 1). The `console-mcp-delete` "plain words" case stays green (item 4). | T1 | yes | |
| T4 | Every other page uses toasts | Waiting on you, skills, providers (with the stuck-saving fix), Authentication & Access, roles (with the delete failure), employee settings, setup, and enable and disable as toasts, following the inline rule. The per-file `navigator.onLine` checks and the network and 401 wording removed in favour of `browserFetch`. About 280 production lines and 260 test lines. | 1, 4 | `apps/web/src/features/operations/routes/interactions-route.tsx`, `apps/web/src/features/operations/routes/skills-route.tsx`, `apps/web/src/features/operations/routes/skill-detail-dialog.tsx`, `apps/web/src/features/operations/routes/skill-attachments-dialog.tsx`, `apps/web/src/features/operations/routes/skill-install-attachments.tsx`, `apps/web/src/features/operations/routes/skills-admin-dialogs.tsx`, `apps/web/src/features/operations/routes/provider-dialogs.tsx`, `apps/web/src/features/auth/authentication-access-route.tsx`, `apps/web/src/features/auth/use-authentication-access-actions.ts`, `apps/web/src/features/agents/components/custom-roles-table.tsx`, `apps/web/src/features/agents/components/role-editor-dialog.tsx`, `apps/web/src/features/agents/detail/agent-role-assignment.tsx`, `apps/web/src/features/agents/components/agent-settings.tsx`, `apps/web/src/features/agents/components/agent-setup-manager.tsx`, `apps/web/src/features/agents/routes/agent-detail-route.tsx`, `apps/web/src/features/agents/agents-queries.ts`, `apps/web/src/features/agents/components/agent-persona-editor.tsx` | New `apps/core/test/e2e/console-toasts.postgres.e2e.test.ts` with "shows one short toast with a fitting icon after Console actions and no result banner on the page" (item 1) and "keeps field errors, errors in open dialogs and page load errors where they are" (item 4). In `apps/core/test/e2e/console-activity.postgres.e2e.test.ts:231-245`, the saved message is checked through the toast helper, and "not in the next drawer" is checked inside that drawer, because the toast may still be visible. In `apps/core/test/e2e/console-local-tables.postgres.e2e.test.ts:279-282`, the refresh failure is checked as an error toast. In T1's offline and signed-out case in `apps/core/test/e2e/console-connection-toasts.postgres.e2e.test.ts`, add a check that `main` shows no alert after each failed save, now that `agent-settings.tsx` skips reported errors. | T1 | yes | |

New moving parts: a browser sign-in state store, `lib/auth/session-store.ts` (2, 3). No new package or service.

## Notes

- **Order.** T1 first. Then T2, T3 and T4 side by side, each waiting only for T1.
  - No production file is in two Scopes. T1 owns `root-route.tsx`, `app-shell.tsx`, `browser-auth.ts` and the new store, so T2 needs only `app-navigation.tsx`, its new file and `styles.css`. T1 styles toasts through `toastOptions.classNames`, so `styles.css` belongs to T2 alone.
  - The test helper `harness/console-toasts.ts` is T1's. The others use it and do not change it.
- **Other stories touch the same files. Rebase onto them; there is no After link across stories.**
  - ATTN-2 (`task/ATTN-2-T1` is in progress) changes `mcp-allowed-tools-editor.tsx` and `mcp-connect-server-dialog.tsx`, and its plan lists `agent-setup-manager.tsx`. T3 starts after ATTN-2-T1 merges. T4 rebases over ATTN-2 if ATTN-2 changes `agent-setup-manager.tsx` first. T3 does not touch `mcp-connect-server-dialog.tsx`: its errors stay inline in the open dialog, and its success toast is raised in `mcp-servers-route.tsx`.
  - FILTERS-1's plan lists `interactions-route.tsx` and `mcp-servers-route.tsx` (filter dropdowns in the header). Whichever merges second rebases. The changes are in different parts of those files.
  - SLACK-CREATE-GUIDE-1 owns `slack-setup/` and `agent-create-route.tsx`. TOAST-1 does not touch them, because their messages are field errors and stay.
  - CHAT-NOTES-1 has merged (`867de52bd`), so its `ui/compositions` Scope no longer overlaps.
  - The fix `fix/the-status-dropdown-in-the-page-body-pus` changes `conversations-route.tsx` and `select-field.tsx`. No overlap.
- **Proof.**
  - End-to-end tests run nightly. The named cases in `apps/core/test/e2e/` are the proof for review.
  - Builders run e2e tests only against scratch databases (the harness's isolated Postgres schemas), never the local gantry database.
  - No live Slack or Telegram checks.
- **UI quality.** Each part runs unslop and simplify on its UI changes before handoff. That covers toast spacing, icon size and colour against the Roster, Tools and Onboarding look, the note's density in the sidebar, and copy length. Pull requests show screenshots of the toast kinds, the note in all three sidebar forms, and one page before and after.
- Ruling: the "Finish employee setup" reminder (`console-onboarding-reminder.tsx`) stays as it is - it is a standing nudge about unfinished setup, not the result of an action, and it must stay visible until setup is done.
- Ruling: `browserFetch` detects offline and signed-out actions, with no query-client `MutationCache` - many Console actions call `browserFetch` directly without `useMutation`, so a `MutationCache` would miss them, and one choke point gives exactly one toast. `networkMode: 'always'` is set for mutations only, so queries keep their paused offline state for `PageState`.
- Ruling: a signed-out action is recognised by checking `GET /ui/api/auth/session` after a 401 or 403 on a change - the server answers a change with no session with the same 403 as a bad CSRF token (`requireBrowserMutationSession`). Changing the server to answer 401 would break onboarding, which reads that 403 and shows its own sign-in-again alert. The extra check runs only after a refused change.
- Ruling: outside the Console shell, `browserFetch` keeps today's redirect, 403 and `TypeError` - onboarding and the public pages have no sidebar for the note, and the owner kept onboarding as it is.
- Ruling: Sign in again (note and toast) opens sign-in in a new tab, and the note clears itself after a session check when the user comes back - a same-tab link would lose the unsaved edits that this story keeps. Onboarding already uses a new window for this. The `beforeLoad` redirect on a fresh load or navigation stays, because there is nothing unsaved to keep at that point.
- Ruling: "ends soon" means 5 minutes before `absoluteExpiresAt` and links to the reauthorize page - the owner said "a few minutes". The reauthorize page needs a live session, so once the session has ended the note links to the sign-in page instead.
- Ruling: the existing `toast.success` and `toast.warning` calls in `agent-delete-dialog.tsx` and `archive-details.tsx`, and the onboarding calls, keep using `toast` - they already are toasts, and the host's `icons` prop gives them the right icon, warning included. New Console code uses `notify`. Moving those files adds churn and no visible change.
- Ruling: `lib/auth/browser-auth.ts` imports `notify` from `ui/compositions` - it is the one place that sees every request, and a separate event bus between them would be an extra layer for two calls.
- Ruling: the session note lives in `app/` and not in `ui/compositions` - it is written once, inside `AppNavigation`, which serves the sidebar and the phone drawer. That already meets the rule to reuse, not copy, shared UI. Its timers and session check live in T1's store, started once by `AppShell`, because the open phone drawer mounts a second copy of the note.
- Ruling: the session is checked again when the tab regains focus, at most once a minute (every time while a note shows) - a session can end from inactivity, separately from `absoluteExpiresAt`, and the renewal heartbeat does not report it. Without this check the user would learn it only when a save fails.
- Ruling: pages outside every Scope keep their own network and session wording where it shows in an open dialog or form: `mcp-connect-server-dialog.tsx` (ATTN-2's file), `agent-delete-dialog.tsx`, `archive-details.tsx`, `agent-create-route.tsx` (SLACK-CREATE-GUIDE-1's file) and the channel-account pages - item 4 keeps errors in open dialogs and forms where they are. The shared toast shows as well. Their wording can move to `notify.failed` later in a fix.
- Ruling: the flow changes follow the owner's own words, so they need no separate design - toasts: "Just show toast at bottom right that this is done with an clear icon relevant to that message"; the sidebar note: "show that sign in as a note in the left sidebar and with an icon, so it is clearly understandable that we need to sign in again"; offline and signed-out actions: "if user performs any action and there is no network connection or the sign out is done, then show toast at bottom right for that". The three flow changes are: (T1) session loss becomes a toast plus sign-in in a new tab instead of a redirect; (T2) a sidebar note in the expanded, collapsed and phone forms; (T3) the Disable old source button becomes a toast action that opens the same confirmation. Each reuses existing pieces (sonner, lucide icons, the sidebar links and tooltips, the shared confirmation dialog) and the Roster, Tools and Onboarding patterns, and "What changes for you" names the new-tab sign-in and the moved Disable old source action.
- Ruling: the attach toast is raised inside `mcp-agent-attachments-dialog.tsx`, and a lost attach response skips the global network toast - the dialog is the one picker both callers share, so one place covers the server page and the picker after Connect server without touching `mcp-connect-server-dialog.tsx` (ATTN-2's file). The dialog already rechecks after a lost response, so a global "Can't reach Gantry" toast would contradict the success it then confirms.
- Ruling: the "Disable old source" follow-up becomes a toast action that opens a page-owned confirm dialog built on the shared `confirm-dialog.tsx` - a toast can time out or be closed, and a destructive step needs a dialog that stays until the user decides.

| Part | Production files | Estimated changed lines | New test lines included |
|---|---|---|---|
| T1 | 9 | 360 | 300 |
| T2 | 3 | 120 | 220 |
| T3 | 7 | 200 | 120 |
| T4 | 17 | 280 | 260 |

T4 by file (production lines): `interactions-route.tsx` 25, `skills-route.tsx` 20, `skill-detail-dialog.tsx` 12, `skill-attachments-dialog.tsx` 10, `skill-install-attachments.tsx` 15, `skills-admin-dialogs.tsx` 8, `provider-dialogs.tsx` 50, `authentication-access-route.tsx` 30, `use-authentication-access-actions.ts` 35, `custom-roles-table.tsx` 10, `role-editor-dialog.tsx` 4, `agent-role-assignment.tsx` 4, `agent-settings.tsx` 8, `agent-setup-manager.tsx` 4, `agent-detail-route.tsx` 8, `agents-queries.ts` 15, `agent-persona-editor.tsx` 12.
