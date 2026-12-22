# Connect Slack from Create AI employee with the same guided steps as onboarding

2 parts · Risks: none · New moving parts: none

## What changes for you

- When you choose Slack as the channel provider while creating an AI employee, you get the same guided flow as onboarding: a button that opens Slack app page with your employee app settings already filled in, and a Where to find the tokens button that opens the right-hand drawer. (Source: owner request, 22 December 2026: "we want to show the same create slack bot flow steps where we route user directly to slack apps page with prefilled agent manifest json")
- The flow has the same two steps as onboarding: "Create the app" and "Connect it". The "See what it sets up" link opens the drawer that lists the Slack permissions the app asks for.
- The extra account label name box goes away, and the bot takes the employee name. This is true for every provider, not only Slack.
- Slack is already chosen when the employee has no channel account yet. You can still pick another provider.
- The app token and bot token boxes show which token goes where, check the xapp- and xoxb- starts as you type, and give short plain-language errors.
- This screen takes the two tokens you copy from Slack. Onboarding also accepts the names of secrets saved elsewhere. This screen does not.
- For Telegram, Discord and Teams, the token boxes stay as they are today.
- The same flow opens when you connect a channel account from an existing employee's page.

Design: docs/design/SLACK-CREATE-GUIDE-1/ (ded1432053cf354668cd2fef74dd0a7a0ad5d880)

## Why

Create AI employee shows a plain provider dropdown, a label box and raw password fields, so people paste the wrong token, put tokens in the wrong box or give the bot another name, while onboarding already has a safer guided flow.

## Done when

1. **In Create AI employee, picking Slack shows a Create Slack app button that opens Slack create page with the employee manifest prefilled, using the employee name.**
2. **The same Where to find the tokens and what it sets up drawers open from this step, and there is no account label or display name field.**
3. **Pasting a wrong-looking token shows an inline plain-language message naming which token it is and what it should start with, and Save stays off until both tokens look right.**
4. **Saving creates the Slack account named after the employee and moves on to choosing a conversation; non-Slack providers keep their credential fields.**
5. **Onboarding step 2 behaves exactly as before.**

## Risks

Risks: none

## For the builders

### Done-when details

**What is there today (found while planning).**

- **The create flow.** `AgentCreateDialog` in `apps/web/src/features/agents/routes/agent-create-route.tsx` is a `Dialog` with `onOpenChange={(open) => !open && onClose()}`. It opens from `/agents/new` (`AgentCreateRoute`), from the Roster (`agents-route.tsx:107`) and from an existing employee's page with `startAt="account"` (`agent-detail-route.tsx:163`). In that last path `name` starts as `existingAgent.name`. The channel step is `step === 'account'` (about lines 468-625):
  - a native `<select>` of providers from `channelProvidersQuery()` (`GET /ui/api/channel-providers`);
  - `TextField id="channel-account-label"` "Account label", held in `accountLabel` state;
  - one generic password `TextField` per `selectedProvider.credentialKeys`, labelled by `formatCredentialLabel`;
  - "Save account" calls `saveAccount` → `createChannelAccount({ agentId, providerId, label: accountLabel, credentials })` (`apps/web/src/features/channel-accounts/channel-account-queries.ts`). On success it sets `providerAccountId` and moves to `'conversation'`.
  - "Add another account" clears `providerId`, `accountLabel` and `credentials`.
- **Credential keys.** `BuiltInControlChannelProviderCatalog` (`apps/core/src/channels/control-provider-catalog.ts:42`) turns `envKeys` into keys with `runtimeSecretKeyForEnv`. For Slack (`register-builtins.ts:201`, `['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN']`) the keys are `bot_token` and `app_token`. Telegram is `bot_token`. Discord and Teams are `setup_only`.
- **The create route.** `POST /ui/api/channel-accounts` in `apps/core/src/control/server/routes/browser-channel-accounts.ts` (about lines 340-460):
  - needs `providers:admin` and, in hosted mode, recent sign-in;
  - `readAccountCreationBody` (about line 660) needs a non-empty `label`;
  - refuses unless the credential keys match `allowedRuntimeSecretKeys` exactly;
  - stores each value as a new gantry secret with `CapabilitySecretService.set` (about lines 410-430). It does not resolve `env:` or `aws-sm:` references, and it does not call Slack.
  - There is no unique index on `provider_accounts.label` (`schema/providers.ts:41`). Two accounts with the same name are allowed.
