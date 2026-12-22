# Conversation messages fill the screen, can be searched, and show who sent each one

2 parts · Risks: none · New moving parts: none

## What changes for you

- On a conversation page, the Recent messages panel fills the rest of the screen and scrolls inside itself. The page title and the back link stay in place while you scroll the messages. The panel opens at the newest message. (Source: owner request, 22 December 2026: "for this conversations section give it max viewport height and make it internally scrollable")
- On a small screen the panel keeps a sensible minimum height, about five messages, and the page scrolls as usual.
- The top-bar search box finds messages in this conversation by their text or by who sent them. When nothing matches, the panel says "No messages match this search". (Source: owner request, 22 December 2026: "give a searchbar at topbar to search in the conversation")
- Each message shows who sent it (Source: owner request, 22 December 2026: "give clear identifier like which chat in the conversation was sent by the agent and which chat was sent by a human approver or some other members"):
  - The AI employee's messages show a robot logo, the employee's name and an "Agent" pill.
  - People's messages show their name and a "Human" pill.
  - People who can approve the AI employee's requests in this conversation also show an "Approver" pill, the same one the People page uses. In a group or channel these are the people chosen as approvers. In a one-to-one chat the person can always approve, so they show it too.
  - When several AI employees work in one channel, Gantry does not yet record which of them sent each reply. Their messages then show "AI employee" as the name, still with the logo and the Agent pill. When one AI employee works in the conversation, its messages show its name.
- A "Date range" dropdown above the panel has Today, Yesterday, Last 7 days, Last 30 days and All time. All time is the default. Choosing a range shows only the messages from that range, and search works inside it. (Source: owner request, 22 December 2026: "also give a date time selector dropdown with options like yesterday/last 7days/last month/all etc so we can filter the conversation by dates")
  - Today and Yesterday follow your computer's calendar day. "Last month" is offered as Last 30 days.
  - The page loads at most the latest 50 messages for the chosen range, as it does today. When the range holds more, the panel says: "Showing the latest 50 messages in this range. Older ones are not loaded. Choose a shorter range to see them." Search looks only through the messages that are loaded.
- Nothing changes in the chats themselves, on the Conversations list, or in the public messages API for scripts and the SDK.

Design: none (these changes reuse the existing Panel, top-bar search, dropdown and badges, and follow the Roster, Tools and Onboarding design language)

## Why

Long conversations push the page down and cannot be searched or narrowed by date, and the owner cannot tell which messages came from the AI employee, from an approver or from another member.

## Done when

1. **The messages panel fills the screen height with a sensible minimum and scrolls inside itself while the page header stays in place.**
2. **Typing in the top-bar search narrows the messages to those whose text or sender matches, and a search with no match says so plainly.**
3. **In one conversation the AI employee's messages show a logo and an Agent pill, people's messages show a Human pill, and approvers also show an Approver pill.**
4. **Choosing a date range (Today, Yesterday, Last 7 days, Last 30 days or All time) shows only the messages from that range, together with any search, and the panel says plainly when the range holds more messages than it shows.**

## Risks

Risks: none

## For the builders

### Done-when details

**What is there today (found while planning).**

