# Select Slack channels in Assign Work

5 parts · Risks: none · New moving parts: none

## What changes for you

- Step 2 only connects Slack. After you connect, Continue goes straight to step 3. You no longer choose or join a channel in step 2. (Source: owner request, 16 December 2026)
- Step 3 becomes the one place to add channels, using the pills you liked. The search asks Slack directly. The list loads 20 channels, then 10 more as you scroll, with grey placeholder pills while it loads. (Source: owner request, 16 December 2026)
- Clicking a pill selects it, and clicking it again removes it. You can select up to 10 channels. One Join button then joins all selected channels at once. Each pill shows its result: Joined, Needs invite or Failed. Press Join again to retry the rest. (Source: owner answers, 16 December 2026: "also give a join button and only after clicking it we will process all the selected channels to join")
- Slack only shows the bot a private channel after the bot is invited to it. So a private channel appears in the list only after someone types `/invite @<employee name>` in that channel in Slack and you press Refresh channels. Step 3 shows this tip. Public channels can be selected and joined in one batch.
- A pill that is waiting for an invite keeps checking on its own. Once the bot is invited in Slack, the pill turns Joined without a click and setup carries on. (Source: owner request, 16 December 2026: "for the 'needs invite channels' keep checking if user has invited the bot and make it also joining joined and continue the joining process")
- Each selected channel gets its own settings. The right panel lists the selected channels. Click one to choose its approver from that channel's members and who it can reply to. Each reply option has a tooltip that explains it. A "Same for all channels" switch copies one channel's settings to the others. (Source: owner request, 16 December 2026: "how will the user know which channel gets which approver. also give tooltips with explainers of what (who can it reply to options are)")
- Continue is enabled once at least one selected channel is joined and every joined channel has an approver. It saves each joined channel with its own settings. Say Hello uses the first channel you selected.
- The pill area has a maximum height and scrolls inside itself, so the whole of step 3 fits in the window without scrolling the page. A "Refresh channels" button with an icon reloads the list and keeps your selected pills. (Source: owner request, 16 December 2026: "make the pills UI section have a max height, so entire can be seen in the viewport itself instead of scrolling it beyond that, and let the pills have internal scrolling. give a refresh channels button with icon")
- From any later step, you can go back to step 2, then move forward again to any step you have already reached.

Design: docs/design/ONBOARD-3/ (602bb5e3f9c7e8cd0edb3e8cf97a2959f3bedcd0)

## Why

Today channels are chosen in two places: a table in step 2 and pills in step 3. Also, a person who goes back to step 2 can get stuck there. The later steps are greyed out in the step list, and Continue needs a joined channel that the list may not show.

## Done when

1. **After connecting Slack in step 2, Continue goes to step 3 without choosing or joining a channel, and from a later step the person can go back to step 2 and move forward again to every step already reached.**
2. **Step 3 shows Slack channels as pills, with a search that asks Slack. It loads 20 channels, then 10 more as the person scrolls the pill area, with placeholder pills while loading. A "Refresh channels" button with an icon reloads the list and keeps the selected pills.**
3. **The pill area has a maximum height and scrolls inside itself. The whole of step 3 (heading, search, pills, channel settings, Back and Continue) fits in a 1440x900 or 1920x1000 window without scrolling the page.**
4. **Clicking pills selects several channels. One Join button joins all selected channels at once. Each pill shows Joined, Needs invite or Failed, and pressing Join again retries the channels that are not joined. A private channel appears after the bot is invited in Slack and Refresh channels is pressed, and step 3 shows the `/invite` tip. A pill waiting for an invite keeps checking and turns Joined without a click once the bot is invited.**
5. **The right panel lists each selected channel. Clicking one shows its own approver, chosen from that channel's members, and its own "Who can it reply to?" setting, with a tooltip explaining each option. A "Same for all channels" switch copies one channel's settings to the others.**
6. **Continue saves each joined, selected channel with its own approver and reply setting. Coming back to step 3 shows them with their settings, and Say Hello uses the first selected channel.**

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
     - For 1440x900 and 1920x1000, load 30 pills, select a joined channel, choose the approver and choose "Selected people" so the member list shows.
     - Check that `.onboarding-content` `scrollHeight <= clientHeight`.
     - Check that the bounding boxes of the heading and Continue lie inside the viewport.
     - Check that the pill box's `scrollHeight > clientHeight`.
   - T2 adds `conversations.members` and `users.info` to the fake in `workspace-browser.ts`, copying the shapes from the fake in `onboarding-assignment.postgres.e2e.test.ts:154-210`.
   - Re-record the changed assignment baselines in `apps/web/visual-baselines/assignment/` with `GANTRY_UPDATE_ONBOARDING_BASELINES=1` on Linux x64, and check them by eye.