- **Onboarding step 2** is in `apps/web/src/features/onboarding/steps/workspace/`:
  - `workspace-screen.tsx`: the heading, the provider buttons, the error box and the footer.
  - `workspace-connect.tsx`: `WorkspaceConnect` draws the two `<details className="workspace-phase">` steps. Step 1 holds the `Create Gantry Slack App` link (`status.slackCreateManifestUrl`) and `SlackManifestDrawer`. Step 2 holds `TokenForm` (two password `Input`s with the path hint, inline `role="alert"` errors, `SlackTokenGuideDrawer` and "Connect") or the "Slack connected" row.
  - `slack-drawers.tsx`: `SlackManifestDrawer({ status: OnboardingStatusResponse })` and `SlackTokenGuideDrawer()`. Both use `SideDrawer` (`apps/web/src/ui/compositions/side-drawer.tsx`), which is a second Radix `Dialog`.
  - `slack-tokens.ts`: `TOKEN_GUIDES` and `credentialsSchema` (fields `appToken`/`botToken`). The schema accepts `xapp-`/`xoxb-` and also `env:`/`aws-sm:`. Its messages are "<title> is required." and "<title> must start with <prefix>.".
  - `use-workspace.ts`: the form uses `mode: 'onTouched'` and is checked on submit, so "Connect" is never disabled. It also handles the idempotency key, the leave-page warning and reauthentication.
  - `workspace.css`: `.onboarding .workspace-step` and the `.workspace-phase*`, `.workspace-number*`, `.workspace-token*`, `.workspace-primary*` and `.workspace-connected` rules. They use only global tokens.
  - The onboarding connect (`workspace-store.postgres.ts:105-135`) resolves `env:`/`aws-sm:` references and checks the tokens with Slack (`SlackSetupDiscoveryClient.identify`).
- **The Slack app link.** `slackCreateManifestUrl(employeeName)` (`apps/core/src/channels/slack/setup-discovery.ts:110`, re-exported from `control-provider-catalog.ts:346`) builds `https://api.slack.com/apps?new_app=1&manifest_json=…` from `SLACK_APP_MANIFEST`. `slackManifestPermissionGroups()` (`apps/core/src/cli/slack-install-scopes.ts:45`) gives the permission groups. Today only `GET /ui/api/onboarding/status` returns them (`browser-onboarding-status.ts:46,115`), and only for the onboarding employee.
- **OpenAPI.** `apps/core/test/unit/control/openapi.test.ts:517` checks that the documented routes equal a fixed list. Routes that are not documented are allowed. `GET /ui/api/channel-providers`, `POST /ui/api/channel-accounts` and `GET /ui/api/agents/{agentId}/conversation-installs` are not documented.