- **The page.** `apps/web/src/features/operations/routes/conversation-detail-route.tsx` (103 lines). `ConversationDetailRoute` reads `conversationsQuery` and `conversationMessagesQuery(conversationId)` from `apps/web/src/features/operations/operations-queries.ts`. When both load, it renders `PageHeader` and a `Panel` titled "Recent messages" with the description "Up to 50 messages, oldest first.". Each message is an `<article>` with the sender as plain text (`message.sender`, line 75), a `<time>` and the text in a `<p>`. With no messages it shows `PageState` "No messages yet". While either query is pending, the whole page shows "Loading conversation".
- **The route.** `conversationDetailRoute` in `apps/web/src/app/routes/operations-routes.ts:92` is a sibling of `/conversations`, not a child. It has no `validateSearch`. The Conversations list page's `ConsoleSearch` is not mounted on the detail page, so the top-bar slot is free.
- **The top-bar search.** `ConsoleSearch` (`apps/web/src/ui/compositions/console-search.tsx`) portals into the shell's search slot through `ConsoleSearchSlot` (`page-header.tsx:21`). Without `onSubmit` it filters live on each keystroke, as `models-route.tsx:126-132` does with local `useState`. Do not edit `console-search.tsx` or `console-search.postgres.e2e.test.ts`.
- **Fill height.** `TableFrame` (`apps/web/src/ui/compositions/table-frame.tsx:21-57`) sizes its scroll region inline in a `useLayoutEffect`. It sets `height` to `calc(100dvh - (top + footer height + main bottom padding + 1)px)`. It re-measures through a `ResizeObserver` on the footer and every parent up to `main` or a dialog, and on window resize. `DataTable` and two other screens (`channel-accounts-route.tsx`, `content-interaction-renderer.tsx`) use `TableFrame`. The case "People fills the available height" in `apps/core/test/e2e/console-tables.postgres.e2e.test.ts` checks it.
- **The dropdown.** `SelectField` (`apps/web/src/ui/compositions/select-field.tsx`) is the shared labelled select. Jobs puts it above its table panel in `<div className="grid items-end gap-3 sm:max-w-48">` (`jobs-route.tsx:93`). The only other range picker, in `agent-usage-tab.tsx`, is a raw `<select>` with a server-side `range` value. Do not copy it.
- **The messages API.** `GET /ui/api/conversations/{conversationId}/messages` is handled in `apps/core/src/control/server/routes/browser-channel-accounts.ts:261-273`. It calls `ConversationControlService.listRecentMessages({ appId, conversationId, limit: 50 })` (`apps/core/src/application/conversations/conversation-control-use-cases.ts:66`). No other code calls that service method; the public `/v1` messages route uses `listMessages`. The service calls `MessageRepository.listRecentMessages` (`domain/ports/repositories.ts:311`). `PostgresMessageRepository.listMessagePage` (`domain-repositories.postgres.ts:1459`) reads the newest rows by `created_at desc, id desc` and reverses them. The index `idx_messages_conversation_recent (conversation_id, created_at desc, id desc)` serves it. The route maps each message with `browserMessageToResponse` (`provider-conversation-mappers.ts:225-245`), which returns only `id`, `sender` (`senderDisplayName` or the direction), `createdAt` and `text`. The route is documented in `apps/core/src/control/server/openapi.ts:469-511` (`listBrowserConversationMessages`, `maxItems: 50`). The committed SDK types in `packages/sdk/src/generated/openapi.ts:2716` include it, and `npm run check:generated --workspace @gantry/sdk` fails if they fall behind.
- **Who sent a message.**
  - Domain `Message` (`apps/core/src/domain/messages/messages.ts:20-37`) has `direction` (`inbound`, `outbound`, `system`, `tool`), `senderUserId` and `senderDisplayName`.
  - The canonical writer (`canonical-message-repository.postgres.ts:185-231`) stores `direction = 'outbound'` when `is_from_me || is_bot_message`, else `'inbound'`. It stores `senderUserId = msg.sender`, the chat app's user id (for example `U09QQLPDC7K`).
  - The Slack, Discord and Teams adapters set `is_bot_message` only for the employee's own messages (`isSelfMessage` in `channels/*/conversation-context.ts`). So another bot's message is stored as inbound.
  - Gantry's own replies are stored with sender `gantry` and display name `Gantry` (`app/bootstrap/conversation-outbound-projection.ts:51-66`). That is why the page shows "Gantry" today.
  - `messages.run_id` is set only when the send options carry `runId`. Group replies do not: `createGroupTurnOptionBuilders` (`runtime/group-turn-options.ts`) builds options with only `threadId` and `providerAccountId`. The domain `Message` does not map `run_id`. So no stored field says which employee sent a reply.
- **Approvers.**
  - `conversation_approvers` (`schema/conversations.ts:110-135`) has `conversation_id`, `person_id`, `alias_id` and `external_user_id`. It is unique on `(app_id, conversation_id, external_user_id)`.
  - `ConversationRepository.listConversationApprovers(conversationId)` (`domain-repositories.postgres.ts:1096`) returns the rows and drops the empty marker row that records a cleared list.
  - `external_user_id` is the same chat-app user id that `messages.sender_user_id` holds. `resolveConversationApproverPrincipal` (`conversation-approver-identities.postgres.ts:22`) matches approvers by exactly that id within one conversation.
  - The real approval check is `ConversationAdministrationService.isControlApproverAllowed` (`conversation-administration-service.ts:309-338`). It trims the clicking user's chat-app id and looks for it in `resolveControlApproverUserIds(conversation)` (private, lines 383-396). That method returns every participant's chat-app id (`conversations.listParticipantExternalUserIds`) for a `direct` conversation, and the `listConversationApprovers` ids otherwise. So in a one-to-one chat the person is always an approver.
