# Find Slack channels during onboarding

2 parts · Risks: none · New moving parts: none

## What changes for you

- Keep the Slack channel list ten rows tall and scroll its rows inside the table.
- Let people search all accessible workspace channels using the onboarding design and shared components.

Design: none (keeps the existing onboarding channel table and adds the shared search field already used in the assignment step; no new screen or step)

## Why

The channel list grows as more channels load, and people cannot search channels that have not loaded.

## Done when

1. **The channel table stays ten rows tall as channels load, with rows scrolling inside it.**
2. **A search finds matching accessible channels across the workspace, including channels that were not initially loaded.**
3. **People can still join a matching public channel and continue onboarding.**

## Risks

<!-- Each one-way step: deleting data, a destructive migration, a new vendor. -->

Risks: none

## For the builders

<!-- Everything from here down is for the agents. The owner doesn't see it when approving, and
tightening it needs no new approval. -->

### Done-when details

<!-- Under each Done-when item's number: its evidence, edge cases and the tests that prove it.
Workers and reviewers get the entries of the items they cover. An item with nothing to add has
no entry. -->

**Approach.** The server searches. It follows Slack's page cursors and returns only the channels whose name contains the search text. The web keeps today's paged list and adds the search text to the request.

- **Why not search in the browser.** Slack's `conversations.list` has no name filter. A browser-side search would have to load every page first: about 20 requests at today's page size of 50 for 1,000 channels, all against a Slack method with a rate limit. It would also need a web-side pure rule, and the web app keeps only its three onboarding unit tests (see `plans/ONBOARD-CONNECT-1.read.md:53`).
- **Most of the server pieces exist already.**
  - The discovery port already takes `query` (`ProviderConversationDiscoveryPort.discover` in `apps/core/src/application/provider-conversations/provider-conversation-control-use-cases.ts:74-82`).
  - The Slack branch of `RuntimeSecretConversationDiscovery.discover` already filters each page with `filterDiscoveredConversations`. That match is case-insensitive and checks the name and the ID (`apps/core/src/channels/control-provider-catalog.ts:127-141`, `314-330`).
  - What is missing: the route, service and store never pass `query`, and the store reads only one Slack page per request.

**How channels load today.**

- The web loads pages of 50 (`limit: 50`) with `useInfiniteQuery` and has a "Load more channels" button (`use-workspace.ts:71-90`, `workspace-channels.tsx:103-117`). The list grows by up to 50 rows per click.
- The route `GET /ui/api/onboarding/slack/channels` accepts only `providerAccountId`, `cursor` and `limit` (`browser-onboarding-workspace.ts:52-71`).
- `OnboardingWorkspaceService.discover` limits `limit` to 1-100 and `cursor` to 1,000 characters (`workspace-service.ts:59-72`).
- `PostgresOnboardingWorkspaceStore.discover` makes exactly one Slack call (`workspace-store.postgres.ts:275-288`). It throws `CONVERSATION_DISCOVERY_EMPTY` when a page has no items and no next cursor (line 285).
- `SlackSetupDiscoveryClient.discover` calls `conversations.list` for public and private channels, group messages and direct messages, without archived conversations (`apps/core/src/channels/slack/setup-discovery.ts:166-184`).