1. Create Slack app button with the employee's manifest.
   - **Server.** Add `GET /ui/api/agents/{agentId}/slack-app-manifest` to `browser-channel-accounts.ts`:
     - add the path to the matcher (lines 91-100) and to the `needsAgentAdministration` group (lines 184-187), so it needs `agents:admin`;
     - look up the agent as the installs branch does (`getAgent`, then `agent.appId !== appId` → 404 "Agent not found.");
     - answer `200 { createUrl: slackCreateManifestUrl(agent.name), permissionGroups: slackManifestPermissionGroups() }`.
   - **Web query.** Add `slackAppManifestQuery(agentId)` to `channel-account-queries.ts`, keyed under `channelAccountQueryKeys.all`. If it fails, throw a plain message: "Gantry could not prepare the Slack app link. Try again."
   - **Shared Slack setup.** Move the onboarding Slack pieces into `apps/web/src/features/channel-accounts/slack-setup/` (use `git mv` so history follows):
     - `slack-tokens.ts`: `TOKEN_GUIDES` unchanged, and `slackCredentialsSchema({ allowSecretRefs })` in place of `credentialsSchema`. With `allowSecretRefs: true` it is exactly today's schema, messages included.
     - `slack-drawers.tsx`: `SlackManifestDrawer({ createUrl, permissionGroups, employeeName })` and `SlackTokenGuideDrawer()`. Keep every visible word.
     - `slack-app-setup.tsx`: `SlackAppSetup`, the two `<details>` steps taken from `WorkspaceConnect`. It takes `createUrl` (or `null`, with a `missingLinkMessage` prop for the text shown instead), `permissionGroups`, `employeeName`, `connected`, and `children` for the body of "Connect it". It also exports `SlackTokenFields({ form, idPrefix })`, the two token inputs with their path hints, inline errors and the token guide drawer, taken from `TokenForm`.
     - `slack-app-setup.css`: the phase, number, token, primary and connected rules moved from `workspace.css` with the same selectors. Rules on the step root stay in `workspace.css`.
   - **Onboarding** keeps its own screen and hook. `WorkspaceConnect` becomes a thin wrapper that passes `status.slackCreateManifestUrl`, `status.slackPermissionGroups`, `status.agent?.name` and its own `TokenForm` (built on `SlackTokenFields`, keeping "Connect", "Validating Slack…" and the `workspace-` ids). `use-workspace.ts` uses `slackCredentialsSchema({ allowSecretRefs: true })`.
   - **Create flow.** When the chosen provider is `slack`, the add-account card shows `SlackAppSetup` with the query's `createUrl` and `permissionGroups` and `name` as `employeeName`. Clicking the link opens Slack in a new tab and opens "Connect it", as in onboarding. While the query loads, show the steps with the link disabled. If it fails, show the plain message from the query with a "Try again" button that refetches.
   - **Edge cases.**
     - The link uses the saved employee name. On success, `saveAgent` also invalidates `slackAppManifestQuery(agentId)`, so going Back to Employee, renaming and returning shows the new name in the link.
     - Long names are cut by `slackCreateManifestUrl` (35 characters for the app, 80 for the bot), as in onboarding.
     - The existing-employee path (`startAt="account"`) gets the same link with that employee's name.
   - **Tests.**
     - End-to-end "shows the Create Slack app link with the employee's manifest" in the new `apps/core/test/e2e/agent-create-slack-setup.postgres.e2e.test.ts`. Use `withSignedInConsole` (`apps/core/test/harness/signed-in-console.ts`). Open `/ui/agents/new`, save the employee "Mara Support", skip Sources and Capabilities, and reach Channel account. Assert:
       - Slack is selected;
       - the `Create Gantry Slack App` link's `href` equals `slackCreateManifestUrl('Mara Support')`, and the decoded `manifest_json` has `display_information.name` and `features.bot_user.display_name` equal to "Mara Support";
       - the link has `target="_blank"`, and after the click (catch the popup with `context.waitForEvent('page')` and close it, never loading Slack) "Connect it" is open.
     - Second case in the same test: open the existing employee's page, choose "Connect a channel account", and check that the link carries that employee's name.
     - Stub `fetch` only for `https://slack.com`, as `agent-conversation-picker.postgres.e2e.test.ts` does. The conversation step calls Slack discovery.
     - Unit test in `apps/core/test/unit/control/server/browser-channel-accounts.test.ts`: the new route answers 404 for another app's agent and 403 for a session without `agents:admin`. The success answer is proved by the end-to-end case.

