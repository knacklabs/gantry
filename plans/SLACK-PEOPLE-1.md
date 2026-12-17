# Show clear Slack names in onboarding

2 parts · Risks: none · New moving parts: none

## What changes for you

- Show each person’s real name, Slack display name, and photo when available.
- Exclude bots from approver and selected-people choices. If your Slack app does not have the Users permission yet, Slack does not say which members are bots. Until you add it, only the employee’s own bot is hidden.
- Keep existing Slack connections working and explain how to add the Users permission when names are unavailable.
- Only one new Slack permission is needed: Users (users:read), which lets Gantry see people's names and photos and tell which members are bots. It reads no email addresses. Everything else step 3 uses (listing, joining and checking channels, listing members, sending messages) is already granted. (Source: owner request, 17 December 2026: "also check if any permission needs to be updated for slack connection to access all these")

Design: docs/design/SLACK-PEOPLE-1/ (ed13552ea46cd55d46cdc68b084877398d151242)

## Why

People see Slack IDs instead of recognizable names and can select bots when assigning work.

## Done when

1. **The approver list, selected-people list, and channel summary show consistent, recognizable names.**
2. **Bots, including the employee’s own bot, do not appear in either people list. On a Slack app without the Users permission, only the employee’s own bot is hidden until the permission is added.**
3. **New Slack app installations request the Users permission, and the permission appears in setup.**
4. **Existing connections without the Users permission still connect, and the approver dropdown explains how to add it and reinstall the app.**

## Risks

Risks: none

## For the builders

### Done-when details

**Cause (found while planning).**

- Step 3 gets people from `GET /ui/api/onboarding/members` (`apps/core/src/control/server/routes/browser-onboarding-members.ts`). It calls `ConversationAdministrationService.listConversationMembers` (`apps/core/src/application/provider-conversations/conversation-administration-service.ts:257-288`).
- That method calls `resolveMemberDisplayName` once per member ID, in parallel (`:276-286`). This is one Slack `users.info` call per person, and it falls back to the raw ID (`|| externalUserId`).
- `resolveMemberDisplayName` (`apps/core/src/channels/conversation-membership-validation.ts:160-207`) calls `users.info`. Slack refuses it with `missing_scope`, because the app manifest never asks for `users:read`. `SLACK_APP_MANIFEST` in `apps/core/src/cli/slack-install-scopes.ts:25-31` lists only `SLACK_REQUIRED_BOT_SCOPES` and `SLACK_FEATURE_BOT_SCOPES`, and neither has `users:read`. The method swallows the error and returns `null`, so every person shows as an ID.
- `conversations.members` returns every member, bots included. Nothing filters them. In the owner's screenshot, the second ID is the employee's own bot user.
- The name order today is display name first (`:192-197`). The owner wants the real name first.
- The channel row summary uses `names.get(row.approver) || row.approver` (`apps/web/src/features/onboarding/steps/assignment/channel-settings-list.tsx:79-82`). `names` holds only members of channels opened in this visit (`use-channel-members.ts:47-56`). After a reload, rows not yet opened show raw IDs. Saved reply IDs not on a loaded page also show as IDs (the `recipients` fallback in `member-fields.tsx:63-68`).
- The e2e fakes answer `users.info` with a name (`apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts:212-218`, `apps/core/test/e2e/support/workspace-browser.ts:205-215`). So the tests never saw the missing scope.