- **Employees in a conversation.** `ProviderAccountRepository.listConversationInstallsByConversation({ appId, conversationId })` returns installs with `agentId` and `status` (`active` or `disabled`). `AgentRepository.getAgent(id)` returns `name` and `status` (`active`, `disabled`, `offboarded`). One conversation can have several installs of the same employee (see `test/harness/people-roles-seed.ts`).
- **UI pieces to reuse.** `Badge` (`apps/web/src/ui/primitives/badge.tsx`, variants include `neutral`, `success` and `attention`). `PersonRoleBadge` (`apps/web/src/features/people/components/person-role-badge.tsx`) shows the attention "Approver" pill with `ShieldCheck`. `Avatar` and `AvatarFallback` are in `ui/primitives/avatar.tsx`. The lucide `Bot` icon stands for AI employees in `agents-route.tsx:79`. No AI-employee avatar exists yet.
- **Tests that read this page today.** `apps/core/test/e2e/console-activity.postgres.e2e.test.ts:324`, "Conversations opens the selected conversation and shows only its messages in order". It seeds 51 inbound messages from "Sam Lee" with no `senderUserId`. It expects `getByRole('article').getByRole('paragraph')` to be exactly the newest 50 texts, and the last article to contain "Sam Lee". It calls `checkScreen` for `console-conversation-history`. It must keep passing unchanged. So each article keeps exactly one `<p>` (the text), pills and names are not `<p>`, and the limit stays 50.
- **Seed to reuse.** `seedPeopleRoles` (`apps/core/test/harness/people-roles-seed.ts`) creates:
  - a Slack account (workspace "KnackLabs Rolecheck");
  - the channel `conversation:people-roles:channel` ("support-escalations"), where Donna Rolecheck and Harvey Rolecheck are both installed;
  - the direct chat `conversation:people-roles:direct`, where only Donna is installed (twice);
  - an approver, Avery Approverly (`U_ROLES_APPROVER`, approver in the channel), and a member, Morgan Memberly (`U_ROLES_MEMBER`).
  The integration test `console-profile-directory.postgres.integration.test.ts` and `console-people.postgres.e2e.test.ts` use it.

**The shape both parts use (T1 pins it).**

- `GET /ui/api/conversations/{conversationId}/messages` takes two optional query parameters, `from` and `to`, as ISO date-times. It returns messages with `from <= createdAt < to`.
  - A value that does not parse as a date, or `from >= to` when both are given, returns `400 INVALID_REQUEST` with "Use ISO date-times, with from before to.".
  - With neither, it behaves as today.
- The response is `{ messages, hasMore }`.
  - `hasMore` is `true` when the range holds more than the 50 messages returned. Get it by reading 51 and dropping the oldest.
- Each message keeps `id`, `sender`, `createdAt` and `text` unchanged. It adds three fields:
  - `senderKind: 'agent' | 'person'`;
  - `isApprover: boolean`;
  - `agentName: string | null`.
  It never adds `senderUserId`, `external_user_id`, a person id or an agent id.
- **The rules.** Put them in one pure function, `describeMessageSenders`, in a new file `apps/core/src/application/conversations/message-senders.ts`:
  - `inbound` is `person`. `isApprover` is `true` when the trimmed `senderUserId` is in the conversation's approver ids. `agentName` is `null`.
  - `outbound`, `system` and `tool` are `agent`. `isApprover` is `false`. `agentName` is the conversation's single employee name, or `null`.
  - The single employee: the distinct `agentId`s of the conversation's `active` installs whose employee exists and is not `offboarded`. If exactly one remains, use its `name`. Otherwise use `null`.