2. Same drawers, no label box.
   - Delete the "Account label" `TextField`, the `accountLabel` state and its reset in "Add another account", for every provider. `saveAccount` sends `label: name.trim()`. `name` is never empty here, because the employee is saved before this step.
   - "See what it sets up" (in "Create the app") and "Where to find the tokens" (under the token fields) open the shared drawers inside the create dialog.
   - **Nested dialogs.** `SideDrawer` is a Radix dialog inside the create `Dialog`. Escape, the drawer's close button and a click inside the drawer must close only the drawer. The create dialog must stay on Channel account with what was typed. If Radix does not keep this by itself, fix it in `SideDrawer` (stop the event at the drawer), not in the create dialog.
   - **Tests.** End-to-end "opens both Slack drawers and shows only the two token boxes" in the same file:
     - Assert the add-account card's only text boxes are "App-level token" and "Bot user OAuth token". Name only the boxes that exist; the test must not name the removed box (review rule: no legacy in tests).
     - Open "See what it sets up", check the heading "What the button sets up in Slack" and the group "Core messaging", and press Escape.
     - Open "Where to find the tokens", check the heading and "Basic Information → App-Level Tokens", and close it with "Close token guide".
     - After each close, the "Channel account" heading is still shown and a token typed before opening is still in its box.

3. Live token checks and Save gating.
   - The create flow uses its own `useForm` with `resolver: zodResolver(slackCredentialsSchema({ allowSecretRefs: false }))`, `mode: 'onChange'` and `defaultValues: { appToken: '', botToken: '' }`. It renders `SlackTokenFields` with `idPrefix="channel-slack"`.
   - With `allowSecretRefs: false`, only `xapp-`/`xoxb-` values pass. An `env:` or `aws-sm:` value gets the same "<title> must start with <prefix>." message.
   - A message shows as soon as the value changes. Example: "App-level token must start with xapp-." Each box has its own message, so a bot token pasted in the app box names the app-level token and `xapp-`.
   - "Save account" is disabled while `!form.formState.isValid` or `saveAccount.isPending`.
   - **Tests.** End-to-end "names the wrong token and keeps Save off until both look right" in the same file:
     - Paste `xoxb-…` into "App-level token". The alert "App-level token must start with xapp-." shows and Save is disabled.
     - Fix it with `xapp-…`. The alert goes, and Save stays disabled while the bot token is empty.
     - Type `env:SLACK_BOT_TOKEN` into "Bot user OAuth token". The alert "Bot user OAuth token must start with xoxb-." shows.
     - Fix it with `xoxb-…`. Save is enabled.
     - Check in Postgres that no provider account exists yet.

4. Save with the employee name, then the conversation step. Other providers keep their fields.
   - The Slack form's submit calls `saveAccount` with `{ agentId, providerId: 'slack', label: name.trim(), credentials: { app_token: values.appToken.trim(), bot_token: values.botToken.trim() } }`. The existing `onSuccess` moves to Conversation. Reset the form on success so no token stays in memory.
   - **Default provider.** When the employee has no accounts and the providers list has an `available` `slack`, `providerId` starts as `'slack'`. "Add another account" also chooses Slack again.
   - Non-Slack providers keep the generic credential `TextField`s, their gating ("every key filled") and the `setup_only` note. Only the label box is gone.
   - A save error still shows in the existing `role="alert"` line under the button.
   - **Tests.** End-to-end "saves the Slack account under the employee's name and moves to Conversation" in the same file:
     - With valid tokens, click "Save account". The "Conversation" heading shows.
     - `runtime.repositories.providerAccounts.listProviderAccounts('default')` has one Slack account for the employee, with `label` "Mara Support" and `runtimeSecretRefs` keys `app_token` and `bot_token`.
     - Reload `/ui/channel-accounts`. The row "Mara Support" is listed.
     - Then create a second employee, choose Telegram, and check that the add-account card's only text box is the password box "Bot Token".
     - `checkScreen(page, { name: 'console-new-employee-slack', path })` on the Slack account step before saving.

5. Onboarding step 2 unchanged.
   - Every word, id, class, link text ("Create Gantry Slack App"), button text ("Connect", "Validating Slack…", "Use different tokens") and the `onTouched` behaviour stay the same. References (`env:`/`aws-sm:`) are still accepted there.
   - **Tests.** No new test and no change to these files. They are the proof and must pass unchanged:
     - `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts`, including `checkScreen` "onboarding-workspace" and the reference connect;
     - `apps/core/test/e2e/support/workspace-browser.ts` (`showTokenFields`) and `local-session-renewal.postgres.e2e.test.ts`;
     - the PNGs in `apps/web/visual-baselines/workspace/`, which must not be re-recorded.