4. Join all selected channels at once, private channels and waiting for an invite (T3).
   - **Selection.**
     - Several pills can be selected, joined or not.
     - `AssignmentForm` holds the selected channels as an ordered list of channel objects, outside the list rows, so a search or a refresh never drops them. Selected pills are shown first in the pill box, before the results, and the search never hides them.
     - Clicking a pill toggles it. An 11th selection is refused with "Choose up to 10 channels." in a polite status.
     - A direct message cannot be combined with other selections. Picking a direct message replaces the selection, and picking a channel removes a selected direct message.
   - **Which pills need Join.**
     - A public channel (`kind === 'channel' && !isPrivate`) needs Join when the list says it is not joined.
     - A private channel or group conversation needs a membership check until one passes in this visit to step 3, whatever the list says. Slack lists these only once the bot is a member, so the list nearly always says joined. The bot can still be removed before Join, and the owner asked that private channels be checked when Join is pressed.
     - A direct message needs nothing.
   - **Join button.**
     - Its text is "Join selected channels (N)", where N is the number of selected pills that need Join or a check. It is disabled when N is 0 or a batch is running.
     - It processes those pills one request at a time, in selection order, through the existing `onboardingApi.joinChannel` with `expectedVersion: status.setup.version`.
     - Public channels send a normal join. Private channels and group conversations send `confirmOnly: true`, which is a membership check.
     - Keep one idempotency key per channel and intent, and reuse it on retry, as `use-workspace.ts:218-223` does today. A failed request records no receipt, so the same key can be sent again.
     - Put this logic in `apps/web/src/features/onboarding/channels/use-join-channels.ts`. It is new logic, not a copy of step 2's single Join, which T4 deletes.
   - **Result per pill.**
     - Each pill shows `joining`, then `joined` or a failure.
     - A failed membership check on a private channel or group conversation becomes `needs-invite`. The pill's caption is "Waiting for invite… checking", and the `/invite @<employee name>` tip shows below the pill box.
     - Any other failure becomes `failed`, with the server message in the pill's description (`aria-describedby`).
     - A polite status sums up the batch, for example "2 joined, 1 failed."
   - **Retry and refresh.**
     - Pressing Join again sends only the pills that still need Join or a check.
     - Refresh channels clears the passed checks, so private pills are checked again on the next Join. A private channel saved earlier and restored from status counts as checked, because the save already checked it.
     - **Restored channels whose privacy is unknown.** A channel restored from `status.conversations` has `isPrivate` unknown until a loaded or searched row with the same ID supplies it. That row's `isPrivate` then replaces the unknown value. While the value is unknown, a `kind: 'channel'` pill is treated like a private one: after a Refresh it needs a membership check (`confirmOnly`), never a public join. A check works for any channel. If such a check fails, the pill shows Failed with the server message ("The bot is not in this channel. Join the public channel or invite the bot, then retry."), because it may be public. Once its row loads, Join treats it by its real privacy.
     - No status refresh is needed after a batch, because the version does not change (item 1).
     - Joined results are merged into the shared hook's rows, as `joined.has(id)` does today.
   - **Waiting for an invite (owner change, 16 December 2026).**
     - While any selected pill is `needs-invite` and step 3 is mounted and visible, the same hook sends the membership check (`confirmOnly`) again for those pills. No click is needed.
     - Timing: every 5 seconds for the first minute after a pill enters `needs-invite`, then every 15 seconds.
     - The checks pause while `document.visibilityState` is `hidden` and run one check at once when the tab is visible again. They stop when no pill needs an invite, when the pill is removed from the selection, or when step 3 unmounts.
     - The checks share the one-request-at-a-time queue with the Join batch, so a check and a Join never run at the same time.
     - When a check passes, the pill goes straight to `joined` and the batch summary updates. If Continue was waiting only on that pill, it becomes enabled. While a check is in flight the pill keeps its "Waiting for invite… checking" caption, so it does not flicker every 5 seconds.
     - **Slack rate limits.** If a check returns HTTP 429, wait the `Retry-After` seconds, or 30 seconds when the header is missing, before the next check. T1 makes the server send that status and header (item 6), and T3 adds `retryAfterSeconds` to `OnboardingApiError` in `apps/web/src/features/onboarding/api.ts` from the response header.
     - A Failed pill (a public join that failed) is not checked again on its own; the person presses Join.
   - **Continue.**
     - It is enabled once at least one selected pill is ready and every ready channel's settings are valid (item 5).
     - Ready means: a public channel the list or Join reports as joined, a private channel or group conversation whose check passed, or a direct message.
     - Selected pills that are not ready are not saved. A line above the buttons says "N selected channels are not joined and will not be saved."
     - In T3, before T5 adds one row per channel, the settings card keeps today's single approver and reply fields. They load the members of the first ready channel and are saved for every ready channel, which is what "Same for all channels" does in T5. The server checks the approver in each channel and names the channel when they are missing.
   - **Private channels.**
     - With a bot token, Slack's `conversations.list` returns only the private channels the bot is already in (see the Ruling in Notes).
     - Under the pill box, step 3 says: "Private channels appear here after you invite the bot. In the Slack channel, type `/invite @<employee name>`, then press Refresh channels." The bot's Slack name is the employee name (`apps/core/src/channels/slack/setup-discovery.ts:109-117`).
   - **Fake.**
     - Add a `failJoin: Set<string>` to the fake in `workspace-browser.ts`.
     - Fix `conversations.list` there so it leaves out `GPRIVATE1` unless the bot is a member, as real Slack does. Adjust any existing step 2 assertion that relied on seeing it.
     - Add a `rateLimitOnce: string | undefined`. When it names a channel, the next `conversations.info` for it answers HTTP 429 with `Retry-After: 3`.
   - **Tests** in `apps/core/test/e2e/onboarding-channels.postgres.e2e.test.ts`:
     - "joins selected public channels in one batch and retries the ones that failed":
       - Put `project-1` in `failJoin`, select `team-support` and `project-1`, and press Join. `team-support` shows Joined and `project-1` shows Failed.
       - Clear `failJoin` and press Join again. `project-1` shows Joined.
       - Exactly 3 `conversations.join` calls were made, and the setup version is unchanged.
     - "shows a private channel after the bot is invited and Refresh channels is pressed":
       - `private-project` is absent, and the tip with `/invite @Alex` is visible.
       - Set `slack.privateJoined = true` and press Refresh channels. The pill appears. Select it. Join shows a count of 1, even though the list reports the channel as joined. Press Join: it shows Joined through `conversations.info`, and no `conversations.join` call is made for `GPRIVATE1`.
     - "joins a private channel on its own once the bot is invited":
       - Make `private-project` visible as above and select it. Set `privateJoined = false` and press Join. The pill shows "Waiting for invite… checking", and Continue stays disabled because it is the only selected pill.
       - Set `rateLimitOnce = 'GPRIVATE1'`. The next automatic check gets HTTP 429, and the check after it comes at least 3 seconds later (compare the times of the recorded `conversations.info` calls).
       - Set `privateJoined = true` and do not click. Within 20 seconds (`expect.poll`) the pill shows Joined, and Continue is enabled once the approver is chosen.
       - Wait 6 seconds more: no further `conversations.info` call is made for `GPRIVATE1`.
     - Restored channels, as part of T5's "saves each channel with its own settings and shows them again on return" in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`. After returning to step 3 with two saved channels, one of them not in the first loaded page, press Refresh channels. Join counts both restored pills. Press Join: both show Joined through `conversations.info`, and no `conversations.join` call is made. The assignment fake already rejects that endpoint.