- The same file has a small loader, `loadMessageSenderContext(repositories, conversation)`. It takes the `Conversation` that `ConversationControlService.get` already loads. It returns `{ approverIds: Set<string>, soleAgentName: string | null }`.
  - `approverIds` comes from the same rule the approval check uses. Turn the private `resolveControlApproverUserIds` in `conversation-administration-service.ts` into an exported function, `listControlApproverUserIds(conversations, conversation)`. Both `isControlApproverAllowed` and the loader call it, so the rule lives in one place. Its behaviour does not change.
  - `soleAgentName` comes from `providerAccounts.listConversationInstallsByConversation` and `agents.getAgent`. The loader calls `getAgent` once per distinct `agentId`.
- **The repository change.**
  - `MessageRepository.listRecentMessages` input gets optional `from?: string` and `to?: string`. `listMessagePage` adds `gte(m.createdAt, from)` and `lt(m.createdAt, to)` to its `where`. `listMessages` shares the input type and ignores them.
  - `ConversationControlService.listRecentMessages` gets `from?` and `to?`. It returns `{ messages: Message[]; hasMore: boolean }`.
- `browserMessageToResponse(message, sender)` spreads the three new fields.
- `openapi.ts`: add the `from` and `to` query parameters (`format: date-time`), `hasMore` (required), and the three message fields (required, `agentName` nullable). Add a `400` response. Update the summary to "Read the latest 50 messages in the selected conversation, optionally within a date range, oldest first.". Regenerate `packages/sdk/src/generated/openapi.ts` with `npm run generate --workspace @gantry/sdk`.
- **The web side.**
  - In `operations-queries.ts`, `ConversationMessage` gets the three fields.
  - `conversationMessagesQuery(conversationId, range?: { from?: string; to?: string })` puts `from` and `to` in the query key and the URL. It returns `{ messages, hasMore }`.
  - It uses `placeholderData: keepPreviousData`, so a range change does not put the whole page back into "Loading conversation".

1. The panel fills the screen and scrolls inside itself (T2).
   - Move the measuring code out of `TableFrame` into a new hook, `useFillHeight(regionRef, footerRef?)`, in `apps/web/src/ui/compositions/use-fill-height.ts`. Do not change its behaviour. `TableFrame` calls the hook with its footer. Without a footer, the footer height counts as 0. Keep TableFrame's scroll reset effect where it is.
   - Move the messages list into a `ConversationMessages` component in `apps/web/src/features/operations/components/conversation-messages.tsx`. The route module stays small, and the hook runs when the loaded list mounts.
     - Inside the `Panel`, the list sits in a scroll region: `role="region"`, `aria-label="Messages"`, `tabIndex={0}`, `overflow-auto`, `min-h-80` (20rem), and the same focus ring as `TableFrame`. `useFillHeight` sizes it.
     - The empty and no-match states render inside the same region, so the panel keeps its height.
   - The page header and back link sit outside the region, so they do not move when the list scrolls.
   - The region opens scrolled to the newest message (`scrollTop = scrollHeight` in a layout effect). It scrolls there again when the loaded messages, the search or the range change.
   - **Tests.**
     - T2: the existing case "People fills the available height" in `console-tables.postgres.e2e.test.ts` stays unchanged and passes. It shows that `TableFrame` still fills the height through the hook.
     - T2: end-to-end, a new case in `apps/core/test/e2e/console-conversation-messages.postgres.e2e.test.ts`, "item 1 the messages panel fills the screen and scrolls inside itself while the header stays in place".
       - Seed 40 messages in the seeded channel with `runtime.repositories.messages.saveMessage`, a minute apart and ending 5 minutes before the test starts.
       - At 1440x1100 and 1440x1300, the `Messages` region's bottom plus the main bottom padding is within 36px of the viewport height, as the People case checks.
       - The region's `scrollHeight` is greater than its `clientHeight`, and the newest message is visible in the region when the page opens.
       - After setting the region's `scrollTop` to 0, `window.scrollY` is 0, and the page title's top is the same as before.
       - At 1440x500 the region's `clientHeight` is at least 320.