## Tasks

**T1 is done when**

- The Slack setup pieces live once in `apps/web/src/features/channel-accounts/slack-setup/`, and onboarding step 2 uses them with no visible change.
- `GET /ui/api/agents/{agentId}/slack-app-manifest` returns the employee's Slack create link and permission groups to administrators, and 404 for another app's employee.
- Choosing Slack in Create AI employee, which is already chosen when the employee has no account, shows "Create the app" with the employee's link and "See what it sets up", and "Connect it".

**T2 is done when**

- The label box is gone for every provider, and accounts are saved under the employee's name.
- The Slack token fields check `xapp-`/`xoxb-` live, refuse references, keep Save off until both pass, and save with `app_token`/`bot_token`.
- Both drawers open and close inside the create dialog without closing it. Telegram and the setup-only providers keep their fields.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Shared Slack setup and the app link in Create AI employee | The `slack-setup/` module (`TOKEN_GUIDES`, `slackCredentialsSchema({ allowSecretRefs })`, `SlackManifestDrawer` with plain props, `SlackTokenGuideDrawer`, `SlackAppSetup`, `SlackTokenFields`, moved CSS). Onboarding's `WorkspaceConnect` and `use-workspace.ts` switched to it with no visible change. The agent-keyed manifest route and `slackAppManifestQuery`, invalidated when `saveAgent` succeeds. In the create flow's account step, Slack chosen by default and `SlackAppSetup` shown for Slack, with the loading and failure states. About 120 new production lines and 250 moved. | 1, 5 | `apps/web/src/features/channel-accounts/slack-setup/*`, `apps/web/src/features/onboarding/steps/workspace/*`, `apps/web/src/features/channel-accounts/channel-account-queries.ts`, `apps/web/src/features/agents/routes/agent-create-route.tsx`, `apps/core/src/control/server/routes/browser-channel-accounts.ts` | End-to-end "shows the Create Slack app link with the employee's manifest", with its existing-employee case (item 1), in the new `apps/core/test/e2e/agent-create-slack-setup.postgres.e2e.test.ts`, which also adds the harness. Unit test for the route's 404 and 403 in `apps/core/test/unit/control/server/browser-channel-accounts.test.ts`. Item 5: `onboarding-workspace.postgres.e2e.test.ts` and `local-session-renewal.postgres.e2e.test.ts` pass unchanged against unchanged `apps/web/visual-baselines/workspace/*`. |  | Yes |  |
| T2 | Token checks, no label box and saving under the employee name | The label box and `accountLabel` removed. `label: name.trim()` for every provider. The Slack token form with `mode: 'onChange'`, `allowSecretRefs: false`, Save gated on `isValid`, keys mapped to `app_token`/`bot_token`, and a reset on success. Both drawers working inside the create dialog, with a `SideDrawer` fix only if Radix needs one. Non-Slack fields unchanged. About 100 production lines. | 2, 3, 4 | `apps/web/src/features/agents/routes/agent-create-route.tsx`, `apps/web/src/features/channel-accounts/slack-setup/*`, `apps/web/src/ui/compositions/side-drawer.tsx` | End-to-end "opens both Slack drawers and shows only the two token boxes" (item 2), "names the wrong token and keeps Save off until both look right" (item 3) and "saves the Slack account under the employee's name and moves to Conversation" (item 4), with its Telegram check and the `console-new-employee-slack` render check, in `apps/core/test/e2e/agent-create-slack-setup.postgres.e2e.test.ts`. | T1 | Yes |  |

New moving parts: none

## Notes

