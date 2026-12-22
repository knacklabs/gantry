# People page lists only real people and shows what each one does

2 parts · Risks: none · New moving parts: none

## What changes for you

- The People page lists real people only and hides AI employees, the local console sign-in account, and leftover rows from deleted employees. (Source: owner request, 22 December 2026: "only actual people should be there and not agents" and "why is local console and slack in identity. it should not showup there in peoples page")
- Each person shows their role (for example approver or member), which AI employees they work with, which channels they use, and when they were last active. (Source: owner request, 22 December 2026: "show who are they like approver and for which agent and give actual useful info")
- The table has five columns: Person, Role, AI employees, Channels and Last active.
  - Role says "Approver" with the AI employees it applies to, for example "for Donna and Harvey", or "Member".
  - Channels show the chat app, the workspace, and the channel or group name, for example "Slack · KnackLabs · #gantry-full-test-1". A private group shows its group name, and a one-to-one chat shows "Direct message". (Source: owner request, 22 December 2026: "also show which channel/group in the channel provider". Gantry already stores all three: the workspace name of each connected chat account, and the name and type of each channel.)
  - Last active is when the person last wrote in a channel with an AI employee, for example "12 minutes ago".
- A person is an approver for an AI employee when they are an approver in a channel where that employee works. In the other channels they are a member.
- People who signed in to the Console but never wrote to an AI employee still show, as Member, with no AI employees or channels yet.
- You can filter by role (Approver or Member) and by chat app. Search finds a person by their name, an AI employee's name or a channel name.
- Opening a person shows one row per AI employee and channel, with the chat app, workspace and channel or group name, their role there and when they last wrote there. Each AI employee name opens that employee's page. Their chat accounts and the person ID are still shown.
- The local console account is only hidden. Signing in to the Console works as before.
- AI employees stay on the Roster page. If you open an old People link for an AI employee, the page says the person was not found.
- The public People API (the one for scripts and the SDK) does not change.

Design: docs/design/PEOPLE-ROLES-1/ (bca74fbb010013111aafb67477e89b6daaba991c)

## Why

The People page lists every identity record, so AI employees, Local console and a leftover slack row show up next to real people, and a row gives no useful information about the person.

## Done when

1. **The People page shows no AI employees, no Local console and no leftover slack row.**
2. **Each person row shows a role such as Approver or Member, and the AI employees that role applies to.**
3. **Each person row shows the channels or groups where they talk to AI employees, with the chat app and workspace name, and when they were last active.**
4. **Opening a person shows the same information in full, including each approver role per employee and channel.**
5. **A person who is an approver in no channel still appears, with the role shown as Member.**

## Risks

Risks: none

## For the builders

### Done-when details

**What is there today (found while planning).**

- **The People list.**
  - `GET /ui/api/people` is handled by `handleBrowserPeopleRoutes` in `apps/core/src/control/server/routes/browser-people.ts`. It calls `PersonIdentityService.listPeople` (`apps/core/src/application/identity/person-identity-service.ts:268`), then `PostgresPersonIdentityRepository.listPeople` (`person-identity-repository.postgres.ts:290`), then `listPeoplePage` (`apps/core/src/adapters/storage/postgres/repositories/person-identity-list.postgres.ts`).
  - `listPeoplePage` selects from `users` with only `app_id = ?` and the keyset cursor (`updated_at desc, id desc`, index `idx_users_app_updated_id`). It then loads aliases and memory counts for the page.
  - The public `GET /v1/people` (`apps/core/src/control/server/routes/people.ts:202`, documented in `openapi-people.ts`, client in `packages/sdk/src/people.ts`) uses the same `listPeople`.
- **What the owner sees in the local database (schema `gantry`, read 22 December 2026).**
  - `users` has three AI employee rows (`kind = 'service'`, `agent_id` set: Harvey, Donna, Default Agent). It has one leftover row from a deleted employee (`kind = 'service'`, `agent_id = agent:slack`, display name "slack", status `offboarded`). It also has one real person and the local console row.
  - The local console row is `id = local-console:default`, `kind = 'human'`, display name "Local console". Its alias has `provider = 'local_console'`. `ensureLocalAdministrator` creates it (`authentication-repository.postgres.ts:49`), and the local sign-in needs it.
  - Hosted sign-in creates a `kind = 'human'` person with an `oidc` alias (`attestOidcIdentity`, `person-identity-repository.postgres.ts:200`). That person is a real, named team member.
  - Channel members are created by `resolveIdentity` and `ensureParticipant` (`canonical-graph-repository.postgres.ts:423`), always with `kind = 'human'`.