1. The channel table stays ten rows tall.
   - **Today.** `.workspace-channels` is a plain grid with `gap: 8px`. Its rows use `flex-wrap: wrap`, and names use `overflow-wrap: anywhere` (`workspace.css:253-273`). Rows with a Join button are taller than text-only rows, and the list grows with every page.
   - **Change.**
     - Wrap the `<ul>` in one scroll box with a fixed height of exactly ten rows. The minimum and maximum are both ten rows.
       - Give the rows one height, set by a CSS custom property such as `--workspace-channel-row-height`. Size it to the Join button plus the row border.
       - Set the box height to `calc(10 * var(--workspace-channel-row-height))` with `overflow-y: auto`.
       - Rows do not wrap, and there is no grid gap. The row border is inside the row height.
       - A long name is cut short with an ellipsis. The full name stays in `title` and in the Join button's accessible name (`Join <name>`).
       - Rows keep today's content: icon, name, "Joined" or "Not joined", and the Join button or "Invite the bot".
     - The box keeps the same height while loading, with fewer than ten rows, and with the empty-search message.
       - The loading skeleton fills the box. Today it is one `h-16` skeleton (`workspace-channels.tsx:37-40`).
       - The empty-search message is shown inside the box.
       - Error text and Retry stay below the box, as today.
     - Keep the "Refresh channels" button, and keep "Load more channels" below the box. Loading more adds rows inside the box, and the box does not grow.
     - **Keyboard.** Joined rows have nothing focusable, so the box itself must be focusable. Give it `tabIndex={0}`, `role="region"` and an accessible name, "Slack channel list". Tabbing to a Join button scrolls it into view.
     - **Design.** Follow the onboarding card look already in `workspace.css`. `DataTable` (`apps/web/src/ui/compositions/data-table.tsx`) does not fit: it has a pager and a 680px minimum width, which overflows the 375px layout. The rows stay in `workspace-channels.tsx`, because no other screen shows this row.
   - **Edge cases.**
     - With 375px and 768px viewports, the rows must not wrap and the page must not scroll sideways. The visual `capture()` check (`onboarding-workspace.postgres.e2e.test.ts:832-867`) already asserts that the page is not wider than the viewport.
     - That `capture()` check also needs the heading and Continue to stay inside the 1280x800 viewport while the box is taller. The step scrolls inside `.workspace-step`; keep it that way.
     - Reduced motion: no motion is added.
   - **Tests.**
     - End-to-end case in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts`: "keeps the Slack channel table ten rows tall while more channels load".
       - Connect. The fixture's first page has 2 channels. Measure the box: its `clientHeight` equals ten times one row's height (within 1px).
       - Click "Load more channels". The fixture's second page adds 13 more, so there are 15 rows. The box height and the section height have not changed, and the box's `scrollHeight` is larger than its `clientHeight`.
       - Tab to the box and press End. Its `scrollTop` is now above 0, and the last row (`project-11`) is visible.
     - Re-record the workspace visual baselines whose pixels change (expect `success-*`, and check `empty-*`) with `GANTRY_UPDATE_ONBOARDING_BASELINES=1` on Linux x64. Check them by eye.

2. A search finds matching channels across the workspace.
   - **Request shape (part 1 owns it).** Add an optional `query` to the channels request everywhere that shape is defined:
     - the route's key list and its parse step (`browser-onboarding-workspace.ts:52-71`). It passes `query: params.get('query') ?? undefined`.
     - `OnboardingWorkspaceDiscoveryInput` (`workspace-service.ts:20-25`).
     - `OnboardingWorkspaceDiscoverRequest` in `apps/core/src/control/server/routes/browser-onboarding-contract.ts:132-137` and in `apps/web/src/features/onboarding/api-types.ts:111-117`.
     - The OpenAPI channels operation only (`openapi-onboarding-routes.ts:389-410`). Add `{ name: 'query', in: 'query', required: false, schema: { type: 'string', maxLength: 80 } }` there. Do not add it to the shared `pageParameters` (lines 183-190), because the members route uses them too.
     - Regenerate `packages/sdk/src/generated/openapi.ts` with `npm run generate --workspace @gantry/sdk`. `check:generated` guards it.
   - **Service rule (pure).** `OnboardingWorkspaceService.discover` cleans up the query:
     - It trims the text and removes one leading `#`, because people type `#general`.
     - Empty text afterwards means no query.
     - A value that is not a string, or that is longer than 80 characters (Slack's longest channel name), is `INVALID_REQUEST`.
   - **Store scan.** `PostgresOnboardingWorkspaceStore.discover` does this when a query is set:
     - It passes `query` to `discovery.discover`, so each page is filtered by the existing `filterDiscoveredConversations`.
     - It asks Slack for pages of 200. Slack recommends at most 200 per page.
     - It follows `nextCursor` for at most 5 Slack calls per request, the same bound as the Connect loop's `maxDiscoveryPages` (`workspace-store.postgres.ts:201-221`).
       - It stops early once it has at least `limit` matches.
       - It stops if Slack repeats a cursor.
     - It returns every match from the pages it read, with `nextCursor` set to Slack's cursor after the last page read, or `null` when Slack has no more pages.
     - A search with no match returns `{ items: [], nextCursor }`. It must not call `empty()`, which would show "No conversations found…" as an error.
     - Without a query nothing changes: one Slack call at the requested limit, and `empty()` stays. The existing integration test "continues a filtered empty first page during Connect without changing single-page GET discovery" pins this.
   - **Web.**
     - Add a search field above the box: an icon, a label for screen readers, "Search Slack channels", and the placeholder "Find a Slack channel". Build it on the shared composition described in Notes.
     - `use-workspace.ts` keeps the typed text. After 350ms without typing, it sets the search query, the same pause `agent-role-selector.tsx:45-51` uses. The query goes into the `useInfiniteQuery` key and params, as `query` when not empty.
     - Use `placeholderData: keepPreviousData`, so the rows stay in place while a new search loads. Mark the box `aria-busy` while it is fetching.
     - "Load more channels" continues the same search from the returned cursor. "Refresh channels" reloads the current search.
     - **Empty search state**, inside the box, with `role="status"`:
       - No match and no cursor left: `No channels match "<text>".`
       - No match but a cursor is left: `No match in the channels checked so far. Load more channels to keep searching.`
     - Escape in the search field clears it.
     - A polite live status announces the number of matches after each search settles.
   - **Edge cases.**
     - **Slack rate limit.** A search makes up to 5 Slack calls, and Slack allows about 20 `conversations.list` calls a minute, with short bursts. If people type fast, Slack can refuse with a rate-limit error. The 350ms pause limits this. A refusal uses the existing error text and the "Retry channels" button. No retry loop is added.
     - Only channels the bot can see are found: every public channel, and private channels and group messages only when the bot is a member. That matches "accessible" in the Done-when.
     - Direct messages have no name. They match only by ID, as today.
   - **Tests.**
     - Unit (pure rule), in `apps/core/test/unit/application/onboarding/workspace-service.test.ts`:
       - an 81-character query and a non-string query are `INVALID_REQUEST`;
       - `'  #eng '` reaches the store as `'eng'`;
       - a blank query reaches the store as no query.
     - Route test, in `apps/core/test/unit/control/server/browser-onboarding.test.ts`: extend "decodes one bounded channel query without losing the opaque cursor" with `query=%23eng` and expect `query: '#eng'` passed to the service. A repeated `query` key is still rejected.
     - Postgres integration, with only Slack faked, in `apps/core/test/integration/onboarding-workspace.postgres.integration.test.ts`. Let `discoveryPages` entries carry channel names.
       - A query that matches only on the second Slack page returns that match. Both Slack calls carry `limit=200`, and the second carries the first page's cursor.
       - A query with no match on an exhausted workspace returns `{ items: [], nextCursor: null }`, not `CONVERSATION_DISCOVERY_EMPTY`.
       - A workspace with more pages than the bound stops after 5 Slack calls and returns the next cursor.
     - End-to-end case: "searches Slack channels that are not loaded and shows an empty search state".
       - Connect, so only page 1 (2 channels) is loaded. Type `project-7`.
       - `project-7` from page 2 appears without clicking "Load more channels". A `conversations.list` call with `cursor=workspace-page-2` happened after typing, and `team-support` is not shown.
       - Type `zzz-none`. `No channels match "zzz-none".` appears inside the box, and the box height is unchanged.

3. Joining a match still lets people continue.
   - **Today's gap.** `continue()` and `canContinue` look only at `choices`, the rows on screen (`use-workspace.ts:234-257`). After joining a channel found by search, clearing the search hides that row, and Continue turns off.
   - **Change.**
     - Keep the ID of the last successful Join in state, apart from the rows on screen. Hold it in `WorkspaceScreen` (`workspace-screen.tsx`), outside the keyed `WorkspaceForm`, and pass it and its setter down: the form remounts when the setup version changes, and the first Join changes that version (`workspace-store.postgres.ts:322-330`), so state inside the form is lost. Reset it only when the setup id changes. The search text may reset on that remount; the joined ID must not.
     - The end-to-end case below starts with no joined channel, so the first Join is the one that bumps the version; it must still end with Continue enabled.
     - `continue()` confirms the first joined row on screen, or else that saved ID.
     - `canContinue` is true when either exists, with the other conditions unchanged.
     - "Refresh channels" clears the saved ID, as it clears local Join receipts today. The existing check at `onboarding-workspace.postgres.e2e.test.ts:538-544` needs this.
     - Joining sends the same request as today (`onboardingApi.joinChannel`), and the server joins by ID. A channel does not need to be loaded before it is joined.
   - **Fixture.** `apps/core/test/e2e/support/workspace-browser.ts` cannot join a page-2 channel today:
     - `conversations.join` always answers with `PUBLIC` (lines 163-170), so the store's ID check fails for `CPROJECT7`.
     - `conversations.info` reports membership only for `CSECOND01`, `PUBLIC` and `PRIVATE`, and always names the channel `team-support` (lines 148-162).
     - Fix: keep one ID-to-name table for both pages and a set of joined IDs. `join` reads `channel` from the JSON body, adds it to the set and returns it. `info` returns the real name and membership. Keep today's `slack.joined` and `slack.privateJoined` behaviour for `PUBLIC` and `PRIVATE`, so the existing cases still pass.
   - **Tests.** End-to-end case: "joins a public channel found by search with the keyboard and continues to Assign Work".
     - Connect. Use only the keyboard from here: Tab to the search field and type `project-7`.
     - Tab to "Join project-7" and press Enter. The row shows "Joined".
     - Press Escape to clear the search. `project-7` is no longer listed, and Continue is still enabled.
     - Tab to Continue and press Enter. The "Put Alex to work" heading appears.

## Tasks

<!-- One row per task. Covers: the Done-when numbers it delivers, at most three. Scope: the paths
it may change. Before writing each Scope, search the code for the files the task needs. The plan
check refuses two tasks whose Scope paths have the same prefix up to the first wildcard, unless
one waits for the other through After, directly or through another task; it names both tasks.
Paths with a segment named `tests`, `test`, `__tests__` or `spec` do not cause Scope overlaps
and can be shared without an After link. Explicit After links still apply.
When tasks need the same production file, put it in the first task's Scope with the shared names and stubs;
tasks that need them wait for that task through After and then own only their files. Keep a file
that a script can make at build time out of the repo and out of every Scope; when the repo keeps such
a file on purpose, give its change to one part that the others wait for. Tests: the
tests it adds or changes. After: the tasks it waits for. When two tasks share a function, field,
file format or command, the first task pins it: it commits the shared names and stubs plus one
test that crosses both sides, and the tasks that use it list it under After. Split tasks so each
owns its files; shared lines (command table, guide list, registry) go to one task or a small last
wiring task; After only when a task needs another task's code. The
Developer column is optional: the lead fills or changes a GitHub username here, below For the
builders, without another approval. Leave it blank for an unassigned part. Forge next uses
the caller's GitHub login; another developer may start it with a warning. Existing tables
without Developer still work. The moving-parts line stays last: "none", or each new dependency, service, datastore,
queue, background job or abstraction layer, with the Done-when item that needs it. -->

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Search channels on the server | Optional `query` on the channels route, service, store, contract, web request type and OpenAPI operation, with the SDK types regenerated. The service rule trims the text, removes a leading `#` and allows at most 80 characters. With a query, the store reads Slack pages of 200 for at most 5 calls and returns the matches and the next cursor. A search with no match returns an empty list, not an error. With no query, discovery is unchanged. About 120 changed lines. | 2 | `apps/core/src/control/server/routes/browser-onboarding-workspace.ts`, `apps/core/src/control/server/routes/browser-onboarding-contract.ts`, `apps/core/src/control/server/openapi-onboarding-routes.ts`, `apps/core/src/application/onboarding/workspace-service.ts`, `apps/core/src/adapters/storage/postgres/repositories/onboarding/workspace-store.postgres.ts`, `apps/web/src/features/onboarding/api-types.ts`, `packages/sdk/src/generated/openapi.ts` | Query-rule cases in `apps/core/test/unit/application/onboarding/workspace-service.test.ts`; the `query` decode case in `apps/core/test/unit/control/server/browser-onboarding.test.ts`; the three search cases (match on page 2, empty result, 5-call bound with cursor) in `apps/core/test/integration/onboarding-workspace.postgres.integration.test.ts` | | no | |
| T2 | Ten-row channel table with search | A shared `SearchField` composition, also used by the assignment conversation picker with no pixel change. The workspace channel list becomes a focusable scroll box exactly ten rows tall, with a search field (350ms pause), empty-search states, a match-count announcement and Escape to clear. Continue works after joining a channel found by search. The Slack fake tracks joined channels, and the changed workspace baselines are re-recorded. About 300 changed lines. | 1, 2, 3 | `apps/web/src/ui/compositions/search-field.tsx`, `apps/web/src/features/onboarding/steps/workspace/workspace-channels.tsx`, `apps/web/src/features/onboarding/steps/workspace/workspace-screen.tsx`, `apps/web/src/features/onboarding/steps/workspace/use-workspace.ts`, `apps/web/src/features/onboarding/steps/workspace/workspace.css`, `apps/web/src/features/onboarding/steps/assignment/conversation-picker.tsx`, `apps/web/src/features/onboarding/steps/assignment/assignment.css`, `apps/web/visual-baselines/workspace/*` | Three end-to-end cases in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts`: "keeps the Slack channel table ten rows tall while more channels load", "searches Slack channels that are not loaded and shows an empty search state", "joins a public channel found by search with the keyboard and continues to Assign Work"; the joined-ID and name table in `apps/core/test/e2e/support/workspace-browser.ts`; `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` visual cases pass unchanged | T1 | yes | |

New moving parts: none

## Notes

- **Shared search field.** Add `apps/web/src/ui/compositions/search-field.tsx`. No shared search composition exists yet.
  - `TextField` (`apps/web/src/ui/compositions/text-field.tsx`) shows a visible label and uses an `h-9` input, so it does not match onboarding's search look.
  - The look to move is the assignment picker's: the `Search` icon placed inside the field and the input's left padding (`conversation-picker.tsx:45-57`, `assignment.css:73-87`).
  - Build it from the `Field`, `FieldLabel` and `Input` primitives, with a label for screen readers, the icon, `type="search"`, Escape to clear, and props passed on to the input (`aria-describedby`, `aria-controls`, placeholder).
  - Move `conversation-picker.tsx` onto it, delete the `.assignment-search` rules, and use it for the channel search. The two onboarding screens then share one field and nothing is copied.
  - The assignment visual baselines must not change. If they differ, fix the composition (for example, hide Chromium's built-in clear button) instead of re-recording them.
- **Design rules for T2.** Follow the Roster, Tools (MCP) and Onboarding design language, which here is the existing `workspace.css` card look. Run unslop and simplify on the changed UI before review. The pull request shows screenshots of the channel box (with 2 rows, with 15 rows, during a search, and with an empty search) at 1280x800 and 375x812.
- **No new web unit test file.** The web app keeps its three onboarding unit tests. Proof of the web behaviour is in the end-to-end cases. The pure rule (cleaning up the query text) lives in the core service and has unit tests there.
- **End-to-end tests run nightly.** The three named cases in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts` are the proof for review. Pull request CI runs the Postgres integration test from T1.
- Ruling: search on the server, following Slack's cursors - Slack has no name filter, and loading every page in the browser costs about 20 rate-limited requests for 1,000 channels.
- Ruling: at most 5 Slack calls of 200 per search request, then return a cursor - this is the same bound as Connect, it stays within Slack's per-page advice, and "Load more channels" continues the search.
- Ruling: keep "Load more channels" below the ten-row box instead of loading pages as the person scrolls - it keeps today's paging, retry and end-to-end checks, and the box stays a fixed size either way.
- Ruling: move the assignment conversation picker onto the shared search field - the owner's rule is one shared component, not copies per screen; its pixels must not change.
- Ruling: Continue remembers the last joined channel even when the search hides it, and "Refresh channels" clears it - this keeps Done-when 3 working and keeps today's refresh rule.
- Ruling: keep the last joined channel ID in WorkspaceScreen, above the keyed form - the first Join bumps the setup version and remounts the form (cold read round 1).
