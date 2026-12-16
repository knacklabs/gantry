# Select Slack channels in Assign Work

4 parts · Risks: none · New moving parts: none

## What changes for you

- Step 2 only connects Slack. After you connect, Continue goes straight to step 3. You no longer choose or join a channel in step 2. (Source: owner request, 16 December 2026)
- Step 3 becomes the one place to add channels, using the pills you liked. The search asks Slack directly. The list loads 20 channels, then 10 more as you scroll, with grey placeholder pills while it loads. (Source: owner request, 16 December 2026)
- Clicking a pill selects it, and clicking it again removes it. You can select up to 10 channels. One Join button then joins all selected channels at once. Each pill shows its result: Joined, Needs invite or Failed. Press Join again to retry the rest. (Source: owner answers, 16 December 2026: "also give a join button and only after clicking it we will process all the selected channels to join")
- Slack only shows the bot a private channel after the bot is invited to it. So a private channel appears in the list only after someone types `/invite @<employee name>` in that channel in Slack and you press Refresh channels. Step 3 shows this tip. Public channels can be selected and joined in one batch.
- Continue is enabled once at least one selected channel is joined and an approver is chosen. It saves all joined, selected channels with the same approver and reply list. Say Hello uses the first channel you selected.
- The pill area has a maximum height and scrolls inside itself, so the whole of step 3 fits in the window without scrolling the page. A "Refresh channels" button with an icon reloads the list and keeps your selected pills. (Source: owner request, 16 December 2026: "make the pills UI section have a max height, so entire can be seen in the viewport itself instead of scrolling it beyond that, and let the pills have internal scrolling. give a refresh channels button with icon")
- From any later step, you can go back to step 2, then move forward again to any step you have already reached.

Design: docs/design/ONBOARD-3/ (1449dccf9ff258bb669c7fd595e2ca2e4d9c7527)

## Why

Today channels are chosen in two places: a table in step 2 and pills in step 3. Also, a person who goes back to step 2 can get stuck there. The later steps are greyed out in the step list, and Continue needs a joined channel that the list may not show.

## Done when

1. **After connecting Slack in step 2, Continue goes to step 3 without choosing or joining a channel, and from a later step the person can go back to step 2 and move forward again to every step already reached.**
2. **Step 3 shows Slack channels as pills, with a search that asks Slack. It loads 20 channels, then 10 more as the person scrolls the pill area, with placeholder pills while loading. A "Refresh channels" button with an icon reloads the list and keeps the selected pills.**
3. **The pill area has a maximum height and scrolls inside itself. The whole of step 3 (heading, search, pills, approver fields, Back and Continue) fits in a 1440x900 or 1920x1000 window without scrolling the page.**
4. **Clicking pills selects several channels. One Join button joins all selected channels at once. Each pill shows Joined, Needs invite or Failed, and pressing Join again retries the channels that are not joined.**
5. **A private channel appears after the bot is invited in Slack and the person presses Refresh channels. Step 3 shows the `/invite` tip.**
6. **Continue saves all joined, selected channels with one approver and reply list. Coming back to step 3 shows them selected, and Say Hello uses the first selected channel.**

## Risks

Risks: none

## For the builders

### Done-when details

**Cause of "cannot go back to step 2" (found while planning).**

- The controller allows going back. `onboardingControllerReducer` lets the person navigate to any stage up to the saved stage (`apps/web/src/features/onboarding/state.ts:48-54`). Step 3's Back calls `navigate('workspace')` (`apps/web/src/features/onboarding/steps/assignment/assignment-step.tsx:258`).
- The step list does not match it. Each rail button is `disabled={number >= step}` (`apps/web/src/features/onboarding/shell/onboarding-shell.tsx:100`). `step` is the rail number of the screen being shown (`apps/web/src/features/onboarding/route.tsx:138-140`), not the saved progress. Once the person is on step 2, steps 3 and 4 are greyed out, even when the saved progress is Say Hello.
- The only way forward from step 2 is Continue, and Continue needs `confirmId` (`apps/web/src/features/onboarding/steps/workspace/use-workspace.ts:136`, `314-322`):
  - It is either a joined row among the first 20 loaded rows (`:135`) or `lastJoined`.
  - `lastJoined` is state in `WorkspaceAccount` (`apps/web/src/features/onboarding/steps/workspace/workspace-screen.tsx:30-33`), so it is lost when step 2 unmounts.
  - If the joined channel is not in the first 20 rows (for example, it was found by search), Continue stays off and the person is stuck on step 2.
- Reproduced with the reducer and the rail rule. With saved progress `verification`, going back to `assignment` and then `workspace` leaves rail steps 3 and 4 disabled. The reducer would still accept `navigate('verification')`.
- Fix: T4 enables each rail step that is not the current screen and is not past the saved progress. Step 2's Continue no longer depends on a channel (item 1).