- **Roles.**
  - `conversation_approvers` has `conversation_id`, `person_id`, `alias_id` and `external_user_id`. `replaceConversationApproverIdentities` (`conversation-approver-identities.postgres.ts:100`) always sets `person_id` for a real approver, and refuses to save one it cannot resolve. A cleared list is saved as one marker row with `external_user_id = ''` and no `person_id`. The local database has one such row on `conversation:app:default`.
  - `conversation_participants.role` is always `'member'` (the only writer is `ensureParticipant`). Do not read it.
  - The AI employee of a channel comes from `conversation_installs` (`agent_id`, `conversation_id`, `status`), with the name from `agents.name`. One conversation can have several install rows for the same employee: the local database has three for Default Agent on one conversation. Also, `conversation_installs.display_name` can hold the channel title ("gantry-full-test-1"), not the employee name.
  - Installs always use `control_policy = 'conversation_approvers'` (the only value of `ConversationInstallControlPolicy`, `domain/provider/provider.ts:59`).
  - Employees can be `active`, `disabled` (still on the Roster) or `offboarded` (`agent-offboarding-repository.postgres.ts:146`).
  - Deleting an employee removes its `agents` row and sets its service person to `status = 'offboarded'` (`PostgresAgentDeletionRepository.delete`, `agent-deletion-repository.postgres.ts:498`). That is how the owner's leftover "slack" row came to be.
- **Channels and last activity.**
  - `conversations` has `title`, `kind` (`direct`, `group`, `channel`, `service` or `web`) and `provider_account_id`. `provider_accounts.provider_id` names the chat app. `getProvider(id)?.label` (`apps/core/src/channels/provider-registry.ts:116`) gives "Slack", "Telegram", "Teams", "Discord" or "App". The control server fills that registry at start: `control/server/index.ts:1` imports `channels/control-provider-catalog.ts`, which imports `./register-builtins.js` (line 24). The item 3 integration check for "Slack" fails if this ever stops being true.
  - `messages.sender_user_id` holds the chat app's user id (for example `U09QQLPDC7K`), not the person id. There is no index on it.
  - On every inbound message, `ensureParticipant` sets `conversation_participants.updated_at` to the message time (called from `canonical-message-repository.postgres.ts:209`). In the local database, the participant's `updated_at` and the newest inbound message are both `2026-12-22 08:36:22.544`.
- **The web pages.**
  - `apps/web/src/features/people/routes/people-route.tsx` uses `DataTable` (`apps/web/src/ui/compositions/data-table.tsx`) with these columns: Person (with "Human" or "Service identity" under the name), Provider identities, Verification, Status and Updated. It has Provider and Status filters and a "<n> of <n> recorded identities shown" line.
  - `person-detail-route.tsx` finds the person in the same list query (`peopleDirectoryQuery` in `people-queries.ts`), not in its own request. It shows a "Provider identities" panel and the "Gantry person ID" line.
  - `people-search.ts` defines `q`, `provider`, `status`, `page`, `sort` (`displayName`, `status`, `updatedAt`) and `desc`.
  - The employee page is `/agents/$agentId` (`apps/web/src/app/routes/administration-routes.ts:39`). The wording "Approvers are assigned to each conversation." is in `agent-approvals-tab.tsx`.
- **Tests that read this today.**
  - `apps/core/test/integration/console-profile-directory.postgres.integration.test.ts`, case "Done when 6: continues the real directory cursor until every recorded person is returned". It seeds 201 people with `app` aliases and no conversations. It expects 200 on the first page and two pages in all.
  - `apps/core/test/unit/control/server/browser-people.test.ts` reads the route source. It expects `verificationStatus: alias.verificationStatus` and no `externalUserId: alias.externalUserId`.
  - `apps/core/test/e2e/console-people.postgres.e2e.test.ts` has two "item 6" cases. They wait for "recorded identities shown", the "Provider identities" heading, the alias article with "slack", and "Gantry person ID: …". They run `checkScreen` for `console-people` and `console-person`. A comment says the local console row "may add one extra record". There are no People pictures in `apps/web/visual-baselines/`.

**The shape both parts use (T1 pins it).**