5. Settings for each channel (T5; owner change, 16 December 2026).
   - **Panel.** The right card becomes "Channel settings", built as a reusable `ChannelSettingsList` in `apps/web/src/features/onboarding/steps/assignment/`.
     - It has one row per selected channel, in selection order.
     - Each row shows the channel's name, its approver's name or "Choose an approver", and its reply setting ("Everyone" or "N people").
     - A row whose channel is not ready shows "Join first" and cannot be opened.
     - A row that is ready but has no valid approver shows "Needs an approver".
     - The first row says "Say Hello channel".
   - **Opening a row.**
     - One row is open at a time. Clicking a row opens it, and the first ready row opens by default.
     - The open row shows today's `MemberFields` for that channel: the approver picked from that channel's members (the existing members route, keyed by channel), the reply setting and the member list.
     - Settings are kept per channel in `AssignmentForm` as a map from channel ID to `{ approver, restricted, replyIds }`. Opening another row never clears them.
     - Only the open row loads its members. A channel's member list is cached in React Query by channel, so reopening a row makes no new request.
   - **"Who can it reply to?" with tooltips.** The label replaces today's "Who may get replies?" (`member-fields.tsx:108`). Each option has an info button built on the shared `Tooltip` primitive (`apps/web/src/ui/primitives/tooltip.tsx`). The button is named "About <option>", and the same text is linked to the radio with `aria-describedby` for screen readers. The wording matches what the runtime does (`isTriggerAllowed` in `apps/core/src/platform/sender-allowlist.ts:294-338` with the conversation's sender list):
     - **Everyone in the channel.** "Anyone in this channel can message <employee name> and get a reply."
     - **Selected people.** "Only the people you tick can get a reply. <employee name> does not reply to messages from anyone else in this channel. The approver is always included."
     - The approver heading keeps its help text: "Signs off on <employee name>'s riskier actions in this channel. Pick a member of this channel."
   - **"Same for all channels".**
     - A `Switch` (the shared primitive) at the top of the card, off by default. It is on when restored settings are identical for every channel.
     - Turning it on copies the open row's approver and reply setting to every other selected channel. While it is on, changes in any row apply to all rows.
     - Turning it off keeps the current values, and each row is then edited on its own.
     - A copied approver is checked in each channel by the server on save. If they are not a member of a channel, the save is refused with that channel's name (item 6). The panel then opens that row and shows the message there.
   - **Continue** needs a valid approver for every ready channel (a direct message needs none).
   - **Layout.** The card keeps the fit check of item 3: the list of rows and the open row's member list each scroll inside a maximum height. Re-run the T2 fit case with an open row and "Selected people" on.
   - **Tests** in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` (its fake gains a second joined channel with different members):
     - "sets the approver and replies for each channel, with explainers and Same for all":
       - Select two channels. The panel shows two rows. Open the second row: its approver list shows only that channel's members.
       - Hover and focus the info button of each reply option. The tooltip text above shows (`getByRole('tooltip')`).
       - Choose different approvers for the two rows, set the second to "Selected people" and press Continue. The settings revision has a different control approver for each conversation, and the sender list is `*` for the first and the chosen people plus the approver for the second.
     - In the same case, go back to step 3, turn on "Same for all channels" with the first row open, and press Continue. If the copied approver is not in the second channel, the save is refused, the second row opens and the message names the channel. Choose a member there and Continue succeeds.
     - Extend the T2 fit case in `onboarding-channels.postgres.e2e.test.ts` to open a row with "Selected people" on.

6. Save each channel with its own settings (T1 server, T3 and T5 web).
   - **Request (T1).**
     - `POST /ui/api/onboarding/assignment` takes `channels: { externalConversationId, approverExternalUserId?, replyAllowedExternalUserIds }[]` instead of the single conversation, approver and reply fields, with no fallback.
     - The route accepts only the keys `expectedVersion`, `providerAccountId` and `channels`, and only those three keys in each entry. It validates the setup and account once, then checks the existing conversation for each entry. The checks in `resolveOnboardingAssignmentConversation` stay for the members route.
     - Service rule:
       - 1 to 10 entries, conversation IDs trimmed, non-empty and unique, kept in order;
       - each approver and reply ID matches today's `validUserId`;
       - each reply list is de-duplicated and sorted, as today.
       Anything else is `INVALID_REQUEST`.
     - Update `OnboardingAssignmentRequest` in `browser-onboarding-contract.ts` and in `apps/web/src/features/onboarding/api-types.ts`. Update the OpenAPI operation (`openapi-onboarding-routes.ts:460-478`) and regenerate `packages/sdk/src/generated/openapi.ts` with `npm run generate --workspace @gantry/sdk`.
     - To keep the build green, T1 changes the body built in `assignment-step.tsx` to a one-entry `channels` list with today's approver and reply list.
   - **Store (T1).**
     - Run the current single-channel steps once for each entry: check membership, save the conversation, set that entry's approver as the conversation's control allowlist, then enable or reuse the install with ID `onboarding-install:${setup.id}:${conversation.id}`.
     - A list that mixes a direct message with other conversations is `INVALID_REQUEST`. A direct message keeps today's automatic approver and ignores the sent one.
     - If an entry's approver is not a member of its channel, turn `INVALID_CONTROL_ALLOWLIST` into `INVALID_REQUEST`: "<approver> is not a member of #<title>. Choose a member of that channel." The response's error `details` carry `{ externalConversationId }`, so the panel can open that row. Nothing is saved.
     - Dropped channels: list the agent's installs (`accounts.listConversationInstalls(appId, agentId)`). Disable each install whose ID starts with `onboarding-install:${setup.id}:` and that is active, has no thread and is not in the new list. This replaces the single `previousInstallation` logic at `:246-270`.
     - Settings: keep `OnboardingAssignmentSettingsEditor` and `editOnboardingAssignmentSettings` unchanged. Call the editor once for each entry with that entry's approver and reply list (`'*'` when the list is empty), passing each returned document into the next call. Then, for each dropped install, call it again with the first entry, that install as `previousInstallation` and that install's conversation as `previousConversation`. Load the conversation with `conversations.getConversation(install.conversationId)`. Both arguments are required: the editor only disables a settings entry whose external ID matches `previousConversation.externalRef.value` (`onboarding-assignment-settings.ts:22-29`), and settings reconciliation would otherwise turn the dropped install back on (`apps/core/src/config/settings/desired-state-conversation-reconcile.ts:228-250`). If a dropped install's conversation is missing, stop with `CONFLICT` and save nothing. A repeat call for a conversation already in the document goes through the `configuredBefore && existingSettingsInstall` branch (`apps/core/src/config/settings/onboarding-assignment-settings.ts:59-66`), which only rewrites the reply list, the approvers and the install status, so repeating it is safe. Append one settings revision with the final document.
     - `setup.conversationId`, `installationId`, `installationCreatedByOnboarding` and `approverPersonId` hold the first entry's values. Say Hello and `validAssignment` stay unchanged.
     - `invalidateOnboardingChoices` fingerprints the ordered list of `{ conversationId, approverUserId, replyUserIds }` (`invalidation.ts:61-81`). A change to any channel's settings, or to the set, bumps the version.
   - **Slack rate limit (T1).**
     - In `SlackSetupDiscoveryClient`'s Slack call (`apps/core/src/channels/slack/setup-discovery.ts:236-262`), an HTTP 429 from Slack becomes `ApplicationError('RATE_LIMITED', 'Slack is busy. Gantry will check again shortly.')` carrying Slack's `Retry-After` seconds. Today any non-OK response becomes "Could not reach Slack".
     - Add an optional `retryAfterSeconds` to `ApplicationError` (`apps/core/src/application/common/application-error.ts`). The `RATE_LIMITED` case of the HTTP error mapper (`apps/core/src/control/server/http.ts:248-254`) sets the `Retry-After` header when it is present.
   - **Status (T1).**
     - Add `conversations: { id, title, externalConversationId, kind, approverExternalUserId, replyAllowedExternalUserIds }[]` to `OnboardingStatusResponse` in the contract, the web `api-types.ts` and the OpenAPI status schema. Build each entry with today's single-conversation logic (`browser-onboarding-status.ts:175-230`): the approver from that conversation's approvers, and the reply list from its settings entry's sender list.
     - Privacy is not included: Gantry does not store it (`Conversation` has no privacy field, `apps/core/src/domain/conversation/conversation.ts:11-21`), and asking Slack for every channel on each status read would add Slack calls to a request the page repeats often.
     - It lists the same set that the drop step manages: `setup.conversationId`, then the conversations of the active installs whose ID starts with `onboarding-install:${setup.id}:`, sorted by title. Each conversation appears once, and only conversations in the connected account are listed. An install that onboarding did not create, other than the first channel's, is never listed, so a channel removed in step 3 cannot come back on return.
     - `conversation` stays as the Say Hello channel.
   - **Web.**
     - T3: `AssignmentForm` starts its selection from `status.conversations`. Save sends the ready channels in selection order, each with the shared approver and reply list. T3 replaces T1's one-entry body.
     - T5: each entry carries its own row's settings, and the settings start from `status.conversations`.
     - The success toast says "Channels and reply access saved."
   - **Tests.**
     - T1 unit cases in a new `apps/core/test/unit/application/onboarding/assignment-service.test.ts`:
       - an empty list, 11 entries, a duplicate conversation after trimming, a non-string ID and an invalid approver are each `INVALID_REQUEST`;
       - `[{ externalConversationId: ' C1 ', … }, { externalConversationId: 'C2', … }]` reaches the store trimmed, in order, with sorted reply lists.
     - T1 fingerprint case in `apps/core/test/unit/application/onboarding/invalidation.test.ts`: changing only the second channel's approver changes the fingerprint.
     - T1 route decode case in `apps/core/test/unit/control/server/browser-onboarding.test.ts`: an extra neutral field, `unexpectedField`, at the top level or inside a `channels` entry is rejected as an unknown key. A body with only the allowed keys is accepted.
     - T1 Postgres integration cases in `apps/core/test/integration/onboarding-assignment.postgres.integration.test.ts`, with only Slack faked:
       - Saving two channels with different approvers and reply lists gives two active onboarding installs and two settings entries, each with its own control approver and sender list. `setup.conversationId` and `approverPersonId` belong to the first channel. Status returns both entries with their own settings.
       - Re-saving with only the second channel disables only the first channel's onboarding install, sets `setup.conversationId` to the second and bumps the version.
       - An approver who is not in their channel is refused with that channel's name and its ID in `details`, and nothing changes.
       - A direct message mixed with a channel is refused.
     - T1 Postgres integration case in `apps/core/test/integration/onboarding-workspace.postgres.integration.test.ts`: when Slack answers a membership check with 429 and `Retry-After: 7`, the join route answers 429 with `Retry-After: 7`.
     - T3 end-to-end case in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`: "saves several channels and shows them again on return". Its fake gains a second joined channel.
       - Select two joined pills, choose the approver and press Continue.
       - The latest settings revision has both conversations installed.
       - The Say Hello screen names the first channel.
       - Press Back: both pills are pressed.
     - T5 replaces that case with "saves each channel with its own settings and shows them again on return", which also checks that each restored row shows its own approver and reply setting.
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