**Why the server must change.** Today an assignment saves one conversation:

- The route reads one `externalConversationId` (`apps/core/src/control/server/routes/browser-onboarding-assignment.ts:77-118`).
- The service accepts one `conversationId` or `externalConversationId` (`apps/core/src/application/onboarding/assignment-service.ts:6-13`).
- The store installs the employee in that one conversation, sets the approver allowlist and edits the settings for it (`apps/core/src/adapters/storage/postgres/repositories/onboarding/assignment-store.postgres.ts:129-347`). The allowlist call, `replaceControlAllowlist`, requires the approver to be a member.
- The setup row keeps one `conversation_id` and `installation_id` (`apps/core/src/adapters/storage/postgres/schema/onboarding.ts:55-61`).
- Step 2 is also tied to a joined channel:
  - Connect only marks the workspace valid when the first page holds a joined channel (`workspace-store.postgres.ts:239-241`).
  - The status route only moves to `assignment` when `workspaceChoiceFingerprint` is set (`apps/core/src/control/server/routes/browser-onboarding-status.ts:146-155`).

No migration is needed (see the Rulings in Notes).

1. Step 2 only connects Slack.
   - **Server (T1).**
     - `PostgresOnboardingWorkspaceStore.connect` passes `validated: true` to `invalidateOnboardingChoices` once the credentials are identified and discovery returns at least one channel. It no longer checks `page.items.some(joined)`.
     - Keep the single discovery call, `empty()` and `persistPage`. A bot that sees no channel at all cannot be given work in step 3.
   - **Join keeps working in step 3 (T1 proves it).** Once the workspace is valid, `join` and `confirmOnly` get `null` from `invalidateOnboardingChoices` (`invalidation.ts:88-92`), so the setup version does not change. As a result:
     - several Join calls in a row with one `expectedVersion` succeed;
     - the assignment is not reset;
     - `AssignmentForm`, which is keyed by version, does not remount.
   - **Web (T4).**
     - Remove the step 2 channel section and its code:
       - `workspace-channels.tsx`;
       - in `use-workspace.ts`: the channel query, `join`, `refreshChannels`, `lastJoined`, `search`, `failedJoin` and the join retry;
       - the matching props in `workspace-screen.tsx`;
       - the `.workspace-channel*` rules in `workspace.css`.
     - Continue is enabled when Slack is connected, there are no unsaved token edits, nothing is pending and `status.step` is past `workspace`. It calls `navigate('assignment')`.
     - The connect toast becomes "Slack workspace connected. Continue to choose its channels."
     - `retryLast` and `retryLabel` keep only the connect retry.
   - **Edge cases.** A setup that was connected before T1 and never validated stays at step 2 until the person reconnects. This is acceptable, because the product keeps no legacy support.
   - **Tests.**
     - T1, Postgres integration case in `apps/core/test/integration/onboarding-workspace.postgres.integration.test.ts`:
       - Connect with a fake whose channels all have `is_member: false` saves a valid workspace (`workspaceVersion` is set).
       - Two Join calls in a row with the same `expectedVersion` both succeed and leave the version and the assignment fields unchanged.
       - Update existing cases that expected an unvalidated workspace after Connect. For example, "commits a pending workspace, employee service identity, encrypted credentials and projected settings together" expects `workspaceVersion: null` and a null `workspaceChoiceFingerprint` (`:250-252`).
     - T1 also updates the end-to-end checks in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` that expect a reload after Connect to stay on step 2. After T1, a reload resumes at step 3 ("Put Alex to work"). The case "connects Slack with guidance, resumes and reconnects…" says so at about `:616-625` ("no joined conversation means Step 2 is still the last valid step") and again at about `:704-712`. After the reload, expect step 3, then use the existing `openWorkspace()` helper to go back to step 2. That helper already clicks "Connect Workspace", which is enabled from step 3.
     - T4, end-to-end case in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts`: "connects Slack and continues to Assign Work without joining a channel". Empty the fake's joined set. After Connect, Continue is enabled. Clicking it shows "Put Alex to work", and no `conversations.join` call was made.
     - T4 also cleans up the step 2 end-to-end cases for the removed section:
       - Delete "keeps the Slack channel table ten rows tall…", "loads 20 Slack channels, then 10 more…", "searches Slack channels that are not loaded…", "joins a public channel found by search…" and "confirms a joined conversation on a later page…".
       - In "connects Slack with guidance, resumes and reconnects…", remove the paging and Join steps. Keep its connect, resume and reconnect checks.
       - Update the visual `capture()` flow, which scrolls to the "Slack channels" heading, and re-record the workspace baselines.