- `PersonListInput` and `PersonListRepositoryInput` get `forPeoplePage?: boolean`. Only `browser-people.ts` sets it. `GET /v1/people` does not set it and stays exactly as it is.
- With `forPeoplePage`, the `where` of the `users` query in `listPeoplePage` also has these two conditions, next to the cursor condition, so that paging stays correct:
  - `kind = 'human'`;
  - `not exists (select 1 from user_aliases a where a.app_id = users.app_id and a.user_id = users.id and a.provider = 'local_console')`.
- With `forPeoplePage`, the page's people also get `work` and `lastActiveAt` from a new `listPersonWork(db, appId, personIds)` in a new file, `apps/core/src/adapters/storage/postgres/repositories/person-identity-work.postgres.ts`. It runs a fixed number of queries per page, not one per person:
  1. Participations: `conversation_participants` for the page's `user_id`s with `status = 'active'`, keeping the newest `updated_at` per person and conversation.
  2. Approver roles: `conversation_approvers` for the page's `person_id`s. Rows with no `person_id` are never read.
  3. Employees: for all conversations from steps 1 and 2, `conversation_installs` with `status = 'active'`, joined to `agents` with `status <> 'offboarded'`. Keep one entry per conversation and employee, and ignore `thread_id`.
  4. Channels: `conversations` joined to `provider_accounts`, for `title`, `kind`, `provider_id` and the workspace name `provider_accounts.label` (for example "KnackLabs").
- `PersonRecord` gets two optional fields, set only on this path:
  - `work?: Array<{ agentId; agentName; providerId; conversationTitle: string | null; conversationKind; workspaceName: string | null; role: 'approver' | 'member'; lastActiveAt: string | null }>`.
    - There is one entry per conversation and active employee.
    - `role` is `'approver'` when the person has an approver row for that conversation.
    - `lastActiveAt` is that conversation's participant `updated_at`, or `null` when there is none (an approver who never wrote there).
    - Order: approver entries first, then the newest `lastActiveAt`, then `agentName`.
  - `lastActiveAt?: string | null`: the newest participant `updated_at` over all the person's conversations, including conversations with no active employee.
- `browser-people.ts` keeps every field it returns today, and adds:
  - `role`: `'approver'` if any `work` entry is an approver, else `'member'`;
  - `lastActiveAt`;
  - `work`: entries `{ agentId, agentName, providerId, providerLabel, workspaceName, channelName, channelKind, role, lastActiveAt }`. `providerLabel` is `getProvider(providerId)?.label ?? providerId`. `channelName` is "Direct message" for `conversationKind = 'direct'`, else `conversationTitle ?? 'Unnamed channel'`;
  - `providerLabel` on each alias: the registry label, "Console sign-in" for `oidc`, else the raw provider.
  - It adds no chat-app user id (`externalUserId`, `external_user_id`, `sender_user_id`) and no conversation id.
- `apps/web/src/features/people/people-queries.ts`: `BrowserPersonDirectoryItem` gets the same fields.