- An assignment saves each of several channels with its own approver and reply list, and re-saving disables only the dropped onboarding installs.
- Status returns each saved channel with its own settings.
- Connect saves a valid workspace without a joined channel, Join calls in step 3 keep the version, and a Slack rate limit reaches the browser as 429 with `Retry-After`.

**T2 is done when**

- Step 3 searches Slack and shows pills that load as the pill area scrolls, with placeholders and Refresh channels.
- Step 3 fits in a 1440x900 and a 1920x1000 window without scrolling the page.

**T3 is done when**

- One Join joins the selected public channels, checks the selected private ones and shows each pill's result. Join again retries the rest.
- A private channel appears after the bot is invited and Refresh is pressed.
- A pill waiting for an invite keeps checking on its own and turns Joined without a click.
- Several ready channels are saved and shown again on return.

**T4 is done when**

- Step 2 connects Slack and continues to step 3 without a channel.
- The step list goes back to step 2 and forward again to every reached step.

**T5 is done when**

- Each selected channel has its own approver from its own members and its own reply setting, with tooltips on the reply options and a "Same for all channels" switch.
- Each channel is saved with its own settings and shown again with them on return.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Save each channel's settings on the server | Connect marks the workspace valid without a joined channel. The assignment route, service and store take `channels` (1-10, in order), each with its own approver and reply list. The store calls the unchanged settings editor once per channel and once per dropped install. The first channel stays the Say Hello channel. Dropped onboarding installs are disabled. An approver who is not in their channel is refused with that channel's name and ID. Status lists `conversations` with each channel's settings. A Slack 429 becomes `RATE_LIMITED` with a `Retry-After` header. The contract, web types and OpenAPI are updated and the SDK is regenerated. The assignment body sends a one-entry list. About 230 production lines and 300 test lines (about 530 in all), excluding generated output. If the plan check refuses the size, move the Connect change and the rate-limit mapping into their own part before this one. | 1, 6 | `apps/core/src/control/server/routes/browser-onboarding-assignment.ts`, `apps/core/src/control/server/routes/browser-onboarding-status.ts`, `apps/core/src/control/server/routes/browser-onboarding-contract.ts`, `apps/core/src/control/server/openapi-onboarding-routes.ts`, `apps/core/src/control/server/http.ts`, `apps/core/src/application/common/application-error.ts`, `apps/core/src/application/onboarding/assignment-service.ts`, `apps/core/src/application/onboarding/invalidation.ts`, `apps/core/src/adapters/storage/postgres/repositories/onboarding/assignment-store.postgres.ts`, `apps/core/src/adapters/storage/postgres/repositories/onboarding/workspace-store.postgres.ts`, `apps/core/src/channels/slack/setup-discovery.ts`, `apps/web/src/features/onboarding/api-types.ts`, `apps/web/src/features/onboarding/steps/assignment/assignment-step.tsx`, `packages/sdk/src/generated/openapi.ts` | New `apps/core/test/unit/application/onboarding/assignment-service.test.ts`; the fingerprint case in `apps/core/test/unit/application/onboarding/invalidation.test.ts`; the unknown-key cases in `apps/core/test/unit/control/server/browser-onboarding.test.ts`; per-channel settings, dropped-channel, approver-not-member and direct-message-mix cases in `apps/core/test/integration/onboarding-assignment.postgres.integration.test.ts`; Connect-without-joined-channel, two-Joins-same-version and 429-with-`Retry-After` cases, with the old unvalidated-after-Connect expectations updated, in `apps/core/test/integration/onboarding-workspace.postgres.integration.test.ts`; reload-after-Connect checks updated to resume at step 3 in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` (item 1); `npm run check:generated --workspace @gantry/sdk` | | no | |
| T2 | Channel pills with search and scrolling in step 3 | The channel list hook and the load-on-scroll hook move from step 2 into `features/onboarding/channels/`, and step 2 imports them. A reusable `ChannelPill` with state variants. The step 3 picker searches Slack, keeps today's single choice (shown first even when the search hides it) and scrolls inside a box with a maximum height. It shows placeholder pills and has Refresh channels with `RefreshCw`. The assignment baselines are re-recorded. About 230 production lines and 170 test lines (about 400 in all), excluding moved code and snapshots. | 2, 3 | `apps/web/src/features/onboarding/channels/*`, `apps/web/src/features/onboarding/steps/assignment/*`, `apps/web/src/features/onboarding/steps/workspace/use-workspace.ts`, `apps/web/src/features/onboarding/steps/workspace/workspace-channels.tsx`, `apps/web/visual-baselines/assignment/*` | New `apps/core/test/e2e/onboarding-channels.postgres.e2e.test.ts` cases "searches Slack channels as pills, loads more as the pill area scrolls and keeps selections on refresh" and "fits Assign Work in the window with the pill area scrolling inside"; the connect helper and the members and users fakes in `apps/core/test/e2e/support/workspace-browser.ts`; existing step 2 cases pass as updated by T1 | T1 | yes | |
| T3 | Several channels, Join, invite tip and waiting for an invite | Several pills can be selected: up to 10, selected first, a direct message only on its own, restored from `status.conversations`. A `useJoinChannels` hook in `features/onboarding/channels/` sends one request at a time. Public pills are joined, and private and group pills are checked until a check passes. Each pill shows Joined, Needs invite ("Waiting for invite… checking") or Failed, with a summary status, and Join again sends the rest. Pills waiting for an invite are checked again on their own (every 5 seconds, then every 15 after a minute, only while the tab is visible, waiting out `Retry-After` on a 429) and turn Joined without a click. `OnboardingApiError` gains `retryAfterSeconds`. Continue saves the ready pills as a list with the shared settings. The `/invite @<employee name>` tip. The fake lists private channels only for members, can fail one join and can rate-limit one check. About 300 production lines and 260 test lines (about 560 in all). If the plan check refuses the size, move the automatic checks into their own part after this one. | 4 | `apps/web/src/features/onboarding/channels/*`, `apps/web/src/features/onboarding/steps/assignment/*`, `apps/web/src/features/onboarding/api.ts`, `apps/web/visual-baselines/assignment/*` | `apps/core/test/e2e/onboarding-channels.postgres.e2e.test.ts` cases "joins selected public channels in one batch and retries the ones that failed", "shows a private channel after the bot is invited and Refresh channels is pressed" and "joins a private channel on its own once the bot is invited"; "saves several channels and shows them again on return" in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`, whose fake gains a second joined channel; `failJoin`, `rateLimitOnce` and member-only private listing in `apps/core/test/e2e/support/workspace-browser.ts`; existing assignment cases updated for the list | T2 | yes | |
| T4 | Step 2 connects only; step list follows saved progress | Deletes the step 2 channel section and its code. Continue goes to step 3 once Slack is connected and saved. The step list enables every reached step, and the step 3 description changes. The workspace baselines are re-recorded. About 120 added and 450 removed lines including tests, excluding snapshots; most of it is deletion. | 1 | `apps/web/src/features/onboarding/steps/workspace/*`, `apps/web/src/features/onboarding/shell/onboarding-shell.tsx`, `apps/web/src/features/onboarding/route.tsx`, `apps/web/visual-baselines/workspace/*` | "connects Slack and continues to Assign Work without joining a channel" in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts`, with the step 2 channel cases deleted or trimmed as listed in item 1; "returns to Connect Workspace from Say Hello and moves forward again with the step list" in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` | T3 | yes | |
| T5 | Settings for each channel | A reusable `ChannelSettingsList`: one row per selected channel with its approver and reply summary. Opening a row shows `MemberFields` for that channel's own members. Settings are kept per channel. "Who can it reply to?" options get `Tooltip` explainers. A "Same for all channels" `Switch` copies the open row to all. A refused save opens the named row. Save sends each channel's own settings, and restore fills each row from status. The assignment baselines are re-recorded. About 280 production lines and 200 test lines (about 480 in all), excluding snapshots. | 5, 6 | `apps/web/src/features/onboarding/steps/assignment/*`, `apps/web/visual-baselines/assignment/*` | "sets the approver and replies for each channel, with explainers and Same for all" and "saves each channel with its own settings and shows them again on return" (replacing T3's save case) in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`; the fit case in `apps/core/test/e2e/onboarding-channels.postgres.e2e.test.ts` extended with an open row | T3 | yes | |

New moving parts: none

## Notes

- **Order.** The parts run T1, then T2, then T3. T4 and T5 both wait for T3 and can run side by side.
  - T2 and T3 share `steps/assignment/*` and `channels/*`. T3 and T5 share `steps/assignment/*`. T2 and T4 share `steps/workspace/*`. Each later part waits through After.
  - T4 waits for T3, not only T2, so the default branch always has a way to join a public channel. Step 2's Join is removed only after step 3's Join is merged.
  - T1 owns the request and status shapes, the web types, the rate-limit response and the generated SDK. Its Postgres integration tests cover the path from route to store that T3 and T5 call.
  - T1 updates the existing end-to-end checks that its Connect change breaks. Test paths can be shared between parts.
  - T2 builds the shared list and the pills. T3 builds several channels, Join, the automatic checks and saving the list with shared settings. T5 makes the settings per channel.
- **Design rules.**
  - Follow `docs/design/ONBOARD-3/assign-work.html` and the approved pill look: the design reference's round pills and today's `assignment.css:80-103`.
  - Follow the Roster, Tools (MCP) and Onboarding design language.
  - Build shared UI as reusable components with variants (`ChannelPill`, `ChannelSettingsList`).
  - Keep all text at 12px or larger and meet WCAG AA contrast.
  - Run unslop and simplify on the changed UI before review.
  - Each web part's pull request shows screenshots at 1440x900 and 375x812 of what it changed:
    - T2: pills loading and the pill box full;
    - T3: several selected, after Join with mixed results, a pill waiting for an invite, and the private-channel tip;
    - T4: step 2 and the step list;
    - T5: the channel rows with one open, a tooltip shown, and "Same for all channels" on.
- **Proof.**
  - End-to-end tests run nightly, and the named cases in `apps/core/test/e2e/` are the proof for review.
  - Pull request CI runs T1's Postgres integration and unit tests.
  - The web app keeps its three onboarding unit tests and adds none. The pure rules (the channel list and the fingerprint) live in core and have unit tests there.
- Ruling: private channels can be selected only after the bot is invited - with a bot token, Slack's `conversations.list` returns only the private channels the bot is already in. Step 3 shows the `/invite @<employee name>` tip and Refresh channels, and public channels are selected and joined in one batch. No user token is used, because it would add a new permission and sign-in that the owner did not ask for.
- Ruling: Join sends the existing join request once per pill, one at a time, with no new batch endpoint - the store already locks the setup row on each Join, the version does not change once the workspace is valid, and one request at a time keeps Slack calls low.
- Ruling: a failed check on a private channel or group conversation shows Needs invite, and any other failure shows Failed with the server message - only an invite can fix the private case.
- Ruling: pills waiting for an invite are checked again every 5 seconds, then every 15 seconds after a minute, only while step 3 is open and the tab is visible, one request at a time and after any `Retry-After` - the owner asked that setup carry on once the bot is invited, and this keeps Slack calls low (owner change, 16 December 2026).
- Ruling: during an automatic check the pill keeps "Waiting for invite… checking" and then shows Joined, with no Joining flash - the check is the join step for a private channel, and a flash every 5 seconds would distract.
- Ruling: Failed public pills are not retried on their own - a failed join needs the person to look at the message, and repeating it could hit Slack's limits.
- Ruling: a Slack 429 becomes `RATE_LIMITED` with `Retry-After` - today every non-OK Slack response reads "Could not reach Slack", so the browser cannot tell how long to wait.
- Ruling: Continue saves only the selected channels that are ready, and says how many are left out - the owner said Continue is enabled once at least one selected channel is joined.
- Ruling: a restored channel with unknown privacy gets a membership check, never a public join, until its list row supplies the privacy - privacy is not stored in Gantry, and a check is safe for any channel.
- Ruling: Join always checks a selected private channel or group conversation until a check passes in this visit to step 3, even when the list says the bot is in it - the owner asked that private channels be checked when Join is pressed, and the bot can be removed after the list loads.
- Ruling: at most 10 channels per assignment - each saved channel costs Slack membership and member calls inside one save, and 10 stays well within Slack's per-minute limits while covering onboarding.
- Ruling: no migration - `setup.conversationId`, `installationId` and `approverPersonId` keep the first selected channel for Say Hello and the step check. The full set is the agent's onboarding installs, found by their fixed ID prefix `onboarding-install:${setup.id}:`. Each channel's approver and reply list live where they live today: its control approvers and its settings entry. The fingerprint covers the ordered list. This avoids a new table for data the installs and settings already record.
- Ruling: each channel has its own approver, picked from that channel's members, and its own reply setting - the owner chose settings per channel (16 December 2026) so it is clear which channel has which approver.
- Ruling: "Same for all channels" copies the open row, and a copied approver is checked by the server on save, which names the channel where they are missing - checking every channel's member list in the browser would multiply Slack calls.
- Ruling: the reply tooltips describe the runtime rule - with "Selected people", only messages from the listed people (always including the approver) start a reply, which is how `isTriggerAllowed` reads the conversation's sender list.
- Ruling: a direct message is chosen on its own and keeps today's automatic approver - its approver is the other person in it.
- Ruling: Say Hello uses the first selected channel in selection order - one conversation is enough to prove that the employee replies.
- Ruling: Connect still refuses a workspace where the bot sees no channel at all - with nothing to choose, step 3 cannot finish anyway.
- Ruling: the cause of "cannot go back to step 2" is a trap on step 2, not Back itself - Back and the reducer allow going back (`state.ts:48-54`). On step 2, the step list disables every later step (`onboarding-shell.tsx:100`, where `step` is the screen shown, from `route.tsx:138-140`). Continue needs a joined channel among the first 20 rows or `lastJoined`, which is lost when step 2 unmounts (`use-workspace.ts:135-136`, `314-322`, `workspace-screen.tsx:30-33`). Reproduced with the real reducer and the step list rule.
- Ruling: fix it by enabling every step up to the saved progress in the step list, and by letting step 2's Continue go on without a channel (T4) - the reducer already guards forward navigation, so the step list only needs to match it.
- Superseded: an earlier draft of this plan (2 parts, one channel per assignment, Join when a pill is clicked) was written before the owner's answers about several channels, the Join button, the pill area's maximum height, settings per channel and automatic invite checks.