2. Step 3 pills with search, scroll loading and Refresh (T2).
   - **Move, don't copy.**
     - Move the channel list logic from `use-workspace.ts:80-153` into `apps/web/src/features/onboarding/channels/use-slack-channels.ts`. That logic covers:
       - the 350ms search pause;
       - the `useInfiniteQuery` with `{ cursor, limit }` page params (20 first, then 10);
       - the de-duplicated `choices`;
       - the empty-page pause with `keepSearching`;
       - `canScroll` and `loadMore`.
     - Move the sentinel `IntersectionObserver` from `workspace-channels.tsx:20-33` into `apps/web/src/features/onboarding/channels/use-load-on-scroll.ts`. It takes the scroll box as `root`.
     - Until T4, step 2 imports both from the shared folder, so only one copy exists. T4 deletes step 2's use of them.
   - **Pill component.** `apps/web/src/features/onboarding/channels/channel-pill.tsx` is one reusable pill built on the `Button` primitive.
     - It keeps the design's round pill with the ink fill when selected, and `aria-pressed`.
     - It has a `state` variant (`idle | joining | joined | needs-invite | failed`), plus a skeleton pill built on the `Skeleton` primitive.
     - Icons: `Hash` for public channels, `LockKeyhole` for private ones, `MessageCircle` for direct messages.
     - T3 uses the join states. In T2 a pill shows `joined` or `idle` from the list data.
   - **Picker.**
     - Rewrite `conversation-picker.tsx` on the shared hook. Keep the shared `SearchField` (`apps/web/src/ui/compositions/search-field.tsx`) with `maxLength={80}`.
     - The search text goes to the server as `query`. This replaces today's filter over loaded rows (`conversation-picker.tsx:33-36`).
     - The pill box is a focusable region named "Slack channel list", with `aria-busy` while fetching. The sentinel sits inside it.
     - The first load shows about 8 skeleton pills, and each next page shows 3 at the end.
     - Keep today's empty and paused texts and "Keep searching".
     - A failed page shows the error and "Retry channels" or "Retry channel page", as step 2 does today.
   - **Selection in T2.** T2 keeps today's single choice. Clicking a joined pill chooses it (`aria-pressed`), and pills that are not joined stay disabled. The chosen channel object is held in `AssignmentForm`, outside the list rows, so a search or a refresh never drops it. When the search hides the chosen pill, it is still shown first in the pill box. T3 changes this to several channels (item 6).
   - **Refresh channels.**
     - A `Button` with variant `outline`, the lucide `RefreshCw` icon and the text "Refresh channels", beside the section heading.
     - It refetches the current search and keeps the selection. It is disabled while fetching.
   - **Tests.**
     - New end-to-end file `apps/core/test/e2e/onboarding-channels.postgres.e2e.test.ts`, using `support/workspace-browser.ts`. Connect through step 2, then `page.goto('/ui/onboarding')` resumes at step 3, because T1 makes Connect move the saved step to `assignment`. Add a small `connectWorkspace(page)` helper to the support file.
     - Case "searches Slack channels as pills, loads more as the pill area scrolls and keeps selections on refresh":
       - 20 pills show.
       - Scroll the pill box to the end while the fake holds page 2 (`secondPageGate`): 3 skeleton pills show, then 30 pills. `.onboarding-content` `scrollTop` is still 0.
       - Type `project-11`: it shows from the last page without scrolling.
       - Choose a joined pill and press Refresh channels (the button contains an `svg`). The pill is still `aria-pressed="true"`.

3. Step 3 fits in the window (T2).
   - The desktop scroll container is `.onboarding-content` (`apps/web/src/features/onboarding/onboarding.css:311-315`). The shell is `100dvh` with hidden overflow.
   - Give the pill box a maximum height and `overflow-y: auto`. Start from `max-height: clamp(132px, 30dvh, 264px)` (the design uses 132px for its search list). Tune it until the check below passes with the approver fields open.
   - The member list already stops at 180px (`assignment.css:124-127`). Use the design's two-card grid (channels beside approver when there is room) and reduce section gaps if needed.
   - Below 768px the page keeps scrolling, as today (`assignment.css:178-196`). The pill box keeps its own maximum height there too.
   - **Test.** In `onboarding-channels.postgres.e2e.test.ts`, case "fits Assign Work in the window with the pill area scrolling inside":
     - For 1440x900 and 1920x1000, load 30 pills, select a joined channel, choose the approver and turn on "Limit replies" so the member list shows.
     - Check that `.onboarding-content` `scrollHeight <= clientHeight`.
     - Check that the bounding boxes of the heading and Continue lie inside the viewport.
     - Check that the pill box's `scrollHeight > clientHeight`.
   - T2 adds `conversations.members` and `users.info` to the fake in `workspace-browser.ts`, copying the shapes from the fake in `onboarding-assignment.postgres.e2e.test.ts:154-210`.
   - Re-record the changed assignment baselines in `apps/web/visual-baselines/assignment/` with `GANTRY_UPDATE_ONBOARDING_BASELINES=1` on Linux x64, and check them by eye.