2. Top-bar search (T2).
   - In `ConversationMessages`, mount `ConsoleSearch` with `id="conversation-message-search"`, `label="Search messages"`, `placeholder="Message or sender"`, local `useState`, and no `onSubmit`.
   - Matching: lowercased, trimmed, a substring of the message text or of the shown sender name. The shown sender name is `agentName ?? 'AI employee'` for agents, and `sender` for people.
   - With no match, the region shows `PageState kind="empty"` "No messages match this search" with "Try another word or sender name.". With a range other than All time, the title is "No messages match this search in this range".
   - **Tests.**
     - T2: end-to-end, a new case "item 2 top-bar search narrows messages by text or sender and says when nothing matches".
       - Seed messages in the channel from Avery, Morgan and the employee, one of them with "invoice" in its text.
       - Typing "invoice" in the "Search messages" box leaves only that article.
       - Typing "Avery" leaves only Avery's articles.
       - Typing "zzzz-no-match" shows "No messages match this search" and no articles.
       - Clearing the box shows all seeded articles again.

3. Who sent each message (T1).
   - A new reusable `MessageSender` component in `apps/web/src/features/operations/components/message-sender.tsx` takes props `{ kind: 'agent' | 'person'; name: string; approver?: boolean }`.
     - **Agent:** an `Avatar` with `role="img"` and `aria-label="AI employee"`, holding the lucide `Bot` icon. Then the name (`agentName ?? 'AI employee'`) and a `Badge` "Agent" with the `Bot` icon.
     - **Person:** a decorative `Avatar` with the person's initials, the name, and a `Badge variant="neutral"` "Human" with `UserRound`. When `approver` is set, it also shows `PersonRoleBadge role="approver"` with no employee names.
     - Names and pills are `<span>`s, never `<p>`.
   - `conversation-detail-route.tsx` renders `MessageSender` in place of the plain sender text. The `<time>` stays on the right.
   - T1 also reads the new response shape on this page: `messages.data.messages` instead of `messages.data`. T1 passes no range yet.
   - **Tests.**
     - T1: Postgres integration, a new file `apps/core/test/integration/conversation-messages-browser.postgres.integration.test.ts`. Set up the server as `console-profile-directory.postgres.integration.test.ts` does (`handleBrowserControlRoutes`, `_setRuntimeStorageForTest`, a signed-in browser session). Seed with `seedPeopleRoles`.
       - Case "labels each message as the AI employee, a person or an approver". Save messages with `saveMessage`:
         - in the channel: an inbound one from `U_ROLES_APPROVER` ("Avery Approverly"), an inbound one from `U_ROLES_MEMBER` ("Morgan Memberly"), and an outbound one from `gantry` ("Gantry");
         - in the direct chat: an outbound one, and an inbound one from `U_ROLES_APPROVER`.
       - Expect in the channel:
         - the approver's message: `senderKind: 'person'`, `isApprover: true`, `agentName: null`;
         - the member's message: `person` with `isApprover: false`;
         - the outbound message: `agent`, `isApprover: false`, `agentName: null`, because two employees work there.
       - Expect the direct chat's outbound message to have `agentName: 'Donna Rolecheck'`, even though Donna is installed twice. Expect the direct chat's inbound message to have `isApprover: true`: the seed makes Avery a participant there, and a one-to-one chat has no approver rows.
       - No `senderUserId` key appears anywhere in either body.
     - T1: unit, a new file `apps/core/test/unit/application/message-senders.test.ts`, "describes system and tool messages as the AI employee and leaves the name empty when several employees share a conversation". It tests `describeMessageSenders` directly. These two rules are not seeded in the integration case.
     - T1: end-to-end, a new case in `console-conversation-messages.postgres.e2e.test.ts`, "item 3 shows a logo and Agent pill for the AI employee, a Human pill for people and an Approver pill for approvers". Seed the same four messages as the integration case.
       - In the channel, the outbound article has `getByRole('img', { name: 'AI employee' })`, the text "AI employee" and "Agent".
       - Avery's article shows "Avery Approverly", "Human" and "Approver".
       - Morgan's article shows "Morgan Memberly" and "Human", and no "Approver".
       - Opening the direct chat, the outbound article shows "Donna Rolecheck" and "Agent".
       - Avery's article there shows "Human" and "Approver".
     - T1: the existing console-activity case stays unchanged and passes. Sam Lee's messages are inbound with no `senderUserId`, so they show "Human" and no "Approver".