- **Order.** T1 runs first. It moves the shared files, adds the route and query, and makes the first changes to `agent-create-route.tsx` and the new end-to-end file. T2 waits for T1, because it changes `agent-create-route.tsx` and `slack-setup/` again. After T1 alone, the create flow shows the Slack steps and link, but the old label box and generic token boxes are still there. T2 replaces them.
- **Design rules.**
  - Follow the Roster, Tools (MCP) and Onboarding design language. The Slack steps in the dialog should look like onboarding's steps, using the moved CSS and global tokens.
  - Build the Slack pieces as one reusable module with props for the differences: link missing text, token form behaviour, and `idPrefix`. Do not copy markup into the create flow.
  - Run unslop and simplify on the changed UI before review. They must not change onboarding step 2.
  - The pull request shows screenshots of the create flow's Slack account step, at 1440x900 and 375x812, in light and dark: before the link is clicked, with a token error, and with both drawers open.
- **Proof.**
  - End-to-end tests run nightly. The named cases in `apps/core/test/e2e/agent-create-slack-setup.postgres.e2e.test.ts` and the unchanged onboarding end-to-end tests are the proof for review.
  - Pull request CI runs the unit test for the route.
  - No Postgres integration test is added, because no storage contract changes. The account is saved through the existing `POST /ui/api/channel-accounts`, and the item 4 case reads it back from Postgres.
  - Live Slack checks run only if the owner asks.
- Ruling: the create flow gets the Slack link from a new agent-keyed route, `GET /ui/api/agents/{agentId}/slack-app-manifest` - the manifest must stay built in one place on the server (`slackCreateManifestUrl` and `SLACK_APP_MANIFEST`), so new Slack permissions reach onboarding and the create flow together. The employee always exists by the account step, the existing-employee path included, and the server reads the saved name rather than trusting a name sent by the browser.
- Ruling: the new route is not added to OpenAPI or the generated SDK - the routes next to it that the create flow already uses (`GET /ui/api/channel-providers`, `POST /ui/api/channel-accounts`, `GET /ui/api/agents/{agentId}/conversation-installs`) are not documented either, and `openapi.test.ts` allows routes that are not documented. Adding it would mean an SDK rebuild for a route only the console uses.
- Ruling: the label box is removed for every provider, and the browser sends the employee name as the label - the owner asked to "remove the agent display name input field". One path for every provider is simpler than a Slack-only branch, and the server route and its required `label` stay unchanged. Labels are not unique (`schema/providers.ts`), so a second account for the same employee also saves. Done-when item 4 says "keep their credential fields" to match.
- Ruling: the create flow accepts only real `xapp-`/`xoxb-` tokens - `POST /ui/api/channel-accounts` stores what it gets as a new secret and does not resolve `env:`/`aws-sm:` references as onboarding does. A reference typed here would be saved as the token text, and the bot would fail later. Adding reference support to that route is outside this story. "What changes for you" says this plainly.
- Ruling: the token messages stay word for word as onboarding's ("App-level token must start with xapp-.") - Done-when item 5 keeps onboarding unchanged, and the shared schema gives both flows the same words. Each box names its own token and prefix, which covers a token pasted in the wrong box. No separate "this looks like the bot token" message.
- Ruling: the create flow checks as you type (`mode: 'onChange'`) and disables Save until both tokens pass, while onboarding keeps `onTouched` and a Connect button that is always enabled - Done-when item 3 asks for Save to stay off, and item 5 forbids changing onboarding. The difference is a prop of the shared form, not a copy.
- Ruling: the create flow does not check the tokens with Slack before saving - the existing route never did, and the story asks only for the guided steps and the shape checks. Checking with `auth.test` as onboarding does would be a follow-up item.
- Ruling: Slack is chosen by default when the employee has no channel account - it is the provider with the guided flow, and the owner asked for the most efficient flow. The choice stays one click away. "What changes for you" says this, so the owner approves it.
- Ruling: the link text stays "Create Gantry Slack App" in both flows - the onboarding end-to-end tests select by that text, and one text means no variant is needed. It is the "Create Slack app button" of Done-when item 1.
- Ruling: the shared CSS keeps the `workspace-` class names - renaming would touch onboarding's markup and could shift its pixel baselines for no user benefit. The selectors move unchanged into `slack-app-setup.css`.
- Ruling: no unit test for `slackCredentialsSchema` - both modes are proven where users see them: references refused in the item 3 end-to-end case, and references accepted in the existing onboarding reference-connect case. A unit test would replay the same table.
