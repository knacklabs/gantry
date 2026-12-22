# The Conversations list shows the chat app, workspace and AI employees for each conversation

2 parts · Risks: none · New moving parts: none

## What changes for you

- Each row shows the conversation name with an icon for channel, group or direct message.
- Each row shows which chat app the conversation is in (Slack, Telegram, Teams, Discord or App), with its logo, and the workspace name when Gantry knows it.
- Each row shows the AI employees who work in that conversation as name chips, or No AI employee in muted text when none do.
- The top-bar search also finds conversations by AI employee name, chat app or workspace, not only by title.
- Status and Updated stay, and Updated already moves forward with each new message.

Design: none (these changes reuse the existing table, the chat app logos from onboarding, and the People page's employee chips and channel icons, and follow the Roster, Tools and Onboarding design language)

## Why

Today the list shows only title, status and time, so the owner cannot tell which AI employee works where, or which chat app and workspace a conversation comes from.

## Done when

1. **Every row shows the chat app logo and name, and the workspace name when one is known.**
2. **Every row lists each active AI employee in that conversation once, or says No AI employee.**
3. **Every row shows whether it is a channel, a group or a direct message.**
4. **Searching for an AI employee name, a chat app or a workspace narrows the list to the matching conversations.**

## Risks

Risks: none

## For the builders

### Done-when details

**What is there today (found while planning).**

- **The page.** `apps/web/src/features/operations/routes/conversations-route.tsx` (170 lines on `main`). `ConversationsRoute` reads `conversationsQuery` from `apps/web/src/features/operations/operations-queries.ts:190`. That query is typed `ChannelConversation[]` and sorted by `updatedAt`, newest first. The route filters in the browser by `search.status`, and by `search.q` against the title only. It defines three inline columns in a `useMemo`:
  - `title`: a `Link` to `/conversations/$conversationId`, falling back to "Untitled conversation";
  - `status`: a `StatusBadge`;
  - `updated`: a `<time>`.
  It renders `ConsoleSearch` (`id="conversation-search"`, label "Search conversations", placeholder "Conversation title", submit on Enter). Below it, a `Panel` "Conversation directory" holds the `DataTable` labelled "Conversations".
- **Sorting.** `conversationSearchSchema` in `apps/web/src/features/operations/operations-search.ts:34` allows only `title`, `status` or `updated` as `sort`. `DataTable` (`apps/web/src/ui/compositions/data-table.tsx`) draws a sort button for every column that can sort. So a new column must set `enableSorting: false`. Otherwise a click would write a sort that the schema throws away.
- **The type.** `ChannelConversation` in `apps/web/src/features/channel-accounts/channel-account-queries.ts:28` has `id`, `providerAccountId`, `kind`, `title`, `status`, `createdAt` and `updatedAt`.
  - It is also used for the discover response (`ChannelConversationPage`, line 229) and the join response (`joinChannelConversation`, line 263). Both come from `browser-channel-conversation-discovery.ts`. That file keeps using `browserConversationToResponse`, so these responses will not carry the new fields.
  - `AgentConversationPicker` (`apps/web/src/features/agents/components/agent-conversation-picker.tsx:45`) puts both kinds into one `Map<string, ChannelConversation & { joined?: boolean }>`.
  - `channelConversationsQuery` (line 66) reads the same `GET /ui/api/conversations`, so it gets the new fields too.
- **The API.** `GET /ui/api/conversations` is handled in `apps/core/src/control/server/routes/browser-channel-accounts.ts:245-258`. The file is 668 lines.
  - The session and the `conversations:read` scope are checked earlier in the same handler (lines 178-210).
  - The branch parses `includeInactive` with `parseIncludeInactive`, calls `ConversationControlService.list`, and maps rows with `browserConversationToResponse` (`provider-conversation-mappers.ts:157-167`).
  - The path is documented inline in `apps/core/src/control/server/openapi.ts:443-469`, with `items: { type: 'object' }`. `openapi.ts` is exactly 700 lines, which is the enforced file budget.
  - `attentionOpenApiPaths` shows how to split a path out: the route module `routes/browser-attention.ts:238` exports its paths, and `openapi.ts:390` spreads them.
  - The committed SDK types must match (`packages/sdk/src/generated/openapi.ts`, `listBrowserConversations` at line 11452). `npm run generate --workspace @gantry/sdk` writes them. `npm run check:generated --workspace @gantry/sdk` fails when they fall behind.
- **Chat app and workspace.**
  - `conversations.provider_account_id` has no foreign key (`schema/conversations.ts:19`), so an account can be missing.
  - `ProviderAccountRepository.listProviderAccounts(appId)` returns every account of the app, with `providerId` and `label`.
  - `getProvider(id)?.label` (`apps/core/src/channels/provider-registry.ts:116`) gives "Slack", "Telegram", "Teams", "Discord" and "App" (`register-builtins.ts`). `browser-people.ts:29-32` uses it the same way.
  - The registry is filled in the server and in the integration runtime: the profile-directory integration test expects `providerLabel: 'Slack'`.
- **AI employees in a conversation.**
  - `conversation_installs` holds two kinds of rows: installs made from the Console or from settings, and route rows. A route row's id starts with `conversation-route:`. `canonical-binding-repository.postgres.ts:170-200` writes them for chats registered through the CLI or the runtime.
  - `ProviderAccountRepository.listConversationInstalls` and `listConversationInstallsByConversation` (`domain-repositories.postgres.ts:791-826`) both drop route rows with `not like 'conversation-route:%'`.
  - The People page's `listPersonWork` (`adapters/storage/postgres/repositories/person-identity-work.postgres.ts:96-121`) reads `conversation_installs` directly, joined to `agents`. It keeps rows with `status = 'active'` whose `agents.status` is not `offboarded`. It has no route filter, so it counts route rows.
  - One conversation can hold several installs of the same employee.
- **UI pieces to reuse.**
  - Chat app logos: `apps/web/src/assets/providers/index.ts` exports `slack`, `teams`, `discord` and `telegram`. Onboarding's `workspace-screen.tsx` uses them. `providerAssetById` in the same file is empty, and `features/operations/routes/provider-dialogs.tsx:84` reads it for model providers. There is no App logo.
  - Employee chips: `EmployeeChips` in `apps/web/src/features/people/components/employee-chips.tsx` draws one `Link` chip per distinct employee from `PersonWork[]`, or "None yet". `people-route.tsx:89` and `person-detail-route.tsx:82` use it.
  - Channel icon: the private `ChannelIcon` in `apps/web/src/features/people/components/person-channels.tsx:11-25`. It shows `MessageCircle` for direct with no label, `LockKeyhole` with "Group conversation", and `Hash` with "Channel", the labels as `sr-only` text. It treats every other kind as a channel.
- **Tests that read this page today and must keep passing unchanged.**
  - `apps/core/test/e2e/console-activity.postgres.e2e.test.ts:386`, "Conversations opens the selected conversation and shows only its messages in order". It sorts by "Updated". It clicks `getByRole('link', { name: 'Dispatch', exact: true })` and later `'Billing'`. It runs `checkScreen` for `console-conversations`, which checks light and dark at 1440 pixels and fails on sideways overflow, cut text or low contrast.
  - `apps/core/test/e2e/console-tables.postgres.e2e.test.ts:154`, "Jobs and Conversations page through sorted records and reset on resize". It sorts by `title` and expects exactly 25 links in the "Conversations" region for 25 rows.
  - The in-flight status fix adds "Conversations puts Status beside Refresh and the table fills the viewport without page scroll" to `console-tables.postgres.e2e.test.ts`. It expects `links.allInnerTexts()` to equal `['Dock 30']`, and no page scroll.
  - These also read the page or its pieces:
    - `console-loading.postgres.e2e.test.ts:295`: "Loading conversations" and "No conversations yet.";
    - `console-page-headers.postgres.e2e.test.ts:17`: the title and description;
    - `console-search.postgres.e2e.test.ts:108`: the label "Search conversations";
    - `console-people.postgres.e2e.test.ts`: People chips are links found by employee name, and channel names are listed;
    - `agent-conversation-picker.postgres.e2e.test.ts`: discover and join.
  - Two unit tests also name this route:
    - `apps/core/test/unit/control/server/browser-channel-accounts.test.ts:218-234`, "keeps the existing browser conversation listing shape". It sends `GET /ui/api/conversations` through `handleBrowserChannelAccountRoutes` and checks the body with `toEqual` against today's seven fields. Its `runtime-store.js` mock (lines 81-105) has no `providerAccounts.listProviderAccounts` and no `service.db`, so the new handler would throw there. It is the only case in that file that calls this route. Line 26 only checks `isBrowserChannelAccountsPath('/ui/api/conversations')`, which stays true.
    - `apps/core/test/unit/control/openapi.test.ts:83` lists `GET /ui/api/conversations` among the documented routes. The path stays documented under the same method, so this test passes unchanged.
  - So the title link is the only link in a row, and its name is exactly the title. The chat app, workspace, chips and kind label are never links and never sit inside the title link. The loading, empty and header strings stay.
- **Seed to reuse.** `seedPeopleRoles` (`apps/core/test/harness/people-roles-seed.ts`) creates:
  - the Slack account `channel-providerAccount:people-roles:slack`, labelled "KnackLabs Rolecheck";
  - the channel "support-escalations" (`conversation:people-roles:channel`), with Donna Rolecheck and Harvey Rolecheck installed;
  - the untitled direct chat `conversation:people-roles:direct`, with Donna installed twice;
  - the offboarded employee Leaver Rolecheck (`fixture.deletedEmployee`).
  CONV-VIEW-1/T1 adds `channelId` and `directId` to the fixture. Do not change this seed, because People tests depend on what it installs.

**The shape both parts use (T1 pins it).**

- Each item of `GET /ui/api/conversations` keeps today's seven fields unchanged. It adds three fields, always present:
  - `chatApp: { id: string; label: string } | null`. `id` is the account's `providerId`. `label` is `getProvider(id)?.label ?? id`. It is `null` when the conversation's account is not found.
  - `workspace: string | null`: the account's `label`, trimmed. It is `null` when there is no account, when the label is empty, or when it equals the provider id or the chat app label, ignoring case.
  - `employees: Array<{ id: string; name: string }>`: each AI employee once, ordered by name, then id. Empty when there are none.
- **The employee rule.** An employee is listed for a conversation when all of these hold:
  - it has at least one `conversation_installs` row there, of either kind, so route rows count;
  - that row has `status = 'active'`;
  - its `agents.status` is not `offboarded`.
  This is the same rule as `listPersonWork`.
- **The read.** Add one function, `listConversationEmployees(db, appId)`, in a new file `apps/core/src/adapters/storage/postgres/repositories/conversation-directory.postgres.ts`.
  - It runs one `selectDistinct({ conversationId, agentId, agentName })` over `conversationInstallsPostgres`, inner-joined to `agentsPostgres`. It filters by app, active install and not offboarded, and orders by name and id.
  - It returns `Map<conversationId, { id, name }[]>`.
  - A comment says that route rows are counted on purpose.
  - No repository port changes.
- **The route module.** A new file `apps/core/src/control/server/routes/browser-conversation-directory.ts` exports two things.
  - `sendBrowserConversationDirectory(req, res, appId)`:
    - It parses `includeInactive` and returns 400 "Use true or false." as today.
    - It lists conversations with `ConversationControlService.list`.
    - It reads `listProviderAccounts(appId)` once and `listConversationEmployees` once, using `getRuntimeStorage().service.db` as `browser-people.ts` does. That is three reads for the whole list, never one per row.
    - It sends `{ conversations }`. Each item is `browserConversationToResponse(conversation)` plus the three fields.
  - `conversationDirectoryOpenApiPaths`: the `/ui/api/conversations` path moved out of `openapi.ts`. It keeps the same `operationId` (`listBrowserConversations`), scope, parameter and responses. It adds a typed `conversationDirectoryItemSchema` with all ten fields required, where `title`, `chatApp` and `workspace` can be null.
- `browser-channel-accounts.ts` replaces lines 245-258 with one call: `if (pathname === CONVERSATIONS_PATH) return await sendBrowserConversationDirectory(req, res, appId);`. Drop the imports it no longer needs. Do not touch `provider-conversation-mappers.ts` or `domain/ports/repositories.ts`.
- `openapi.ts` removes the inline `/ui/api/conversations` block and the `includeInactiveSchema` import. It spreads `conversationDirectoryOpenApiPaths` next to `attentionOpenApiPaths`. Then regenerate the SDK types.
- **Web type.** In `channel-account-queries.ts`:
  - today's seven fields become `ConversationSummary`;
  - `ChannelConversation` becomes `ConversationSummary & { chatApp; workspace; employees }`, with an exported `ConversationEmployee = { id: string; name: string }`;
  - `ChannelConversationPage` and `joinChannelConversation` use `ConversationSummary`.
  - The picker's `Map` uses `ConversationSummary & { joined?: boolean }`.
  - `operations-queries.ts` does not change. Its `conversationsQuery` already returns `ChannelConversation[]`.

1. Chat app logo and name, and the workspace (T1).
   - Add `chatAppLogoById: Record<string, string> = { slack, teams, discord, telegram }` to `apps/web/src/assets/providers/index.ts`.
   - Add a reusable `ProviderMark` in a new file `apps/web/src/ui/compositions/provider-mark.tsx`, with props `{ providerId: string; label: string }`. It shows a 16px logo `<img alt="">` from `chatAppLogoById`, then the label as text. For App, and for any id without a logo, it shows the lucide `AppWindow` icon (`aria-hidden`) in place of the logo.
   - Move the columns to a new file `apps/web/src/features/operations/routes/conversation-columns.tsx`, which exports `conversationColumns: ColumnDef<ChannelConversation>[]`. The order is:
     1. Conversation (`id: 'title'`);
     2. Chat app;
     3. Workspace;
     4. AI employees;
     5. Status (`accessorKey: 'status'`);
     6. Updated (`id: 'updated'`).
     The new columns set `enableSorting: false`. The route imports the array and drops its inline `useMemo`.
   - The Chat app cell shows `ProviderMark`, or "Unknown chat app" in muted text when `chatApp` is `null`. The Workspace cell shows the name, or nothing when it is `null`.
   - For an untitled `direct` conversation, the Conversation cell falls back to "Direct message". Other untitled conversations keep "Untitled conversation". The cell and the sort value use the same fallback.
   - No new cell uses `truncate`. Text wraps (`wrap-anywhere`), so `checkScreen` finds no cut text.
   - **Tests.**
     - T1: Postgres integration, a new file `apps/core/test/integration/conversation-directory-browser.postgres.integration.test.ts`.
       - Set up the server as `console-profile-directory.postgres.integration.test.ts` does: `handleBrowserControlRoutes`, `_setRuntimeStorageForTest` and a signed-in browser session.
       - Seed with `seedPeopleRoles`, then with `seedConversationDirectory` (described below).
       - Case "lists each conversation with its chat app, its workspace when known and its active AI employees once, counting routed chats". Call `GET /ui/api/conversations?includeInactive=true` and expect, by conversation id:
         - support-escalations: `chatApp { id: 'slack', label: 'Slack' }`, `workspace: 'KnackLabs Rolecheck'`, and employees Donna, then Harvey;
         - the direct chat: employees `[Donna]` only, even though Donna is installed twice;
         - deal-room: employees `[Harvey]` only, because the route row counts, and neither Donna's disabled install nor the offboarded Leaver does;
         - Lena Ops: `chatApp { id: 'telegram', label: 'Telegram' }`, `workspace: null` because the label equals the provider id, and `employees: []`;
         - old-imports: `chatApp: null`, `workspace: null` and `employees: []`, and the row is still listed.
     - T1: remove the unit case "keeps the existing browser conversation listing shape" (`browser-channel-accounts.test.ts:218-234`), and the `conversations.listConversations` stub in that file's `runtime-store.js` mock, which only that case uses. The new Postgres integration case above becomes the one owner test for this response, so the unit file does not get the new reads mocked. Leave the other cases in that file unchanged.
     - T1: end-to-end, a new file `apps/core/test/e2e/console-conversation-directory.postgres.e2e.test.ts`. It signs in with `withSignedInConsole` and seeds with `seedPeopleRoles` and `seedConversationDirectory`, as `console-people.postgres.e2e.test.ts` does. It finds rows in the "Conversations" region by title.
       - Case "item 1 every row shows the chat app logo and name, and the workspace name when one is known":
         - the support-escalations row shows "Slack" and "KnackLabs Rolecheck", and its logo image has loaded: `img.decode()` resolves in the page. The logos are SVGs with only a `viewBox`, so do not check `naturalWidth`;
         - the Lena Ops row shows "Telegram" with a loaded logo (checked the same way), and its Workspace cell is empty;
         - the region holds exactly one link per row.

2. Each active AI employee once, or No AI employee (T1).
   - Move `EmployeeChips` to `apps/web/src/ui/compositions/employee-chips.tsx`, because two screens now use it.
     - Props: `{ employees: { id: string; name: string }[]; variant?: 'link' | 'plain'; emptyLabel?: string }`.
     - It keeps one chip per distinct id.
     - `link`, the default, is today's chip. `plain` has the same chip look as a `<span>`, without hover, focus or press styles.
     - `emptyLabel` defaults to "None yet" and shows in muted text.
   - `people-route.tsx` and `person-detail-route.tsx` pass `employees={work.map((w) => ({ id: w.agentId, name: w.agentName }))}`. People looks and behaves the same.
   - The AI employees cell is `<EmployeeChips variant="plain" emptyLabel="No AI employee" employees={row.original.employees} />`.
   - **Tests.**
     - T1: end-to-end, a new case in `console-conversation-directory.postgres.e2e.test.ts`, "item 2 every row lists each active AI employee once, or says No AI employee":
       - support-escalations shows "Donna Rolecheck" and "Harvey Rolecheck", each exactly once;
       - "Direct message" (the untitled direct chat) shows "Donna Rolecheck" exactly once;
       - deal-room shows "Harvey Rolecheck", and neither "Donna Rolecheck" nor "Leaver Rolecheck";
       - Lena Ops shows "No AI employee";
       - the region has no link named "Donna Rolecheck" or "Harvey Rolecheck".
     - T1: `console-people.postgres.e2e.test.ts` stays unchanged and passes. It shows that People chips are still links.

3. Channel, group or direct message (T2).
   - Move `ChannelIcon` out of `person-channels.tsx` into a reusable `ConversationKindIcon` in a new file `apps/web/src/ui/compositions/conversation-kind-icon.tsx`. Props: `{ kind: string; labelled?: boolean }`, with `labelled` `true` by default.
     - The kinds:
       - `channel`: `Hash`, "Channel";
       - `group`: `LockKeyhole`, "Group";
       - `direct`: `MessageCircle`, "Direct message";
       - `web`: `Globe`, "Web chat";
       - `service`: `Braces`, "API conversation";
       - anything else: `MessagesSquare`, "Conversation".
     - Labelled: a `<span role="img" aria-label={label} title={label}>` around the `aria-hidden` icon, so it has a name and a hover hint.
     - Not labelled: the icon alone, `aria-hidden`.
   - `PersonChannels` uses `<ConversationKindIcon kind={...} labelled={kind !== 'direct'} />`, because its text already says "Direct message".
   - The Conversation cell puts `ConversationKindIcon` beside the title `Link`, in a flex wrapper, never inside the link. The link's name stays exactly the title.
   - **Tests.**
     - T2: end-to-end, a new case "item 3 every row shows whether it is a channel, a group or a direct message":
       - support-escalations has `getByRole('img', { name: 'Channel' })`;
       - deal-room has `'Group'`;
       - "Direct message" and Lena Ops have `'Direct message'`;
       - `getByRole('link', { name: 'support-escalations', exact: true })` and `{ name: 'Lena Ops', exact: true }` are visible. This shows that the label is outside the link.

4. Search by AI employee, chat app or workspace (T2).
   - In `ConversationsRoute`, the `q` filter matches any of these, lowercased and as a substring: the shown title (with the fallback), `chatApp.label`, `workspace`, or any employee name. Status filtering does not change.
   - The placeholder becomes "Title, employee, chat app or workspace". The label and `id` stay.
   - The no-match message becomes "No conversations match these filters. Try a different search or status.". The no-data message stays.
   - **Tests.**
     - T2: end-to-end, a new case "item 4 searching for an AI employee, a chat app or a workspace narrows the list". Each time, type in "Search conversations" and press the Search button. Then compare the region's link texts, sorted:
       - "harvey" leaves deal-room and support-escalations;
       - "donna" leaves Direct message and support-escalations, and not deal-room, where Donna's install is disabled;
       - "Telegram" leaves Lena Ops only;
       - "knacklabs" leaves deal-room, Direct message and support-escalations, and not Lena Ops;
       - "zzzz-no-match" shows "No conversations match these filters" and no links.

**Shared test seed (T1).**

- A new harness file `apps/core/test/harness/conversation-directory-seed.ts` exports `seedConversationDirectory(runtime, roles, { appId?, now? })`. It runs after `seedPeopleRoles` and uses only the real repositories. It creates:
  - a `group` conversation `conversation:directory:group`, titled "deal-room", on the KnackLabs Slack account (`channel-providerAccount:people-roles:slack`). It has three installs saved with `providerAccounts.saveConversationInstall`:
    - `conversation-route:sl:directory-deal-room` for Harvey, active (a row shaped like a route row);
    - `install:directory:group:donna` for Donna, `disabled`;
    - `install:directory:group:leaver` for the offboarded Leaver, active;
  - a Telegram account `channel-providerAccount:directory:telegram` (`providerId: 'telegram'`, `label: 'telegram'`), and a `direct` conversation `conversation:directory:telegram`, titled "Lena Ops", with no installs;
  - a `channel` conversation `conversation:directory:orphan`, titled "old-imports", whose `providerAccountId` names no account.
- It returns the conversation ids and titles. The integration file and the end-to-end file both use it.

## Tasks

**T1 is done when**

- `GET /ui/api/conversations` returns `chatApp`, `workspace` and `employees` for each conversation, from three reads for the whole list. Route rows count, and each active, not offboarded employee is listed once. The OpenAPI path lives in the new route module with a typed item, and the generated SDK types match.
- Each row on the Conversations page shows the chat app logo and name, the workspace when known, and plain employee chips or No AI employee. People looks the same.

**T2 is done when**

- Each row shows a labelled channel, group or direct message icon beside the title link. The icon is a shared component that People also uses.
- The top-bar search narrows the list by AI employee name, chat app or workspace, as well as by title.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Chat app, workspace and AI employees on each row | `listConversationEmployees` in the new `conversation-directory.postgres.ts`. `sendBrowserConversationDirectory` and `conversationDirectoryOpenApiPaths`, with the typed item, in the new `browser-conversation-directory.ts`, and the one-line call from `browser-channel-accounts.ts`. The path moved out of `openapi.ts`, and the regenerated SDK types. `ConversationSummary`, the extended `ChannelConversation` and the picker's map type. `chatAppLogoById`, the reusable `ProviderMark`, `EmployeeChips` moved to compositions with the `plain` variant, and the People callers. The new `conversation-columns.tsx` with the Conversation, Chat app, Workspace, AI employees, Status and Updated columns. About 380 production lines. | 1, 2 | `apps/core/src/adapters/storage/postgres/repositories/conversation-directory.postgres.ts`, `apps/core/src/control/server/routes/browser-conversation-directory.ts`, `apps/core/src/control/server/routes/browser-channel-accounts.ts`, `apps/core/src/control/server/openapi.ts`, `packages/sdk/src/generated/openapi.ts`, `apps/web/src/features/channel-accounts/channel-account-queries.ts`, `apps/web/src/features/agents/components/agent-conversation-picker.tsx`, `apps/web/src/assets/providers/index.ts`, `apps/web/src/ui/compositions/provider-mark.tsx`, `apps/web/src/ui/compositions/employee-chips.tsx`, `apps/web/src/features/people/components/employee-chips.tsx`, `apps/web/src/features/people/routes/people-route.tsx`, `apps/web/src/features/people/routes/person-detail-route.tsx`, `apps/web/src/features/operations/routes/conversation-columns.tsx`, `apps/web/src/features/operations/routes/conversations-route.tsx` | `apps/core/test/integration/conversation-directory-browser.postgres.integration.test.ts` (new file; case "lists each conversation with its chat app, its workspace when known and its active AI employees once, counting routed chats"); `apps/core/test/e2e/console-conversation-directory.postgres.e2e.test.ts` (new file; cases "item 1 every row shows the chat app logo and name, and the workspace name when one is known" and "item 2 every row lists each active AI employee once, or says No AI employee"); `apps/core/test/harness/conversation-directory-seed.ts` (new `seedConversationDirectory`); `apps/core/test/unit/control/server/browser-channel-accounts.test.ts` (removes the case "keeps the existing browser conversation listing shape" and its `listConversations` stub); the `console-activity`, `console-tables` and `console-people` end-to-end cases unchanged | | yes | |
| T2 | Conversation kind icon and wider search | The reusable `ConversationKindIcon` in compositions, moved out of `person-channels.tsx` and used there. The icon beside the title link in the Conversation column. The search filter over title, chat app, workspace and employee names, with the new placeholder and no-match text. No server change. About 90 production lines. | 3, 4 | `apps/web/src/ui/compositions/conversation-kind-icon.tsx`, `apps/web/src/features/people/components/person-channels.tsx`, `apps/web/src/features/operations/routes/conversation-columns.tsx`, `apps/web/src/features/operations/routes/conversations-route.tsx` | `apps/core/test/e2e/console-conversation-directory.postgres.e2e.test.ts` (new cases "item 3 every row shows whether it is a channel, a group or a direct message" and "item 4 searching for an AI employee, a chat app or a workspace narrows the list") | T1 | yes | |

New moving parts: none

## Notes

- **Order inside the story.** T1 runs first. It owns the server, the API shape, OpenAPI, the SDK types, the web type, the new columns file and the new end-to-end file. T2 waits for T1, because it changes `conversation-columns.tsx` and `conversations-route.tsx` again and reads T1's fields. After T1 alone, rows show the chat app, the workspace and the employees, with no kind icon, and search still matches titles only.
- **Order with other work.** Start T1 only after these merge to `main`:
  - the fix `fix/the-status-dropdown-in-the-page-body-pus`. It moves Status beside Refresh in `conversations-route.tsx`, changes `select-field.tsx`, and adds a `console-tables` case that this story must keep passing;
  - CONV-VIEW-1/T1. It also changes `browser-channel-accounts.ts`, `openapi.ts`, the generated SDK types and `people-roles-seed.ts`.
  - ATTN-2/T1 changes `apps/web/src/features/operations/operations-queries.ts`. No part of this story touches that file.
  - `openapi.ts` is at the 700-line budget, and CONV-VIEW-1/T1 adds lines to it. If that part moves the conversation paths into another file, re-check T1's steps and Scope against `main` before T1 starts: the inline block T1 removes may already live elsewhere.
  - If another branch changes `packages/sdk/src/generated/openapi.ts` first, rebase and regenerate it with `npm run generate --workspace @gantry/sdk`. Do not merge it by hand.
- **Design rules.**
  - Follow the Roster, Tools and Onboarding design language.
  - Build `ProviderMark`, `EmployeeChips` and `ConversationKindIcon` once in `ui/compositions`, with props. Do not copy markup.
  - Run unslop and simplify on the changed UI before review.
  - The pull request shows screenshots of the Conversations page at 1440x900, in light and dark, with Slack and Telegram rows, employee chips and No AI employee.
- **Proof.**
  - End-to-end tests run nightly. The four named cases in `console-conversation-directory.postgres.e2e.test.ts` are the proof for review.
  - Pull request CI runs the new Postgres integration file. It is the strongest proof of the employee rule (route rows, disabled installs, offboarded employees, duplicates), the workspace rule and the missing account.
  - `npm run check:generated --workspace @gantry/sdk` must pass after T1.
  - These existing cases keep passing unchanged: console-activity, both Conversations cases in console-tables, console-loading, console-page-headers, console-search, console-people and agent-conversation-picker.
- Ruling: route rows (`conversation-route:` ids) count as an employee working in a conversation - the coordinator decided this so that chats registered through the CLI or the runtime show their employee, and it matches the People page's `listPersonWork`. Only active rows of employees who are not offboarded count, and each employee is listed once.
- Ruling: the employees come from a new direct read, `listConversationEmployees`, and not from `providerAccounts.listConversationInstalls(appId)` with `agents.listAgents(appId)` - the brief named those methods, but the Postgres `listConversationInstalls` drops route rows (`domain-repositories.postgres.ts:803`), so it cannot follow the ruling above. A direct read, like `listPersonWork`, also does the employee join and the dedupe in one query. The repository ports stay unchanged.
- Ruling: the route module reads `listProviderAccounts` once and matches accounts in memory. A conversation whose account is missing stays in the list with `chatApp: null` - `conversations.provider_account_id` has no foreign key, and an inner join would hide rows and change the counts that the table tests check.
- Ruling: the workspace is hidden when the account label is empty, or equals the provider id or the chat app label - such a label says nothing that the Chat app column does not already say.
- Ruling: the OpenAPI path moves into the new route module, as `attentionOpenApiPaths` does - `openapi.ts` is at the 700-line budget, and the typed item belongs next to the code that builds it.
- Ruling: the chat app logos get their own `chatAppLogoById` map, and `providerAssetById` stays as it is - `provider-dialogs.tsx` reads `providerAssetById` for model providers. The ids would not clash, but a separate name says what each map is for.
- Ruling: App, and any chat app without a logo, shows the lucide `AppWindow` icon - there is no App logo asset, and the Gantry logo would read as the product, not as a chat app.
- Ruling: the employee chips on this page are plain, not links - the table tests count exactly one link per row and match link names exactly. People keeps its links.
- Ruling: the new columns cannot be sorted - `conversationSearchSchema` allows only `title`, `status` and `updated`, and sorting by chips or logos adds little. Sorting by chat app can be a later change in `operations-search.ts`.
- Ruling: the kind icon sits beside the title link with its own accessible name, not inside the link - `console-activity` clicks the title link by its exact name, and the status fix's test compares link texts exactly.
- Ruling: an untitled direct conversation shows "Direct message" as its title - "Untitled conversation" hides that it is a direct chat, and the employee chips then say who it is with. Other untitled conversations keep "Untitled conversation".
- Ruling: `web` and `service` conversations get their own icons and labels ("Web chat" and "API conversation") - today's People icon would call them channels, which is wrong.
- Ruling: discover and join keep a `ConversationSummary` type, and only the directory list gets the extended `ChannelConversation` - those two responses come from the unchanged mapper and do not carry the new fields.
- Ruling: `EmployeeChips` and the kind icon move to `ui/compositions` - two screens now use each, and the web rules ask for shared components then.
- Ruling: the unit case "keeps the existing browser conversation listing shape" is removed, not updated - the new Postgres integration case reads the same response through the real route and real storage, and the review rules ask for one owner test per behaviour. Updating the unit case would mean mocking two more reads, and its name describes an old shape, which the no-legacy test rule forbids.
- Ruling: search stays in the browser, over the loaded list - the page already loads every conversation and filters in the browser. A server search would add a query parameter and change nothing visible.
- Spotted: CONV-VIEW-1's sole-employee rule (`loadMessageSenderContext` in `message-senders.ts`) reads `listConversationInstallsByConversation`, which drops route rows. In a chat registered through the CLI or the runtime, its agent messages would show "AI employee" instead of the employee's name, while this list shows the employee. It should use the same rule as this story, for example by reading `listConversationEmployees` for one conversation. This plan does not change CONV-VIEW-1. Raise it as a fix after both merge.
- Not now (later follow-ups):
  - a message count per conversation;
  - the participants and approvers of each conversation;
  - a "Needs you" column for stuck items, after ATTN-2.

| Part | Production files | Estimated changed lines | New test lines included |
|---|---|---|---|
| T1 | 15 | 380 | 330 |
| T2 | 4 | 90 | 90 |