4. Date range (server in T1, dropdown in T2).
   - T1 adds `from`, `to` and `hasMore` to the API (shape above). It also adds `range` to `conversationMessagesQuery`. The page does not use them until T2.
   - T2 adds the dropdown.
     - Put a `SelectField` labelled "Date range" above the panel, in the same wrapper Jobs uses. Its options are `today` "Today", `yesterday` "Yesterday", `last7` "Last 7 days", `last30` "Last 30 days" and `all` "All time". The default is `all`.
     - Work out the bounds in one helper, `messageRange(option, now)`, in `apps/web/src/features/operations/message-range.ts`. It uses the browser's local time:
       - Today: `from` is local midnight today.
       - Yesterday: `from` is local midnight yesterday, and `to` is local midnight today.
       - Last 7 days and Last 30 days: `from` is now minus 7 or 30 days.
       - All time: no bounds.
       Send them as `toISOString()`.
     - Work out the bounds once, when an option is picked, and keep them in state. Do not work them out on every render, or the query key changes every time and the page refetches without end.
     - The range and the search work together: the server applies the range, then the browser applies the search to what is loaded.
   - **Panel description:**
     - When `hasMore` is false: "<n> messages, oldest first." (or "1 message, oldest first.");
     - When `hasMore` is true: "Showing the latest 50 messages in this range. Older ones are not loaded. Choose a shorter range to see them.";
     - With a search, prefix "<visible> of <loaded> match." to either text.
   - **Empty state:** a range other than All time with no messages shows "No messages in this range" with "Choose a longer range or All time.". The existing "No messages yet" stays for All time with no messages.
   - **Tests.**
     - T1: in the integration file, a case "returns only messages inside the date range and says when the range holds more than it returns".
       - Seed 55 channel messages at fixed times: 52 inside one day, and 3 on the days before.
       - With `from` and `to` around that day: 50 messages, the newest 50 of the 52, oldest first, with `hasMore: true`.
       - With a narrower `from`: only the messages after it, with `hasMore: false`.
       - With no bounds: 50 messages and `hasMore: true`.
       - `from=not-a-date` returns 400, and so does `from` equal to `to`.
     - T2: end-to-end, a new case "item 4 the date range shows only that range's messages, works with search, and says when older ones are not loaded".
       - Seed in the channel: one message 1 minute before the test starts ("today note"); one at local midnight minus 1 hour ("yesterday note"); one 10 days ago ("ten days note"); one 60 days ago ("old note"); and 50 more between 20 and 40 days ago.
       - Work out local midnight in Node. The test process and the browser run on the same machine and time zone.
       - All time shows the "Showing the latest 50 messages in this range" text.
       - Today shows only "today note" and "1 message, oldest first.".
       - Yesterday shows only "yesterday note".
       - Last 7 days shows "today note" and "yesterday note", not "ten days note".
       - Last 30 days shows "ten days note" and not "old note".
       - With Last 30 days chosen, typing "ten days" leaves only that article. Typing "zzzz" shows "No messages match this search in this range".

**End-to-end file (shared).**

- The new file `apps/core/test/e2e/console-conversation-messages.postgres.e2e.test.ts` matches the e2e include glob (`apps/core/test/e2e/**/*.postgres.e2e.test.ts`). It signs in with `withSignedInConsole` and seeds with `seedPeopleRoles`, as `console-people.postgres.e2e.test.ts` does.
- T1 creates the file, with a small `saveMessages` helper and the item 3 case. T2 adds the item 1, 2 and 4 cases.
- T1 adds `channelId` and `directId` to `PeopleRolesFixture` in `test/harness/people-roles-seed.ts`, so the tests can open both conversations at `/ui/conversations/<id>`.

## Tasks

**T1 is done when**

- The browser messages API returns `senderKind`, `isApprover` and `agentName` for each message, and `hasMore`. It accepts `from` and `to`. It never exposes chat-app user ids. The OpenAPI document and the generated SDK types match.
- Each message on the conversation page shows the AI employee logo and Agent pill, or the Human pill, plus the Approver pill for approvers.

**T2 is done when**