4. Join all selected channels at once (T3).
   - **Selection.** Several pills can be selected, joined or not (the selection model is in item 6).
   - **Which pills need Join.**
     - A public channel (`kind === 'channel' && !isPrivate`) needs Join when the list says it is not joined.
     - A private channel or group conversation needs a membership check until one passes in this visit to step 3, whatever the list says. Slack lists these only once the bot is a member, so the list nearly always says joined. The bot can still be removed before Join, and the owner asked that private channels be checked when Join is pressed.
     - A direct message needs nothing.
   - **Join button.**
     - Its text is "Join selected channels (N)", where N is the number of selected pills that need Join or a check. It is disabled when N is 0 or a batch is running.
     - It processes those pills one request at a time, in selection order, through the existing `onboardingApi.joinChannel` with `expectedVersion: status.setup.version`.
     - Public channels send a normal join. Private channels and group conversations send `confirmOnly: true`, which is a membership check.
     - Keep one idempotency key per channel and intent, and reuse it on retry, as `use-workspace.ts:218-223` does today.
     - Put this logic in `apps/web/src/features/onboarding/channels/use-join-channels.ts`. It is new logic, not a copy of step 2's single Join, which T4 deletes.
   - **Result per pill.**
     - Each pill shows `joining`, then `joined` or a failure.
     - A failed membership check on a private channel or group conversation becomes `needs-invite`, with the `/invite @<employee name>` tip.
     - Any other failure becomes `failed`, with the server message in the pill's description (`aria-describedby`).
     - A polite status sums up the batch, for example "2 joined, 1 failed."
   - **Retry and refresh.**
     - Pressing Join again sends only the pills that still need Join or a check.
     - Refresh channels clears the passed checks, so private pills are checked again on the next Join. A private channel saved earlier and restored from status counts as checked, because the save already checked it.
     - **Restored channels whose privacy is unknown.** A channel restored from `status.conversations` has `isPrivate` unknown until a loaded or searched row with the same ID supplies it. That row's `isPrivate` then replaces the unknown value. While the value is unknown, a `kind: 'channel'` pill is treated like a private one: after a Refresh it needs a membership check (`confirmOnly`), never a public join. A check works for any channel. If such a check fails, the pill shows Failed with the server message ("The bot is not in this channel. Join the public channel or invite the bot, then retry."), because it may be public. Once its row loads, Join treats it by its real privacy.
     - **Test** (part of T3's "saves several channels with one approver and shows them again on return" in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`). After returning to step 3 with two saved channels, one of them not in the first loaded page, press Refresh channels. Join counts both restored pills. Press Join: both show Joined through `conversations.info`, and no `conversations.join` call is made. The assignment fake already rejects that endpoint.
     - No status refresh is needed after a batch, because the version does not change (item 1).
     - Joined results are merged into the shared hook's rows, as `joined.has(id)` does today.
   - **Continue.**
     - It is enabled once at least one selected pill is ready and the approver is valid.
     - Ready means: a public channel the list or Join reports as joined, a private channel or group conversation whose check passed, or a direct message.
     - Selected pills that are not ready are not saved. A line above the buttons says "N selected channels are not joined and will not be saved."
   - **Fake.** Add a `failJoin: Set<string>` to the fake in `workspace-browser.ts`.
   - **Test.** In `onboarding-channels.postgres.e2e.test.ts`, case "joins selected public channels in one batch and retries the ones that failed":
     - Put `project-1` in `failJoin`, select `team-support` and `project-1`, and press Join. `team-support` shows Joined and `project-1` shows Failed.
     - Clear `failJoin` and press Join again. `project-1` shows Joined.
     - Exactly 3 `conversations.join` calls were made, and the setup version is unchanged.

5. Private channels (T3).
   - With a bot token, Slack's `conversations.list` returns only the private channels the bot is already in (see the Ruling in Notes).
   - Under the pill box, step 3 says: "Private channels appear here after you invite the bot. In the Slack channel, type `/invite @<employee name>`, then press Refresh channels." The bot's Slack name is the employee name (`apps/core/src/channels/slack/setup-discovery.ts:109-117`).
   - **Fake.** Fix `conversations.list` in `workspace-browser.ts` so it leaves out `GPRIVATE1` unless the bot is a member, as real Slack does. Adjust any existing step 2 assertion that relied on seeing it.
   - **Test.** In `onboarding-channels.postgres.e2e.test.ts`, case "shows a private channel after the bot is invited and Refresh channels is pressed":
     - `private-project` is absent, and the tip with `/invite @Alex` is visible.
     - Set `slack.privateJoined = true` and press Refresh channels. The pill appears. Select it. Join shows a count of 1, even though the list reports the channel as joined.
     - Set `privateJoined = false` and press Join. The pill shows Needs invite, and Continue stays disabled if it is the only selected pill.
     - Set it to `true` again and press Join. The pill shows Joined.
     - A `conversations.info` call was made for `GPRIVATE1`, and no `conversations.join` call was made for it.

6. Save several channels (T1 server, T3 web).
   - **Request (T1).**
     - `POST /ui/api/onboarding/assignment` takes `externalConversationIds: string[]` instead of `externalConversationId`, with no fallback.
     - The route validates the setup and the account once, then checks the existing conversation for each ID. The checks in `resolveOnboardingAssignmentConversation` stay for the members route.
     - The service rule allows 1 to 10 IDs. Each is a non-empty string, trimmed and kept in order. Duplicates are `INVALID_REQUEST`.
     - The service input replaces `conversationId` and `externalConversationId` with `externalConversationIds`.
     - Update `OnboardingAssignmentRequest` in `browser-onboarding-contract.ts` and in `apps/web/src/features/onboarding/api-types.ts`. Update the OpenAPI operation (`openapi-onboarding-routes.ts:460-478`) and regenerate `packages/sdk/src/generated/openapi.ts` with `npm run generate --workspace @gantry/sdk`.
     - To keep the build green, T1 changes the one line in `assignment-step.tsx` that builds the body to `externalConversationIds: [conversation.id]`.
   - **Store (T1).**
     - Run the current single-channel steps once for each ID: check membership, save the conversation, set the approver allowlist, then enable or reuse the install with ID `onboarding-install:${setup.id}:${conversation.id}`.
     - A list that mixes a direct message with other conversations is `INVALID_REQUEST`. A direct message keeps today's automatic approver.
     - If the approver is not a member of a channel, turn `INVALID_CONTROL_ALLOWLIST` into `INVALID_REQUEST`: "<approver> is not a member of #<title>. Choose an approver who is in every selected channel, or remove that channel." Nothing is saved.
     - Dropped channels: list the agent's installs (`accounts.listConversationInstalls(appId, agentId)`). Disable each install whose ID starts with `onboarding-install:${setup.id}:` and that is active, has no thread and is not in the new list. This replaces the single `previousInstallation` logic at `:246-270`.
     - Settings: keep `OnboardingAssignmentSettingsEditor` and `editOnboardingAssignmentSettings` unchanged. Call the editor once for each selected channel, passing each returned document into the next call. Then, for each dropped install, call it again with the first selected channel, that install as `previousInstallation` and that install's conversation as `previousConversation`. Load the conversation with `conversations.getConversation(install.conversationId)`. Both arguments are required: the editor only disables a settings entry whose external ID matches `previousConversation.externalRef.value` (`onboarding-assignment-settings.ts:22-29`), and settings reconciliation would otherwise turn the dropped install back on (`apps/core/src/config/settings/desired-state-conversation-reconcile.ts:228-250`). If a dropped install's conversation is missing, stop with `CONFLICT` and save nothing. A repeat call for a conversation already in the document goes through the `configuredBefore && existingSettingsInstall` branch (`apps/core/src/config/settings/onboarding-assignment-settings.ts:59-66`). That branch only rewrites the reply list, the approvers and the install status, so repeating it is safe. Append one settings revision with the final document.
     - `setup.conversationId`, `installationId` and `installationCreatedByOnboarding` hold the values of the first ID. Say Hello and `validAssignment` stay unchanged.
     - `invalidateOnboardingChoices` adds the ordered list of conversation IDs to the assignment fingerprint (`invalidation.ts:61-81`). A save with the same first channel but a different set still bumps the version.
   - **Status (T1).**
     - Add `conversations: { id, title, externalConversationId, kind }[]` to `OnboardingStatusResponse` in the contract, the web `api-types.ts` and the OpenAPI status schema. Privacy is not included: Gantry does not store it (`Conversation` has no privacy field, `apps/core/src/domain/conversation/conversation.ts:11-21`), and asking Slack for every channel on each status read would add Slack calls to a request the page repeats often.
     - It lists the same set that the drop step manages: `setup.conversationId`, then the conversations of the active installs whose ID starts with `onboarding-install:${setup.id}:`, sorted by title. Each conversation appears once, and only conversations in the connected account are listed. An install that onboarding did not create, other than the first channel's, is never listed, so a channel removed in step 3 cannot come back on return.
     - `conversation` stays as the Say Hello channel, with the shared approver and reply list.
   - **Web (T3).**
     - `AssignmentForm` holds the selected channels as an ordered list of channel objects, outside the list rows, so a search or a refresh never drops them. Selected pills are shown first in the pill box, before the results, and the search never hides them.
     - Clicking a pill toggles it. An 11th selection is refused with "Choose up to 10 channels." in a polite status.
     - A direct message cannot be combined with other selections. Picking a direct message replaces the selection, and picking a channel removes a selected direct message.
     - `AssignmentForm` starts its selection from `status.conversations`.
     - The approver list loads the members of the first selected joined channel. When the first selected channel changes, the approver and reply list reset, as `choose` does today.
     - Save sends the selected IDs that are ready (item 4), in selection order. The success toast says "Channels and reply access saved."
     - T3 replaces T1's one-item list in `assignment-step.tsx`.
   - **Tests.**
     - T1 unit cases in a new `apps/core/test/unit/application/onboarding/assignment-service.test.ts`:
       - an empty list, 11 IDs, a duplicate after trimming and a non-string entry are each `INVALID_REQUEST`;
       - `[' C1 ', 'C2']` reaches the store as `['C1', 'C2']`.
     - T1 fingerprint case in `apps/core/test/unit/application/onboarding/invalidation.test.ts`.
     - T1 route decode case in `apps/core/test/unit/control/server/browser-onboarding.test.ts`: a body with an extra neutral field, `unexpectedField`, is rejected as an unknown key, and a body with `externalConversationIds` and no extra field is accepted.
     - T1 Postgres integration cases in `apps/core/test/integration/onboarding-assignment.postgres.integration.test.ts`, with only Slack faked:
       - Saving two channels gives two active onboarding installs and two settings entries with the approver and reply list. `setup.conversationId` is the first channel.
       - Re-saving with only the second channel disables only the first channel's onboarding install, sets `setup.conversationId` to the second and bumps the version.
       - An approver who is not in the second channel is refused with that channel's name, and nothing changes.
       - A direct message mixed with a channel is refused.
     - T3 end-to-end case in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`: "saves several channels with one approver and shows them again on return". Its fake gains a second joined channel.
       - Select two joined pills, choose the approver and press Continue.
       - The latest settings revision has both conversations installed, with the approver as control approver.
       - The Say Hello screen names the first channel.
       - Press Back. Both pills are pressed.
     - Update the existing assignment cases that send or check one conversation.

1 (continued: going back to step 2 and forward again). Go back and forward with the step list (T4).
   - `OnboardingShell` gets a `reached: OnboardingStep` prop.
     - A rail button is disabled when `number === step || number > reached`.
     - A rail button shows the check mark when `number < reached`.
   - `route.tsx` passes `onboardingScreens[controller.status.step].railStep ?? 1`. The reducer already refuses navigation past the saved stage, so this adds no new permission.
   - Change the step 3 description in the step list to "Choose its channels and approver."
   - **Test.** End-to-end case in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`: "returns to Connect Workspace from Say Hello and moves forward again with the step list".
     - Save an assignment, so Say Hello shows.
     - Click "Connect Workspace" in the step list. Step 2 shows "Slack connected".
     - "Assign Work" and "Say Hello" in the step list are enabled. Click "Say Hello" and step 4 shows.
     - Click "Assign Work". Step 3 shows the saved pills selected.

## Tasks

**T1 is done when**

- An assignment saves several channels with one approver and reply list, and re-saving disables only the dropped onboarding installs.
- Connect saves a valid workspace without a joined channel, and Join calls in step 3 keep the version.

**T2 is done when**

- Step 3 searches Slack and shows pills that load as the pill area scrolls, with placeholders and Refresh channels.
- Step 3 fits in a 1440x900 and a 1920x1000 window without scrolling the page.

**T3 is done when**

- One Join joins the selected public channels, checks the selected private ones and shows each pill's result. Join again retries the rest.
- A private channel appears after the bot is invited and Refresh is pressed.
- Several ready channels are saved with one approver and shown again on return.

**T4 is done when**

- Step 2 connects Slack and continues to step 3 without a channel.
- The step list goes back to step 2 and forward again to every reached step.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Save several channels on the server | Connect marks the workspace valid without a joined channel. The assignment route, service and store take `externalConversationIds` (1-10, in order). The store calls the unchanged settings editor once per channel and once per dropped install. The first ID stays the Say Hello channel. Dropped onboarding installs are disabled. An approver who is missing from a channel is refused with that channel's name. Status lists `conversations`: the first channel plus the onboarding installs. The contract, web types and OpenAPI are updated and the SDK is regenerated. The assignment body sends a one-item list. About 180 production lines and 270 test lines (about 450 in all), excluding generated output. | 1, 6 | `apps/core/src/control/server/routes/browser-onboarding-assignment.ts`, `apps/core/src/control/server/routes/browser-onboarding-status.ts`, `apps/core/src/control/server/routes/browser-onboarding-contract.ts`, `apps/core/src/control/server/openapi-onboarding-routes.ts`, `apps/core/src/application/onboarding/assignment-service.ts`, `apps/core/src/application/onboarding/invalidation.ts`, `apps/core/src/adapters/storage/postgres/repositories/onboarding/assignment-store.postgres.ts`, `apps/core/src/adapters/storage/postgres/repositories/onboarding/workspace-store.postgres.ts`, `apps/web/src/features/onboarding/api-types.ts`, `apps/web/src/features/onboarding/steps/assignment/assignment-step.tsx`, `packages/sdk/src/generated/openapi.ts` | New `apps/core/test/unit/application/onboarding/assignment-service.test.ts`; the fingerprint case in `apps/core/test/unit/application/onboarding/invalidation.test.ts`; the body-key case in `apps/core/test/unit/control/server/browser-onboarding.test.ts`; several-channel, dropped-channel, approver-not-member and direct-message-mix cases in `apps/core/test/integration/onboarding-assignment.postgres.integration.test.ts`; Connect-without-joined-channel and two-Joins-same-version cases, with the old unvalidated-after-Connect expectations updated, in `apps/core/test/integration/onboarding-workspace.postgres.integration.test.ts`; reload-after-Connect checks updated to resume at step 3 in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` (item 1); `npm run check:generated --workspace @gantry/sdk` | | no | |
| T2 | Channel pills with search and scrolling in step 3 | The channel list hook and the load-on-scroll hook move from step 2 into `features/onboarding/channels/`, and step 2 imports them. A reusable `ChannelPill` with state variants. The step 3 picker searches Slack, keeps today's single choice (shown first even when the search hides it) and scrolls inside a box with a maximum height. It shows placeholder pills and has Refresh channels with `RefreshCw`. The assignment baselines are re-recorded. About 230 production lines and 170 test lines (about 400 in all), excluding moved code and snapshots. | 2, 3 | `apps/web/src/features/onboarding/channels/*`, `apps/web/src/features/onboarding/steps/assignment/*`, `apps/web/src/features/onboarding/steps/workspace/use-workspace.ts`, `apps/web/src/features/onboarding/steps/workspace/workspace-channels.tsx`, `apps/web/visual-baselines/assignment/*` | New `apps/core/test/e2e/onboarding-channels.postgres.e2e.test.ts` cases "searches Slack channels as pills, loads more as the pill area scrolls and keeps selections on refresh" and "fits Assign Work in the window with the pill area scrolling inside"; the connect helper and the members and users fakes in `apps/core/test/e2e/support/workspace-browser.ts`; existing step 2 cases pass as updated by T1 | T1 | yes | |
| T3 | Several channels, Join and invite tip | Several pills can be selected: up to 10, selected first, a direct message only on its own, restored from `status.conversations`, and the approver taken from the first channel. A `useJoinChannels` hook in `features/onboarding/channels/` processes the selected pills one at a time. Public pills are joined. Private and group pills are always checked until a check passes. Each pill shows Joined, Needs invite or Failed, with a summary status, and Join again sends the rest. Continue saves only the ready pills, as a list. The private-channel `/invite @<employee name>` tip. The fake lists private channels only for members and can fail one join. About 240 production lines and 210 test lines (about 450 in all). If the plan check refuses the size, split the selection and save (item 6) from Join (items 4 and 5). | 4, 5, 6 | `apps/web/src/features/onboarding/channels/*`, `apps/web/src/features/onboarding/steps/assignment/*`, `apps/web/visual-baselines/assignment/*` | `apps/core/test/e2e/onboarding-channels.postgres.e2e.test.ts` cases "joins selected public channels in one batch and retries the ones that failed" and "shows a private channel after the bot is invited and Refresh channels is pressed"; "saves several channels with one approver and shows them again on return" in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`, whose fake gains a second joined channel; `failJoin` and member-only private listing in `apps/core/test/e2e/support/workspace-browser.ts`; existing assignment cases updated for the list | T2 | yes | |
| T4 | Step 2 connects only; step list follows saved progress | Deletes the step 2 channel section and its code. Continue goes to step 3 once Slack is connected and saved. The step list enables every reached step, and the step 3 description changes. The workspace baselines are re-recorded. About 120 added and 450 removed lines including tests, excluding snapshots; most of it is deletion. | 1 | `apps/web/src/features/onboarding/steps/workspace/*`, `apps/web/src/features/onboarding/shell/onboarding-shell.tsx`, `apps/web/src/features/onboarding/route.tsx`, `apps/web/visual-baselines/workspace/*` | "connects Slack and continues to Assign Work without joining a channel" in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts`, with the step 2 channel cases deleted or trimmed as listed in item 1; "returns to Connect Workspace from Say Hello and moves forward again with the step list" in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` | T3 | yes | |

New moving parts: none

## Notes

- **Order.** The parts run T1, then T2, then T3, then T4.
  - T2 and T3 share `steps/assignment/*` and `channels/*`. T2 and T4 share `steps/workspace/*`. Each later part waits through After.
  - T4 waits for T3, not only T2, so the default branch always has a way to join a public channel. Step 2's Join is removed only after step 3's Join is merged.
  - T1 owns the request and status shapes, the web types and the generated SDK. Its Postgres integration tests cover the path from route to store that T3 calls.
  - T1 updates the existing end-to-end checks that its Connect change breaks. Test paths can be shared between parts.
  - T2 builds the shared list and the pills. T3 builds several channels, Join and saving the list.
- **Design rules.**
  - Step 3 keeps the approved pill look: the design reference's round pills and today's `assignment.css:80-103`.
  - Follow the Roster, Tools (MCP) and Onboarding design language.
  - Build shared UI as reusable components with variants (`ChannelPill`).
  - Run unslop and simplify on the changed UI before review.
  - Each web part's pull request shows screenshots at 1440x900 and 375x812 of what it changed:
    - T2: pills loading and the pill box full;
    - T3: several selected, after Join with mixed results, and the private-channel tip;
    - T4: step 2 and the step list.
- **Proof.**
  - End-to-end tests run nightly, and the named cases in `apps/core/test/e2e/` are the proof for review.
  - Pull request CI runs T1's Postgres integration and unit tests.
  - The web app keeps its three onboarding unit tests and adds none. The pure rules (the ID list and the fingerprint) live in core and have unit tests there.
- Ruling: private channels can be selected only after the bot is invited - with a bot token, Slack's `conversations.list` returns only the private channels the bot is already in. Step 3 shows the `/invite @<employee name>` tip and Refresh channels, and public channels are selected and joined in one batch. No user token is used, because it would add a new permission and sign-in that the owner did not ask for.
- Ruling: Join sends the existing join request once per pill, one at a time, with no new batch endpoint - the store already locks the setup row on each Join, the version does not change once the workspace is valid, and one request at a time keeps Slack calls low.
- Ruling: a failed check on a private channel or group conversation shows Needs invite, and any other failure shows Failed with the server message - only an invite can fix the private case.
- Ruling: Continue saves only the selected channels that are ready, and says how many are left out - the owner said Continue is enabled once at least one selected channel is joined.
- Ruling: a restored channel with unknown privacy gets a membership check, never a public join, until its list row supplies the privacy - privacy is not stored in Gantry, and a check is safe for any channel.
- Ruling: Join always checks a selected private channel or group conversation until a check passes in this visit to step 3, even when the list says the bot is in it - the owner asked that private channels be checked when Join is pressed, and the bot can be removed after the list loads.
- Ruling: at most 10 channels per assignment - each saved channel costs Slack membership and member calls inside one save, and 10 stays well within Slack's per-minute limits while covering onboarding.
- Ruling: no migration - `setup.conversationId` and `installationId` keep the first selected channel for Say Hello and the step check. The full set is the agent's onboarding installs, found by their fixed ID prefix `onboarding-install:${setup.id}:`, and the fingerprint covers the ordered list. This avoids a new table for a list the installs already record.
- Ruling: the approver applies to every selected channel and must be a member of each - the picker lists the members of the first selected channel, and the server refuses a save with the name of the channel where the approver is missing. Loading the member list of every channel would multiply Slack calls.
- Ruling: a direct message is chosen on its own and keeps today's automatic approver - its approver is the other person in it, which cannot be shared with channels.
- Ruling: Say Hello uses the first selected channel in selection order - one conversation is enough to prove that the employee replies.
- Ruling: Connect still refuses a workspace where the bot sees no channel at all - with nothing to choose, step 3 cannot finish anyway.
- Ruling: the cause of "cannot go back to step 2" is a trap on step 2, not Back itself - Back and the reducer allow going back (`state.ts:48-54`). On step 2, the step list disables every later step (`onboarding-shell.tsx:100`, where `step` is the screen shown, from `route.tsx:138-140`). Continue needs a joined channel among the first 20 rows or `lastJoined`, which is lost when step 2 unmounts (`use-workspace.ts:135-136`, `314-322`, `workspace-screen.tsx:30-33`). Reproduced with the real reducer and the step list rule.
- Ruling: fix it by enabling every step up to the saved progress in the step list, and by letting step 2's Continue go on without a channel (T4) - the reducer already guards forward navigation, so the step list only needs to match it.
- Superseded: an earlier draft of this plan (2 parts, one channel per assignment, Join when a pill is clicked) was written before the owner's answers about several channels, the Join button and the pill area's maximum height.