1. Only real people are listed (T1).
   - The two `forPeoplePage` conditions above. They are part of the SQL `where`, so every page still has `limit` rows while more exist, and `nextCursor` stays right.
   - In the local database this hides Harvey, Donna, Default Agent, the offboarded "slack" row and Local console. The real person stays.
   - A hosted sign-in person (`oidc` alias) stays listed.
   - Opening `/people/<id of an AI employee>` now shows the existing "Person not found" state, because the detail page reads the list. Nothing else changes there.
   - **Tests.**
     - T1: Postgres integration, a new case in `console-profile-directory.postgres.integration.test.ts`, "lists only real people with their roles, employees, channels and last activity". It also covers items 2, 3 and 5.
       - Seed through the real repositories, as `seedEmployeeMap` in `console-employee-map.postgres.e2e.test.ts` does:
         - three employees with `ensureConfiguredAgent` and `SettingsDesiredStateService.reconcile`, which also creates their service people;
         - a Slack provider account with `saveProviderAccount`;
         - two conversations with `saveConversation`: a "support-escalations" channel and a `direct` conversation;
         - installs with `saveConversationInstall`: both employees in the channel, one employee in the direct conversation, and that employee installed twice on one conversation;
         - people with `resolveIdentity`: an approver, a channel member, and a hosted-style person (`provider: 'oidc'`) with no conversations;
         - approvers with `conversations.replaceConversationApprovers`;
         - participations with `new PostgresCanonicalGraphRepository(db).ensureParticipant({ …, timestamp })` (the canonical app is `'default'`, which is the test's `APP_ID`);
         - the local console row with `PostgresAuthenticationRepository.ensureLocalAdministrator`;
         - the leftover row: delete the third employee through the real deletion path (`deleteAgent` with `PostgresAgentDeletionRepository`, as `agent-deletion.postgres.integration.test.ts` does). This leaves its service person with `status = 'offboarded'` and no employee, like the owner's "slack" row.
       - Through the real `GET /ui/api/people` it expects:
         - none of the service people and not `local-console:<app>`;
         - the hosted-style person listed as `member`, with `work: []` and `lastActiveAt: null`;
         - one `work` entry per conversation and employee, with no repeat for the double install;
         - no `externalUserId` key anywhere in the body.
     - T1: the existing paging case stays unchanged and passes: 200 on the first page, two pages, and every seeded id returned.
     - T1: end-to-end, a new case in `console-people.postgres.e2e.test.ts`, "item 1 lists only real people and hides AI employees, the console account and deleted employees". The new seed creates three employees through reconcile and deletes the third one. The browser signs in, which creates the local console row.
       - Check the Person column links, not all table text, because the AI employees column shows employee names as chips. Search for each name in turn. A seeded person's search shows their person link (`/people/<id>`). Searching an employee's name, "Local console" or the deleted employee's name shows no person link with that name.
       - No `GET /ui/api/people` response holds the ids of the service people or `local-console:default`.

2. Role and AI employees in each row (T1).
   - In T1 the columns become Person, Role and AI employees. T2 adds Channels and Last active.
     - **Person:** the name links to `/people/$personId`. Under it: "<App> account" or "<App> and <App> accounts", from the alias `providerLabel`s. Add a `StatusBadge` only when the status is not `active`.
     - **Role:** one reusable `PersonRoleBadge` (variants `approver` and `member`, built on `Badge`) in `apps/web/src/features/people/components/person-role-badge.tsx`. Under "Approver" it shows "for <names>", with the approver employees' names joined by `Intl.ListFormat` ("Donna and Harvey").
     - **AI employees:** one chip per distinct `agentId`, linking to `/agents/$agentId`, or "None yet". Make it one reusable `EmployeeChips` component in the same folder. T2 uses it again on the person page.
   - The Provider identities, Verification, Status and Updated columns are removed. The Status filter becomes a Role filter (All roles, Approver, Member). In `people-search.ts`, `status` becomes `role: z.enum(['all', 'approver', 'member']).catch('all')`, and `sort` becomes `['displayName', 'role']`. T2 adds `lastActiveAt`.
   - Search also matches employee names. The panel line becomes "<visible> of <total> people shown. Approvers answer an AI employee's approval requests in their channel."
   - The page title stays "People". The description becomes "The people your AI employees work with, and what each one can do."
   - **Tests.**
     - T1: the integration case above expects the approver to have `role: 'approver'`, with both employees' "support-escalations" entries marked `approver` and the direct-conversation entry marked `member`.
     - T1: end-to-end, a new case "item 2 shows Approver for the employees the role applies to". Search for the approver's name first. The approver's table row shows "Approver", "for <Employee A> and <Employee B>" and both employee chips. Clicking a chip opens `/agents/<agentId>`.

3. Channels and last active in each row (T2).
   - **Channels:** one line per distinct `providerLabel`, `workspaceName` and `channelName`, read as "Slack · KnackLabs · #gantry-full-test-1". The chat app name is in mono, then the workspace name (left out when null), then the channel or group name with a `Hash` icon, or `MessageCircle` for "Direct message", as `channel-pill.tsx` does. Show "No channels yet" when there are none. Make it one reusable `PersonChannels` component in `apps/web/src/features/people/components/`.
   - **Last active:** a relative time ("12 minutes ago", "Yesterday") from `Intl.RelativeTimeFormat`, with the local date under it, or "Not yet" for `null`. Put the formatting in one helper, `formatLastActive`, in `apps/web/src/features/people/people-format.ts`. The column sorts with `null` last.
   - The Provider filter becomes "Channel provider". Its options are the distinct `providerLabel`s in `work`. It keeps rows that have a matching `work` entry. In `people-search.ts`, `sort` gets `'lastActiveAt'`. Search also matches channel names.
   - **Tests.**
     - T1: the integration case above expects the "support-escalations" entry with `providerLabel: 'Slack'`, the direct entry with `channelName: 'Direct message'`, and `lastActiveAt` equal to the newest seeded participant time.
     - T2: end-to-end, a new case "item 3 shows each channel with its provider and when the person was last active".
       - Search for the approver's name first. The row shows "Slack", "support-escalations" and "Direct message".
       - The Last active cell shows the relative text and the date for the seeded time. Seed the time relative to the test start, for example 2 hours before, so the text is stable.
       - Choosing "Slack" in Channel provider keeps the person. Choosing a provider they do not use hides them.

4. The person page in full (T2).
   - `person-detail-route.tsx` keeps reading `peopleDirectoryQuery`. No new endpoint.
   - **Header:** the name, then "Approver for <names> · Last active <relative>", or "Member · Last active …", or "Not active yet".
   - **Three tiles:** Role, AI employees and Channels. Use `MetricTile` from `apps/web/src/ui/compositions/metric-tile.tsx` if it fits; do not copy it.
   - **Panel "AI employees and channels":** a table with one row per `work` entry:
     - AI employee (`EmployeeChips` with one chip);
     - Channel (`PersonChannels` with one entry);
     - Role (`PersonRoleBadge`);
     - Last active (`formatLastActive`).
     The panel description is "Approvers answer the AI employee's approval requests in that channel." With no rows it shows "This person has not written to an AI employee yet."
   - **Panel "Accounts":** it replaces "Provider identities", with the same alias cards and verification badge, and the alias `providerLabel` as the provider name. Keep "Gantry person ID: …".
   - Remove the "Human" or "Service identity" text.
   - **Tests.**
     - T2: end-to-end, a new case "item 4 shows each approver role per employee and channel on the person page". Search for the approver's name and open them from the table. The page shows the header text, the "AI employees and channels" heading and one row per seeded employee and channel: "Approver" for both employees in "support-escalations", and "Member" in "Direct message". It shows the "Accounts" heading and the Slack alias. The employee link opens `/agents/<agentId>`.
     - T2: in the existing case "item 6 shows a person beyond the first directory page and its linked provider identity", wait for the "Accounts" heading instead of "Provider identities", and for "Slack" instead of "slack" in the alias article. Keep the test name, the paging checks and the `checkScreen` calls.

5. A person who approves nowhere is a Member (T1).
   - The shape above covers this: `role` is `'member'` when no `work` entry is an approver, including when `work` is empty. A person is never hidden because they have no conversations.
   - **Tests.**
     - T1: the integration case above. The hosted-style person and the channel member with no approver row are both `member`.
     - T1: end-to-end, a new case "item 5 shows a person who approves in no channel as Member". Search for each person's name first. A seeded channel member with no approver row shows "Member" and their employee chip. The seeded person with no conversations shows "Member" and "None yet".

**End-to-end file changes (shared).**

- `console-people.postgres.e2e.test.ts` gets a second seed function, for example `seedRoles(runtime)`, run in `beforeAll` after `seedPeople`. It follows `seedEmployeeMap` and the integration seed above: three employees (the third deleted), a Slack account, the two conversations, installs, three people, approvers and participations.
- `seedPeople` already sets every `users` row of the app to `2020-01-01`, and the last person to `2019-01-01`. Rows made after it are newer, so the role people land on page 1. The first page still has 200 rows, and the last person stays on page 2, so the existing paging checks hold. The service people are not listed.
- `DataTable` pages in the browser too (`useTablePage`), and the default sort is by name, so a seeded person can sit on a later table page among the 200 "Recorded person …" rows. Every new case finds its people with the search box first, as the item 6 case does.
- Update the comment about the local console row: it is no longer listed.
- T1 adds the seed and the item 1, 2 and 5 cases. It also changes the "recorded identities shown" waits in both item 6 cases to the new count line. T2 adds the item 3 and 4 cases and the person-page waits.

## Tasks

**T1 is done when**

- `GET /ui/api/people` returns only real people: humans with no local console alias. Paging still works, and `GET /v1/people` is unchanged.
- Each person carries `role`, `lastActiveAt` and `work` (employee, chat app, channel, role and last active per conversation and employee). These come from approvers, participants, active installs and employees that are not offboarded, with no chat-app user ids.
- The People table shows Person, Role ("Approver" with "for …", or "Member") and AI employees chips, with a Role filter.

**T2 is done when**

- The table shows Channels (chat app and channel name) and Last active (relative time, or "Not yet"), with a Channel provider filter and sorting by last active.
- The person page shows the role summary, one row per employee and channel with its role and last active, and Accounts.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Real people only, with their role and AI employees | The `forPeoplePage` option on `PersonListInput` and `PersonListRepositoryInput`, set only by `browser-people.ts`. The human and no-local-console conditions in the `listPeoplePage` `where`. `listPersonWork` in the new `person-identity-work.postgres.ts`, and the optional `work` and `lastActiveAt` on `PersonRecord`. The `role`, `lastActiveAt` and `work` fields (with `providerLabel` and `channelName`) and the alias `providerLabel` in the browser response and in `BrowserPersonDirectoryItem`. Person, Role and AI employees columns with `PersonRoleBadge` and `EmployeeChips`. The Role filter and the `people-search.ts` changes. The new count line and description. About 250 production lines. | 1, 2, 5 | `apps/core/src/adapters/storage/postgres/repositories/person-identity-list.postgres.ts`, `apps/core/src/adapters/storage/postgres/repositories/person-identity-work.postgres.ts`, `apps/core/src/adapters/storage/postgres/repositories/person-identity-repository.postgres.ts`, `apps/core/src/application/identity/person-identity-service.ts`, `apps/core/src/control/server/routes/browser-people.ts`, `apps/web/src/features/people/people-queries.ts`, `apps/web/src/features/people/people-search.ts`, `apps/web/src/features/people/routes/people-route.tsx`, `apps/web/src/features/people/components/*` | `apps/core/test/integration/console-profile-directory.postgres.integration.test.ts` (new case "lists only real people with their roles, employees, channels and last activity"; the paging case unchanged); `apps/core/test/e2e/console-people.postgres.e2e.test.ts` (new `seedRoles`; new cases "item 1 lists only real people and hides AI employees, the console account and deleted employees", "item 2 shows Approver for the employees the role applies to" and "item 5 shows a person who approves in no channel as Member"; the count-line waits in both item 6 cases) | | yes | |
| T2 | Channels, last active and the full person page | Channels and Last active columns with `PersonChannels` and `formatLastActive`, the Channel provider filter, sorting by `lastActiveAt` and channel search. The person page header, tiles, "AI employees and channels" table and "Accounts" panel, reusing `PersonRoleBadge`, `EmployeeChips` and `PersonChannels`. No server change. About 200 production lines. | 3, 4 | `apps/web/src/features/people/routes/people-route.tsx`, `apps/web/src/features/people/routes/person-detail-route.tsx`, `apps/web/src/features/people/people-search.ts`, `apps/web/src/features/people/people-format.ts`, `apps/web/src/features/people/components/*` | `apps/core/test/e2e/console-people.postgres.e2e.test.ts` (new cases "item 3 shows each channel with its provider and when the person was last active" and "item 4 shows each approver role per employee and channel on the person page"; the person-page waits in the first item 6 case) | T1 | yes | |

New moving parts: none

## Notes

- **Order.** T1 runs first. It owns the server side and the response shape, including the channel and last-active fields that T2 shows. It also owns `people-queries.ts`, the new `components/` folder, the first changes to `people-route.tsx` and `people-search.ts`, and the new end-to-end seed. T2 waits for T1, because it changes `people-route.tsx`, `people-search.ts` and `components/` again and reads T1's fields. T2 changes no server file. After T1 alone, the page lists only real people with their role and employees, and the person page still shows its current panels.
- **Design rules.**
  - Follow the design in `docs/design/PEOPLE-ROLES-1/` and the Roster, Tools and Onboarding design language.
  - Build `PersonRoleBadge`, `EmployeeChips` and `PersonChannels` once in `apps/web/src/features/people/components/`, with props for the differences. Use them on both the list and the person page; do not copy markup.
  - Use the existing `DataTable`, `Panel`, `PageHeader`, `SelectField`, `ConsoleSearch`, `Badge` and `StatusBadge`.
  - Run unslop and simplify on the changed UI before review.
  - The pull request shows screenshots of the People page and a person page at 1440x900, in light and dark.
- **Proof.**
  - End-to-end tests run nightly. The named cases in `apps/core/test/e2e/console-people.postgres.e2e.test.ts` are the proof for review.
  - Pull request CI runs the new Postgres integration case in `console-profile-directory.postgres.integration.test.ts`. It is the strongest proof of the storage rules: what is hidden, the role, the employee list, channels, last active and paging.
  - `browser-people.test.ts` keeps passing unchanged: the route still sends `verificationStatus` and never `externalUserId`.
  - No unit test is added for `formatLastActive` or the badge components. The item 3 and 4 end-to-end cases show their output where users see it.
- Ruling: the People page filter is behind a `forPeoplePage` option that only the browser route sets - `GET /v1/people` shares `listPeoplePage`, and it is a documented API with an SDK client. Hiding service people there would quietly change a public contract the owner did not ask about. The option also keeps the extra role queries off the public path.
- Ruling: "real people" means `kind = 'human'` and no `local_console` alias, checked inside the paging query - the kind rule hides AI employees and every leftover employee row, which are `kind = 'service'` whatever their status. The alias rule hides the local console account in every app without matching an id pattern. Filtering after the query would give short pages that still carry a cursor.
- Ruling: hosted sign-in people (`oidc` alias) stay on the People page - they are named members of the team, unlike the shared local console account. They can also be approvers once their chat account is linked. The owner's complaint named "local console", not hosted users.
- Ruling: the local console row is hidden, not deleted - `ensureLocalAdministrator` recreates it, and the local sign-in uses it as the session's person.
- Ruling: "Last active" is the newest `conversation_participants.updated_at` for the person - `ensureParticipant` writes the message time there on every inbound message, which the local database confirms. `messages.sender_user_id` holds the chat app's user id and has no index, so reading messages would need an alias join and a scan. One weakness: a replayed older message can move that conversation's time back. This is rare, and the next real message corrects it.
- Ruling: no new index - the page asks `conversation_participants` and `conversation_approvers` about at most 200 people at once. Both tables hold one row per person per conversation, so they stay small next to `messages`. If they grow large, an `(app_id, user_id)` index can be a later fix.
- Ruling: the role comes only from `conversation_approvers` rows that have a `person_id` - the writer always resolves real approvers to a person, and the empty marker row only records a cleared list. `conversation_participants.role` is always `'member'`, so it carries no information.
- Ruling: an approver row applies to every active employee in that conversation - approvers are stored per conversation ("Approvers are assigned to each conversation." in `agent-approvals-tab.tsx`), and every install uses `control_policy = 'conversation_approvers'`. So "Approver for Donna and Harvey" means the person is an approver in a channel where both work.
- Ruling: employees come from active installs joined to employees that are not offboarded, one per conversation and employee, named by `agents.name` - the local database has three install rows for one employee on one conversation, and an install `display_name` that holds the channel title. Disabled employees still show, because they are still on the Roster.
- Ruling: a conversation with no active employee adds no row, but its messages still count for Last active - such a row would name no employee, and the owner asked which employees a person works with. The time the person last wrote is still true.
- Ruling: the person page keeps reading the list query, and no detail endpoint is added - the list already carries every field the page shows. An AI employee's old People link now shows the existing "Person not found" state. AI employees are reached from the Roster.
- Ruling: the response adds no chat-app user id and no conversation id - the route stays alias-safe, as `browser-people.test.ts` checks. Rows are keyed by employee and position in the browser.
- Ruling: "Gantry person ID" stays on the person page - it is how an administrator names a person in support or merge work, and the existing end-to-end case checks it.
- Ruling: PEOPLE-UI-1's criterion "Service-kind Persons link to their agent detail" no longer applies - this story removes service people from the People page at the owner's request, and AI employees are managed on the Roster. Its other criteria (person detail, aliases, offboarding, accessibility) still stand. This story does not edit `plans/roadmap.json`; PEOPLE-UI-1 can be reworded when it is picked up.
- Ruling: the default sort stays by name - that is today's behaviour. Last active is one click away, and sorting by it puts people who never wrote last.
- Ruling: rows show the workspace name from `provider_accounts.label` and keep `conversations.kind` as `channelKind` so a group (`kind = 'group'`) shows its own name with the group icon, a channel shows `#name`, and a direct chat shows "Direct message" - owner asked on 22 December 2026 to "show which channel/group in the channel provider"; the item 3 integration and end-to-end checks also assert the workspace name. The design mockup shows channel names; builders add the workspace name in the same line without a new design.