- The messages panel fills the screen with a 20rem minimum, scrolls inside itself, and opens at the newest message. `TableFrame` uses the same shared hook.
- The top-bar search and the Date range dropdown narrow the messages together. The panel says plainly when nothing matches, when a range is empty, and when a range holds more than the latest 50.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Who sent each message, and the date range in the API | `describeMessageSenders` and `loadMessageSenderContext` in the new `message-senders.ts`. Optional `from` and `to` on `MessageRepository.listRecentMessages` and in `listMessagePage`. `ConversationControlService.listRecentMessages` returns `{ messages, hasMore }`. The route validates `from` and `to`, reads 51 and adds the three sender fields through `browserMessageToResponse`. OpenAPI and regenerated SDK types. The web type and `conversationMessagesQuery` range support. The reusable `MessageSender` component on the conversation page. About 220 production lines. | 3 | `apps/core/src/domain/ports/repositories.ts`, `apps/core/src/adapters/storage/postgres/repositories/domain-repositories.postgres.ts`, `apps/core/src/application/conversations/conversation-control-use-cases.ts`, `apps/core/src/application/conversations/message-senders.ts`, `apps/core/src/application/provider-conversations/conversation-administration-service.ts`, `apps/core/src/control/server/routes/browser-channel-accounts.ts`, `apps/core/src/control/server/routes/provider-conversation-mappers.ts`, `apps/core/src/control/server/openapi.ts`, `packages/sdk/src/generated/openapi.ts`, `apps/web/src/features/operations/operations-queries.ts`, `apps/web/src/features/operations/routes/conversation-detail-route.tsx`, `apps/web/src/features/operations/components/*` | `apps/core/test/integration/conversation-messages-browser.postgres.integration.test.ts` (new cases "labels each message as the AI employee, a person or an approver" and "returns only messages inside the date range and says when the range holds more than it returns"); `apps/core/test/unit/application/message-senders.test.ts` (new case "describes system and tool messages as the AI employee and leaves the name empty when several employees share a conversation"); `apps/core/test/e2e/console-conversation-messages.postgres.e2e.test.ts` (new file; new case "item 3 shows a logo and Agent pill for the AI employee, a Human pill for people and an Approver pill for approvers"); `apps/core/test/harness/people-roles-seed.ts` (adds `channelId` and `directId` to the fixture) | | yes | |
| T2 | Full-height messages panel with search and date range | `useFillHeight` in the new `use-fill-height.ts`, used by `TableFrame` and the messages region. `ConversationMessages` with the scroll region, scroll-to-newest, top-bar search, the Date range `SelectField`, `messageRange`, the panel description and the empty and no-match states. No server change. About 200 production lines. | 1, 2, 4 | `apps/web/src/ui/compositions/use-fill-height.ts`, `apps/web/src/ui/compositions/table-frame.tsx`, `apps/web/src/features/operations/message-range.ts`, `apps/web/src/features/operations/routes/conversation-detail-route.tsx`, `apps/web/src/features/operations/components/*` | `apps/core/test/e2e/console-conversation-messages.postgres.e2e.test.ts` (new cases "item 1 the messages panel fills the screen and scrolls inside itself while the header stays in place", "item 2 top-bar search narrows messages by text or sender and says when nothing matches" and "item 4 the date range shows only that range's messages, works with search, and says when older ones are not loaded"); `apps/core/test/e2e/console-tables.postgres.e2e.test.ts` ("People fills the available height" unchanged, as the regression check for `TableFrame`) | T1 | yes | |

New moving parts: none

## Notes

- **Order.** T1 runs first.
  - It owns the server side, the response shape, OpenAPI, the generated SDK types and the web query. It also creates `apps/web/src/features/operations/components/` with `MessageSender`, and the new end-to-end file.
  - T2 waits for T1. It changes `conversation-detail-route.tsx` and `components/` again, and reads T1's `hasMore` and `range`. T2 changes no server file.
  - After T1 alone, the page shows who sent each message. It still has its current height, no search and no range.
- **Design rules.**
  - Follow the Roster, Tools and Onboarding design language.
  - Build `MessageSender` once with props for agent and person. Reuse `PersonRoleBadge`, `Badge`, `Avatar`, `SelectField`, `ConsoleSearch`, `Panel` and `PageState`. Do not copy markup.
  - Run unslop and simplify on the changed UI before review.
  - The pull request shows screenshots of a conversation page at 1440x900, in light and dark. Show the agent, human and approver pills, the search and the date range.