1. Names in the approver list, the selected-people list and the channel summary.
   - **Server (T1).** `listConversationMembers` returns `{ members: OnboardingPerson[], nextCursor, namesStatus }`, where:
     - `OnboardingPerson` is `{ externalUserId, displayName, handle?, avatarUrl? }`;
     - `namesStatus` is `'shown' | 'needs_permission' | 'unavailable'`.
     - Name rules (one function in `apps/core/src/channels/slack/people-directory.ts`):
       - `displayName` is the first non-empty value of `profile.real_name`, `real_name`, `profile.display_name`, `name`. If none is set, it is the ID.
       - `handle` is `profile.display_name`, or else `name`. It is left out when it is empty or equals `displayName` ignoring case, so the web never shows "Alex Morgan @Alex Morgan".
       - `avatarUrl` is `profile.image_72`, only when it is an `https:` URL. Otherwise it is left out.
   - **People lookup by ID (T1).** Add `GET /ui/api/onboarding/people?providerAccountId=…&externalUserIds=U1,U2` (route key `people` in `ONBOARDING_ROUTES`). It returns `{ people: OnboardingPerson[], namesStatus }`.
     - It accepts 1 to 100 comma-separated IDs, each matching `^[UW][A-Z0-9]{2,20}$`. It rejects any other or repeated query key with `INVALID_REQUEST`, like the members route does.
     - It resolves the account with the existing `resolveWorkspace` in `browser-onboarding-assignment.ts`, exported for this use. A foreign or inactive account is refused, like the members route.
     - It uses the same people directory, so it adds no Slack calls when the directory is cached. Like the members route, it accepts the optional `refresh=1` key (item 4).
     - Put `handleOnboardingPeopleRoute` in `browser-onboarding-members.ts`, next to the members handler, and dispatch it in `browser-onboarding.ts`.
   - **Web (T2).** Show a person the same way everywhere, using shared components:
     - `PersonAvatar` and `PersonLabel` both live in `apps/web/src/ui/compositions/person-label.tsx`. `PersonAvatar` shows the photo, falling back to initials on a soft tint chosen from the ID. A person with no name shows a plain person icon.
     - `PersonLabel` shows the name first and `@handle` second. Its `stacked` variant is for the picker and its trigger; its `inline` variant is for the reply list and the row summary.
     - A person whose `displayName` equals the ID shows "Slack member" with the code as secondary text.
   - **Approver picker (T2).** A searchable `PersonPicker` replaces the Radix `Select` in `member-fields.tsx`:
     - The trigger keeps `role="combobox"` with the accessible name "Approver". Each option keeps `role="option"` with the person's name as its accessible name, and the `@handle` joined through `aria-describedby`. The existing e2e selectors (`getByRole('combobox', { name: 'Approver' })`, `getByRole('option', { name: 'Alex Morgan', exact: true })`) keep working.
     - The search box ("Search by name or @name") matches the name or the handle, ignoring case. While a search has text and more pages exist, the picker loads the next pages on its own, up to 10 pages.
     - The keyboard works: arrow keys, Home, End, Enter and Escape. Focus returns to the trigger on close.
     - The footer reads "N people · bots and apps are not listed", where N counts the people loaded so far (Slack gives no total). "Show more" loads the next page while more pages exist.
     - Selected people rows use `PersonAvatar` and the inline `PersonLabel`. Their search also matches the handle. The approver keeps the "Approver" tag.
     - Saved reply IDs are shown only through the merged `people` map. Today's `recipients` fallback in `member-fields.tsx:63-68` adds every saved ID missing from the loaded members. It is replaced: a saved ID shows only after a members page or the people lookup returned it. While its lookup is still loading, it shows as "Slack member" with its code. If the lookup failed, it also stays shown with its code, so nothing disappears on a network error (item 2 covers bots).
   - **Channel row summary (T2).** `ChannelSettingsList` takes `people: Map<string, OnboardingPerson>` instead of `names`. It shows the approver's small avatar and name.
     - The map merges every loaded members page for the account with one `onboardingApi.people` lookup. That lookup covers the saved approvers and reply IDs of all selected rows that are not on a loaded page.
     - The lookup is one React Query keyed by account and the sorted missing IDs, with `staleTime: Infinity`. It is skipped when nothing is missing.
     - Its query function splits the sorted missing IDs into chunks of at most 100 (the route's limit). It sends them one after another and merges the people and the most severe `namesStatus` (`needs_permission`, then `unavailable`, then `shown`). Ten channels with many saved reply people never exceed the route limit. With a warm directory, the extra chunks cost no Slack calls.
   - **Edge cases.**
     - A page where every member is a bot comes back empty but has a `nextCursor`. The web loads the next page on its own while the loaded list is empty and more pages exist, so the person never sees "No members were found" next to "Load more".
     - A photo that fails to load falls back to initials. Use `referrerPolicy="no-referrer"` on the image.
     - The web has no Content Security Policy today (no `img-src` in `apps/core` or `apps/web`), so Slack photo URLs load without a header change.
     - Long names and handles are cut with an ellipsis, and the full text stays in the accessible name.
   - **Tests.**
     - T1: unit cases in the new `apps/core/test/unit/channels/slack-people-directory.test.ts`, with only `fetch` faked:
       - The name rules as a table: real name first; the handle only when it differs; the ID as a last resort; `https:` photos only.
       - Two describe calls for the same account make one `users.list` walk (two pages through `cursor`) and no `users.info`.
       - An ID missing from a cached directory costs one `users.info` call, and the result is cached.
       - Two describe calls made at the same time share one directory load.
     - T1: route cases in `apps/core/test/unit/control/server/browser-onboarding.test.ts`. "returns human names for only the requested member page and preserves its cursor" now mocks one `describeMembers` call per page and checks `handle`, `avatarUrl` and `namesStatus`. The people route has:
       - a valid lookup;
       - 101 IDs, a malformed ID and an unknown key, each `INVALID_REQUEST`;
       - a foreign account, refused before any Slack call. Add `people` to the existing members/assignment account table (about line 1090);
       - `refresh=1` on both routes reaches the directory as a refresh.
     - T1: delete the two `resolveMemberDisplayName` cases in `apps/core/test/unit/channels/conversation-membership-validation.test.ts` (about lines 85-140). Their behaviour moves to the new file.
     - T2: end-to-end case in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`, "shows people by name, @name and photo, searches the approver list and names saved approvers in every channel row":
       - The fake's `users.list` gives Alex Morgan (`display_name: 'alex'`, an `image_72` on `https://avatars.slack-edge.com/…`), Priya Raman (`display_name: 'priya'`, no photo) and Sam Rivera (handle equal to the name). `page.route('https://avatars.slack-edge.com/**')` answers with a small PNG, so no real network is used.
       - Open the approver picker. The "Alex Morgan" option has the description "@alex" and an image with the fake URL. "Priya Raman" shows the initials "PR". "Sam Rivera" has no handle text.
       - Type "pri". Only "Priya Raman" is left. Choose her. The trigger shows "Priya Raman" and "@priya".
       - Choose "Selected people". Each checkbox's label is the plain name.
       - Save, then reload the page (`openAssignment()`). Before any row is opened, the second row's summary already reads "Priya Raman · 2 people".
       - Count `slackCalls`: the whole visit makes exactly one `users.list` walk.
     - T2: end-to-end case in the same file, "names more than 100 saved people across channels after a reload":
       - The fake's `users.list` and the second channel's members gain 105 generated people (`UFILL0000`-`UFILL0104`, real names "Person 0" to "Person 104").
       - Save through `onboardingApi.assign`: the first channel with approver `UAPPROVER` and reply list `UREPLIER`, and the second with approver `USECOND` and the 105 generated people.
       - Reload step 3. Record `/ui/api/onboarding/people` requests with `page.on('request')`. There are exactly two, each with at most 100 IDs, and both answer 200.
       - Before either row is opened, the summaries read "Alex Morgan · 2 people" and "Priya Raman · 106 people".

2. No bots in either list.
   - **Server (T1).** The people directory removes these from every members page and every people lookup, keeping the order of the rest:
     - users with `is_bot: true`;
     - users with `deleted: true`;
     - `USLACKBOT`;
     - the employee's own bot user, the `user_id` from `auth.test`.
   - `auth.test` needs no extra permission. Call it once per cached directory entry. That way the employee's own bot is hidden even when the Users permission is missing.
   - **Saved people (T2).** The web has no bot rule of its own, but saved settings can still hold a bot: `restoredSettings` (`channel-settings.ts:14-27`) restores reply IDs unchanged, and the old fallback in `member-fields.tsx:63-68` shows them. So:
     - A saved reply ID that a successful people lookup (HTTP 200, any `namesStatus`) asked for but did not return is a filtered member: a bot, a removed person, Slackbot or the employee's own bot.
     - When the lookup settles, `AssignmentForm` removes those IDs from each row's `replyIds`. They show in no list, the row summary does not count them, and the next Continue saves without them. This needs no migration, because it only edits the form state that Continue already sends.
     - If the lookup fails, the IDs are kept, as above.
     - A saved approver who is filtered is not removed. It keeps the Ruling below: the row shows its code until a person is chosen.
   - **Limit.** Without the Users permission, Slack gives no way to tell other bots from people. `conversations.members` returns plain member IDs, and `bots.info` needs a different bot ID. So on a connection without the permission, only the employee's own bot is hidden, and the hint from item 4 tells the person how to fix it. Item 2 holds fully once the permission is granted, which every new install requests (item 3).
   - **Tests.**
     - T1: unit cases in `slack-people-directory.test.ts`: a bot, a deleted user, `USLACKBOT` and the `auth.test` user are removed, and the order of the rest is kept.
     - T1: the Slack fake in `onboarding-assignment.postgres.e2e.test.ts` throws on any endpoint it does not know, so it gains `auth.test` (answering `user_id: 'UBOTSELF1'`) and `users.list` handlers. It keeps `users.info` for directory misses.
     - T1: end-to-end case in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`, "hides bots, removed people and the employee's own bot from the approver and reply lists":
       - The fake's first members page adds `UBOTSELF1` (the `auth.test` `user_id`), `UOTHERBOT` (`is_bot: true`), `UGONE0001` (`deleted: true`) and `USLACKBOT`.
       - The approver options are exactly the people.
       - After choosing "Selected people", the checkboxes are exactly the people.
       - This case runs against today's `Select`. T2 keeps the same roles, so it stays green after T2.
     - T2: end-to-end case in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts`, "keeps bots out of saved selected people after a reload":
       - Save an assignment through `onboardingApi.assign` in `page.evaluate`, as `onboarding-verification.postgres.e2e.test.ts:266` does. Its reply list is `UAPPROVER`, `UREPLIER`, `UBOTSELF1` and `UOTHERBOT`, which the fake lists as members.
       - Reload step 3 (`openAssignment()`). Before the row is opened, its summary reads "Alex Morgan · 2 people".
       - Open the row. The "Selected people" checkboxes are exactly Alex Morgan and Sam Rivera.
       - Press Continue. The saved settings' sender list for that channel is exactly `UAPPROVER` and `UREPLIER`.

3. New installs ask for the Users permission.
   - **T1.** In `apps/core/src/cli/slack-install-scopes.ts`:
     - Add `SLACK_PEOPLE_BOT_SCOPES = ['users:read'] as const`.
     - `SLACK_APP_MANIFEST.oauth_config.scopes.bot` and `formatSlackBotScopes()` become required, then feature, then people scopes.
     - `missingSlackBotScopes().feature` includes the people scopes, so `slackBotScopeWarning` and the "Optional bot scopes" line of `slackSetupNoteText` name `users:read`.
     - `slackManifestPermissionGroups()` gains a third group:
       - title "People's names and photos";
       - description "See the names and photos of people in your channels, so you can choose an approver by name.";
       - scopes `['users:read']`.
     - `slackCreateManifestUrl` and the "See what it sets up" drawer pick these up with no other change (`setup-discovery.ts:107`, `browser-onboarding-status.ts:46`, `slack-drawers.tsx`).
     - Update the scope list and add a short `users:read` paragraph in `docs/operations/slack-app-install.md`.
   - **Tests.**
     - T1: in `apps/core/test/unit/cli/slack.test.ts`, the manifest case (about line 129) expects `[...SLACK_REQUIRED_BOT_SCOPES, ...SLACK_FEATURE_BOT_SCOPES, ...SLACK_PEOPLE_BOT_SCOPES]`. Add a case that the permission groups end with the people group holding `users:read`.
     - T1: in the end-to-end case "connects Slack with guidance, resumes and reconnects" in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` (about lines 170-260):
       - Expect the manifest's `oauth_config.scopes.bot` to contain `users:read`.
       - Expect the drawer to show the heading "People's names and photos". The existing loop over `slackPermissionGroups` then checks `users:read` in the drawer.

4. Old connections still connect, and the approver picker explains the fix.
   - **Still connects.** `users:read` is never added to `SLACK_REQUIRED_BOT_SCOPES`, so `slackBotScopeFailure` (used in `setup-discovery.ts:286` and `validateSlackBotScopeHeader`) never refuses a token without it.
     - T1 test: in `slack.test.ts`, `slackBotScopeFailure` is `undefined` for a header with only the required scopes, and `slackBotScopeWarning` names `users:read`.
     - T1 test: in `apps/core/test/unit/cli/slack-reaction-install.test.ts`, "accepts messaging access without reactions and gives reauthorization advice" (about line 63) expects no warning once `reactions:write` is added. That is no longer true while `users:read` is missing. Add `...SLACK_PEOPLE_BOT_SCOPES` to its full-scope header. The `slack.test.ts` warning case near line 193 still matches `files:read`, so leave it.
   - **Detecting the missing permission (T1).** When `users.list` answers `{ ok: false, error: 'missing_scope' }`, the directory reports `namesStatus: 'needs_permission'` and returns the IDs as people:
     - each has `displayName` equal to the ID;
     - the employee's own bot is still removed through `auth.test`.
     - Any other failure (HTTP error, `ratelimited`, timeout, bad payload) gives `'unavailable'` with the same ID fallback, and logs `MEMBER_NAMES_UNAVAILABLE` without the token. `'unavailable'` is never cached.
     - `'needs_permission'` is cached for 60 seconds, so paging and searching do not send a burst of failing `users.list` calls. The members and people routes accept an optional `refresh=1` query key. It ignores the cached directory and the cached `'needs_permission'`, asks Slack again, and stores the new result in their place for later requests. "Check again" sends it, so names appear right after the person reinstalls the app, with no restart. A reinstall usually keeps the same bot token.
     - The `auth.test` user ID is cached on its own for 10 minutes. It does not depend on the Users permission.
   - **Hint (T2).** A reusable `PeopleNamesHint` in `steps/assignment/` sits above the approver picker when `namesStatus` is `'needs_permission'`. Its copy is plain English, from the design:
     - The title is "Slack is not sharing names with Gantry yet".
     - The intro is "So people show as Slack member codes. To see their names and photos:".
     - The steps are: (1) "Open your Slack app's settings and go to OAuth & Permissions." (2) "Under Bot Token Scopes, add users:read (the Users permission)." (3) "Click Reinstall to Workspace, then come back and press Check again."
     - There are two actions:
       - "Open Slack app settings" opens `https://api.slack.com/apps` in a new tab with `rel="noreferrer"`;
       - "Check again" refreshes the whole account, not only the open channel:
         - It first sends the open channel's members request with `refresh=1`. On the server, `refresh` replaces the cached entry for the account: a new directory, or a new 60-second `needs_permission`. It does not just skip the cache for one request.
         - It then calls `queryClient.resetQueries` for every query under `['onboarding', 'members', accountId]` and `['onboarding', 'people', accountId]`. Channels opened earlier drop their old pages and load again from the refreshed cache when they are shown. Their old codes and `namesStatus` also leave the shared `people` map.
         - `namesStatus` for the hint comes from the open channel's own members query, so a stale status from another channel cannot show the note.
     - Use `role="note"`, not `role="alert"`, so it does not interrupt a screen reader on every page load.
     - When `namesStatus` is `'unavailable'`, show one help line instead: "Slack did not send names just now." It has the same "Check again" button.
     - The picker footer for `'needs_permission'` reads "Alex itself is not listed. Other bots are hidden once Slack shares names.", using the employee's name.
   - **Tests.**
     - T1: unit cases in `slack-people-directory.test.ts`:
       - `missing_scope` from `users.list` gives `'needs_permission'` with ID people and without the `auth.test` user;
       - a 429 gives `'unavailable'`, and the next call asks `users.list` again;
       - within 60 seconds a second call after `missing_scope` makes no `users.list` call, and a call with `refresh` makes one;
       - the `auth.test` user ID is reused across calls without the Users permission.
     - T2: end-to-end case in `apps/core/test/e2e/onboarding-channels.postgres.e2e.test.ts`, "connects without the Users permission and the approver list explains how to add it". It uses `workspaceBrowser()`, whose `auth.test` fake grants only `SLACK_REQUIRED_BOT_SCOPES`:
       - Set the new fake switch `slack.usersPermission = false`, so `users.list` answers `missing_scope`. Add `UBOT12345` (the fake's `auth.test` `user_id`) to its members.
       - Connect through the page. It succeeds, which proves an install without the permission still connects.
       - Select and join a channel, then open its row.
       - The note "Slack is not sharing names with Gantry yet" shows the text `users:read` and a link to `https://api.slack.com/apps`.
       - The picker options are "Slack member" entries with codes, and none is `UBOT12345`.
       - Join a second channel and open its row. It also shows the note and codes.
       - Set `slack.usersPermission = true` and press "Check again" in the second channel. The options now show names, and the note is gone.
       - Open the first channel's row again. Its options show names and no note, without another "Check again".

## Tasks

**T1 is done when**

- Members pages and the people lookup return each person's real name, @name and photo, with bots, removed people, Slackbot and the employee's own bot left out, using one cached directory per account instead of one call per person.
- New installs ask for `users:read`, and setup lists it as "People's names and photos".
- A connection without `users:read` still connects, and its members pages say the permission is missing.

**T2 is done when**

- The approver picker is searchable and shows each person's photo or initials, name and @name. The selected-people list and every channel row show the same names, also after a reload and with more than 100 saved people.
- Saved selected people that are bots are hidden after a reload and dropped on the next save.
- Without the Users permission, the picker explains in plain words how to add it and reinstall. "Check again" shows names once it is fixed, in every channel already opened.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | People names from Slack, without bots | `SLACK_PEOPLE_BOT_SCOPES` with `users:read` goes into the manifest, the scope text and a third permission group, and is never required. A new `people-directory.ts` in `channels/slack/` holds the name rules; the bot, deleted, Slackbot and own-bot filter (through `auth.test`); a per-account `users.list` directory with single flight, a 10-minute cache on success, a 60-second cache of `needs_permission`, a separate `auth.test` cache and a `refresh` bypass; `users.info` only for IDs the directory lacks; and `missing_scope` read as `needs_permission`. The cache object is held per runtime storage in `browser-conversation-members.ts` and passed into the validator. The validator's `resolveMemberDisplayName` becomes `describeMembers`, one call per page. The members response gains `handle`, `avatarUrl` and `namesStatus`. A new `GET /ui/api/onboarding/people` lookup. Contract, OpenAPI, web `api-types.ts`, `onboardingApi.people`, the regenerated SDK and the install doc. The e2e Slack fakes answer `users.list`. About 270 production lines and 300 test lines. | 2, 3 | `apps/core/src/cli/slack-install-scopes.ts`, `apps/core/src/channels/slack/people-directory.ts`, `apps/core/src/channels/conversation-membership-validation.ts`, `apps/core/src/application/provider-conversations/conversation-administration-service.ts`, `apps/core/src/control/server/routes/browser-conversation-members.ts`, `apps/core/src/control/server/routes/browser-onboarding-members.ts`, `apps/core/src/control/server/routes/browser-onboarding-assignment.ts`, `apps/core/src/control/server/routes/browser-onboarding.ts`, `apps/core/src/control/server/routes/browser-onboarding-contract.ts`, `apps/core/src/control/server/openapi-onboarding-routes.ts`, `packages/sdk/src/generated/openapi.ts`, `apps/web/src/features/onboarding/api-types.ts`, `apps/web/src/features/onboarding/api.ts`, `docs/operations/slack-app-install.md` | New `apps/core/test/unit/channels/slack-people-directory.test.ts` (name rules, one directory walk, miss lookup, single flight, bot filtering, `missing_scope`, 429, no caching of failures); the members and people route cases in `apps/core/test/unit/control/server/browser-onboarding.test.ts`; the name cases removed from `apps/core/test/unit/channels/conversation-membership-validation.test.ts`; manifest, permission group, still-connects and warning cases in `apps/core/test/unit/cli/slack.test.ts`; the full-scope header in `apps/core/test/unit/cli/slack-reaction-install.test.ts`; `apps/core/test/unit/control/openapi.test.ts` if it lists routes; end-to-end "hides bots, removed people and the employee's own bot from the approver and reply lists" in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` (item 2); "connects Slack with guidance, resumes and reconnects" extended in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` (item 3); `auth.test` and `users.list` added to the fake in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` and `users.list` to `apps/core/test/e2e/support/workspace-browser.ts`; `npm run check:generated --workspace @gantry/sdk` | | yes | |
| T2 | Searchable approver picker with names and photos | Reusable `Avatar` and `Popover` primitives on the `radix-ui` package the app already uses. `PersonAvatar` and `PersonLabel` (`stacked` and `inline` variants) and a searchable `PersonPicker` (combobox and listbox roles, keyboard, auto-load while searching, count footer) in `ui/compositions/`. `member-fields.tsx` uses the picker and shows avatars in "Selected people". `PeopleNamesHint` covers a missing permission and unavailable names, with "Check again". `use-channel-members.ts` returns a `people` map that merges member pages with one people lookup for saved IDs. The lookup is sent in chunks of at most 100. The hook passes on the open channel's `namesStatus`, loads past pages that are empty, and gives an account-wide "Check again" reset. Saved reply IDs show only once returned, and filtered ones are dropped from the form. `ChannelSettingsList` shows the avatar and name in each row summary. The assignment baselines are re-recorded. About 380 production lines and 200 test lines, excluding snapshots. | 1, 2, 4 | `apps/web/src/ui/primitives/avatar.tsx`, `apps/web/src/ui/primitives/popover.tsx`, `apps/web/src/ui/compositions/person-label.tsx`, `apps/web/src/ui/compositions/person-picker.tsx`, `apps/web/src/features/onboarding/steps/assignment/*`, `apps/web/visual-baselines/assignment/*` | End-to-end "shows people by name, @name and photo, searches the approver list and names saved approvers in every channel row" and "names more than 100 saved people across channels after a reload" in `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` (item 1); "keeps bots out of saved selected people after a reload" in the same file (item 2); end-to-end "connects without the Users permission and the approver list explains how to add it" in `apps/core/test/e2e/onboarding-channels.postgres.e2e.test.ts` (item 4), with `usersPermission` and the `UBOT12345` member added to `apps/core/test/e2e/support/workspace-browser.ts`; existing assignment cases pass unchanged or with selector updates only | T1 | yes | |

New moving parts: none

## Notes

- **Order.**
  - T1 runs first. It owns the response shapes, the people route, the web types, `onboardingApi.people` and the generated SDK. It also changes the e2e Slack fakes, which the new lookups would otherwise break.
  - T2 waits for T1 and changes only web files and test files.
  - After T1 alone, today's `Select` already shows real names and no bots. T2 adds the search, photos, @names, row-summary names and the hint.
- **Design rules.**
  - Follow `docs/design/SLACK-PEOPLE-1/approver-picker.html` (A: names shown; B: Users permission missing).
  - Follow the Roster, Tools (MCP) and Onboarding design language and the existing `assignment.css` tokens.
  - Build shared UI as reusable components with variants (`PersonAvatar`, `PersonLabel`, `PersonPicker`, `PeopleNamesHint`). Do not copy per screen.
  - Keep all text at 12px or larger and meet WCAG AA contrast in light and dark.
  - Run unslop and simplify on the changed UI before review.
  - T1's pull request shows the "See what it sets up" drawer with the "People's names and photos" group, and today's approver dropdown with real names and no bots. No workspace baseline captures the drawer (the states are accordion, disabled, empty, error, focused, initial, success and validation), so T1 records no baselines.
  - T2's pull request shows screenshots at 1440x900 and 375x812, in light and dark:
    - the picker open with photos and initials;
    - a search with one match;
    - the reply list;
    - the row summaries after a reload;
    - the Users permission note.
- **Proof.**
  - End-to-end tests run nightly, and the named cases in `apps/core/test/e2e/` are the proof for review.
  - Pull request CI runs T1's unit tests and the SDK check.
  - No Postgres integration test is added, because nothing in storage changes.
  - The web app keeps its three onboarding unit tests and adds none. The pure rules (names, handles, bot filtering) live in core and have unit tests there.
  - Other suites that fake `users.info` with nock or a stub keep working. `onboarding-verification.postgres.e2e.test.ts` assigns through the API and never reads names. `agent-conversation-picker.postgres.e2e.test.ts` uses the ID-only console members route. An unmatched `users.list` there only gives `'unavailable'`.
- Ruling: load names from one paged `users.list` per account (limit 1000 per page, at most 10 pages), cached in memory for 10 minutes. Call `users.info` only for IDs the directory lacks - `users.info` per person is the N+1 the owner asked to avoid. A 50-person page would cost 50 calls, and Slack allows about 100 a minute. `users.list` costs one call for a workspace of up to 1000 people, and its limit of about 20 calls a minute is enough for 10 pages.
- Ruling: the cache is a small object made by `createSlackPeopleCache()` in `people-directory.ts`, not a service. `browser-conversation-members.ts` keeps one per runtime storage object in a `WeakMap` and passes it into `RuntimeSecretConversationMembershipValidator`; callers that pass none (the CLI) get no cache. Inside it, the key is the app, the account and a SHA-256 of the bot token. A load in progress is shared, a directory lasts 10 minutes, `needs_permission` lasts 60 seconds, the `auth.test` user ID lasts 10 minutes, and `unavailable` is never stored - this keeps Slack calls low without a new moving part. Keying by runtime storage also keeps e2e cases apart, because `_setRuntimeStorageForTest` swaps that object for each case, and the cases reuse the app, account and token. "Check again" sends `refresh=1`, so a reinstall shows names at once, with no restart.
- Ruling: the missing permission is detected from Slack's `missing_scope` reply to `users.list`, not from the `x-oauth-scopes` header - the reply is the real signal, and every e2e and integration fake sends only the required scopes in that header.
- Ruling: `users:read` goes in its own advisory list, `SLACK_PEOPLE_BOT_SCOPES`, and is never required - the owner said existing connections must still connect. It also gets its own permission group with a plain title, so a non-technical person sees why it is there.
- Ruling: the employee's own bot is found through `auth.test`, which needs no extra permission. Other bots can only be hidden once the Users permission is granted - Slack gives no bot flag for a plain member ID without it. Done-when item 2 and "What changes for you" now say this in plain words, so the owner approves the real limit. The item 4 note tells older installs how to fix it.
- Ruling: show the real name first and the Slack @name second, only when they differ - the owner asked for "clear and correct user names" that people who are not technical can read. The real name is what colleagues recognise.
- Ruling: the photo is Slack's `image_72` URL, loaded by the browser straight from Slack with `referrerPolicy="no-referrer"`, with initials on failure - there is no image proxy to build, and no new vendor, because the data already comes from Slack.
- Ruling: `users:read` does not include email addresses (that is `users:read.email`), so this story adds only names, handles and photos to what Gantry can read.
- Ruling: saved approvers and reply people that are not on a loaded page get their names from a new lookup route, not from the status response - status is read on every focus and refresh, and adding Slack calls there would slow the whole of onboarding.
- Ruling: the picker is a Radix Popover with a search box and a listbox, not the Radix `Select` - `Select` cannot hold a search box. The combobox and option roles and names stay the same, so the existing e2e selectors keep working. Do not add `cmdk`; it is not installed.
- Ruling: the saved-people lookup is chunked in the browser into requests of at most 100 IDs - this keeps the route's limit and a short query string. The server stays one request per chunk, and a warm directory makes the extra chunks free.
- Ruling: saved reply IDs that the server filters out are dropped from the form state when the lookup settles - this is the only path where a saved bot could reach "Selected people". Dropping it from the next save needs no migration and no new field.
- Ruling: "Check again" resets every members and people query for the account after one `refresh=1` request that replaces the server's cached entry - member queries are per channel and never go stale on their own (`staleTime: Infinity`), so refreshing only the open channel would leave old codes and an old note in channels opened earlier.
- Ruling: a page where every member is a bot is skipped on the web by loading the next page automatically - it is rare, and the server keeps its one-page-per-request contract.
- Ruling: a previously saved approver who turns out to be a bot is not cleared or migrated - the product keeps no legacy support. The row shows its Slack member code until a person is chosen.
- Ruling: only the onboarding members route gets names. The console's conversation members route (`browser-conversation-members.ts`, ID list only) is out of scope. The runtime's sender-name lookup (`channel-state.ts:437`) also starts working on installs that grant `users:read`, with no code change.
- Ruling: other providers keep today's behaviour - `describeMembers` returns `null` for them, and the service returns IDs as names with `namesStatus: 'unavailable'`. Only Slack has a member list in onboarding.