- **Proof.**
  - End-to-end tests run nightly. The named cases in `console-conversation-messages.postgres.e2e.test.ts` are the proof for review.
  - Pull request CI runs the new Postgres integration file. It is the strongest proof of the sender rules, the approver match, the range filter and `hasMore`.
  - `npm run check:generated --workspace @gantry/sdk` must pass after T1.
  - The existing console-activity case and "People fills the available height" keep passing unchanged.
- Ruling: a message is from the AI employee when its direction is `outbound`, `system` or `tool`, and from a person when it is `inbound` - the canonical writer marks only the employee's own messages as outbound (adapters set `is_bot_message` only for self messages), and `system` and `tool` messages come from Gantry, not from a person. Another bot in the channel is stored as inbound, so it shows a Human pill. Gantry stores nothing that tells such a bot apart from a person.
- Ruling: the Approver pill shows when an inbound message's trimmed `senderUserId` is among the ids the approval check accepts, from one shared `listControlApproverUserIds` - `isControlApproverAllowed` (`conversation-administration-service.ts:338`) compares the clicking user's raw chat-app id with exactly these ids. The canonical writer stores the same raw id as `senderUserId` (`canonical-message-repository.postgres.ts:234`). No person join is needed. The approver list already drops the empty marker row.
- Ruling: in a one-to-one chat the person shows the Approver pill - the approval check accepts every participant of a `direct` conversation, so the pill tells the truth about who can approve. The People page (PEOPLE-ROLES-1) reads only approver rows and lists the same person as Member for "Direct message". That difference is known. If the owner wants the two pages to agree, the People page can adopt the shared rule as a later fix.
- Ruling: `agentName` is the name of the conversation's one active, not offboarded employee, or `null` when there are none or several - replies do not record which employee sent them (`group-turn-options.ts` passes no `runId`, and the domain `Message` has no run field), so reading `run_id` would be empty for normal replies. With several employees, the page shows "AI employee" with the logo and the Agent pill, which still answers the owner's question "agent or human". Recording the sending employee on each reply is a separate change to the reply path and can be a later fix.
- Ruling: `sender` keeps today's value, and the page shows `agentName ?? 'AI employee'` for agent messages instead of "Gantry" - the change stays additive, and the owner sees the employee, not the product name.
- Ruling: the date range is applied on the server with `from` and `to`, and the 50-message limit stays - this is the smallest honest option. Filtering the 50 loaded messages in the browser would make Last 30 days and All time look complete when they are not. Raising the limit would break the existing console-activity case, which expects exactly 50 of 51. `hasMore` lets the panel say plainly when older messages in the range are not loaded. A "Load older messages" cursor would be a larger change and can be a later fix if the owner wants it.
- Ruling: search runs in the browser over the loaded messages, and the panel says so through the "Showing the latest 50" text - sender names for agents are worked out after loading, so a server text search could not match "AI employee" or the employee name without more joins. Within a narrow range the loaded messages are usually all of them.
- Ruling: "last month" is offered as Last 30 days, and Today and Yesterday use the browser's local calendar day - the browser sends exact ISO bounds, so the server needs no time zone logic. Last 30 days is unambiguous at the start of a month, unlike calendar month.
- Ruling: range and search live in local component state, not the URL - Models does the same. Adding `validateSearch` to the detail route would force every `Link` to it to pass a `search` object.
- Ruling: the panel opens scrolled to the newest message - messages are oldest first, so without this the newest ones would start hidden below the fold of the internal scroll.
- Ruling: the panel's minimum height is 20rem - about five messages. The table minimum (header plus 10 rows, about 36rem) would take most of a 900px screen before the panel header and filters.
- Ruling: no new index - `idx_messages_conversation_recent (conversation_id, created_at desc, id desc)` already serves a newest-first read with a `created_at` range and a limit.
- Ruling: the fill-height code moves into a shared `useFillHeight` hook that `TableFrame` uses - the messages panel needs the same measuring, and the web rules forbid copying it.
