# Find Slack channels during onboarding

2 parts · Risks: none · New moving parts: none

## What changes for you

- Keep the Slack channel list ten rows tall and scroll its rows inside the table. (Source: owner request, 16 December 2026)
- Load the first 20 channels, then load 10 more each time the person scrolls near the end of the list, with skeleton rows while they load. (Source: owner request, 16 December 2026)
- Fill each batch even when Slack returns short pages. (Source: owner report, 16 December 2026: "when fetched with cursor, slack is sometimes rturning 1 or 2 values only")
- Let people search all accessible workspace channels using the onboarding design and shared components.

Design: none (keeps the existing onboarding channel table and adds the shared search field already used in the assignment step; no new screen or step)

## Why

The channel list grows as more channels load, and people cannot search channels that have not loaded.

## Done when

1. **The channel table stays ten rows tall as channels load, with rows scrolling inside it.**
2. **A search finds matching accessible channels across the workspace, including channels that were not initially loaded.**
3. **People can still join a matching public channel and continue onboarding.**
4. **The table first loads 20 channels and loads 10 more as the person scrolls near the end, showing skeleton rows while loading, with no Load more button. Each batch is full unless the workspace has no more channels.**

## Risks

Risks: none

## For the builders

### Done-when details

**Approach.** The server searches. It follows Slack's page cursors and uses the existing case-insensitive substring match on name, external reference or ID. The web keeps today's paged list and adds the search text to the request.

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
     - That `capture()` check also needs the heading and Continue to stay inside the 1280x800 viewport while the box is taller. Keep desktop scrolling in `.workspace-scroll` and the existing mobile page scrolling.
     - Reduced motion: no motion is added.
   - **Tests.**
     - End-to-end case in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts`: "keeps the Slack channel table ten rows tall while more channels load".
       - Connect. The fixture's first page has 2 channels. Measure the box: its `clientHeight` equals ten times one row's height (within 1px).
       - Click "Load more channels". The fixture's second page adds 13 more, so there are 15 rows. The box height has not changed (the section can shrink when Load more disappears), and the box's `scrollHeight` is larger than its `clientHeight`.
       - Tab to the box and press End. Its `scrollTop` is now above 0, and the last row (`project-11`) lies within the box bounds.
     - Re-record the workspace visual baselines whose pixels change (expect `success-*`, and check `empty-*`) with `GANTRY_UPDATE_ONBOARDING_BASELINES=1` on Linux x64. Check them by eye.

2. A search finds matching channels across the workspace.
   - **Request shape (part 1 owns it).** Add an optional `query` to the channels request everywhere that shape is defined:
     - the route's key list and its parse step (`browser-onboarding-workspace.ts:52-71`). It passes `query: params.get('query') ?? undefined`.
     - `OnboardingWorkspaceDiscoveryInput` (`workspace-service.ts:20-25`).
     - `OnboardingWorkspaceDiscoverRequest` in `apps/core/src/control/server/routes/browser-onboarding-contract.ts:132-137` and in `apps/web/src/features/onboarding/api-types.ts:111-117`.
     - The OpenAPI channels operation only (`openapi-onboarding-routes.ts:389-410`). Add `{ name: 'query', in: 'query', required: false, schema: { type: 'string', maxLength: 80 } }` there. Do not add it to the shared `pageParameters` (lines 183-190), because the members route uses them too.
     - Regenerate `packages/sdk/src/generated/openapi.ts` with `npm run generate --workspace @gantry/sdk`. `check:generated` guards it.
   - **Service rule (pure).** `OnboardingWorkspaceService.discover` cleans up the query:
     - After validating the raw input against the request schema, trim it, remove one leading `#` and trim again for searches like `#general`.
     - Empty text afterwards means no query.
     - A value that is not a string, or that is longer than 80 characters (Slack's longest channel name), is `INVALID_REQUEST`.
   - **Store scan.** `PostgresOnboardingWorkspaceStore.discover` does this when a query is set:
     - It passes `query` to `discovery.discover`, so each page is filtered by the existing `filterDiscoveredConversations`.
     - Start at the supplied cursor, if any. Ask Slack for pages of 200. This scans up to 1,000 entries in five calls.
     - It follows `nextCursor` for at most 5 Slack calls per request, the same bound as the Connect loop's `maxDiscoveryPages` (`workspace-store.postgres.ts:201-221`).
       - It stops early once it has at least `limit` matches.
       - Track cursors including the starting cursor. Stop on a repeat and return no continuation so Load more cannot request the same page again.
     - It returns every match from the pages it read, with `nextCursor` set to Slack's cursor after the last page read, or `null` at exhaustion or a repeated cursor. Treat `limit` as a search stop threshold. Never drop the tail of a matching page because Slack can only resume at the next page.
     - A search with no match returns `{ items: [], nextCursor }`. It must not call `empty()`, which would show "No conversations found…" as an error.
     - (Superseded by the owner report in Notes: the no-query path also fills the batch.) Without a query, `empty()` stays only when Slack returns no rows and no cursor. The existing integration test "continues a filtered empty first page during Connect without changing single-page GET discovery" pins this.
   - **Web.**
     - Add a search field above the box: an icon, a label for screen readers, "Search Slack channels", and the placeholder "Find a Slack channel". Use the shared composition in Notes and set the input maximum length to 80.
     - Keep the typed text in `WorkspaceScreen` alongside the Join result (item 3). In `use-workspace.ts`, initialize the settled query from that text on remount. After 350ms without typing, it sets the search query, the same pause `agent-role-selector.tsx:45-51` uses. The query goes into the `useInfiniteQuery` key and params, as `query` when not empty.
     - Use `placeholderData: keepPreviousData`, so the rows stay in place while a new search loads. Mark the box `aria-busy` while settling or fetching. Disable paging and actions on stale rows until the new results arrive. Reset the box scroll position for a new search, preserve it on Load more.
     - "Load more channels" continues the same search from the returned cursor. "Refresh channels" reloads the current search.
     - **Empty search state**, inside the box, with `role="status"`:
       - No match and no cursor left: `No channels match "<text>".`
       - No match but a cursor is left: `No match in the channels checked so far. Load more channels to keep searching.`
     - Escape in the search field clears it.
     - A polite live status announces the number of distinct matches loaded after each search settles. Use the accumulated rows and final cursor for empty states. Keep the usual unfiltered guidance for blank or solely `#` input.
   - **Edge cases.**
     - **Slack rate limit.** A search makes up to 5 Slack calls, and several searches can exhaust Slack’s rate limit. If people type fast, Slack can refuse with a rate-limit error. The 350ms pause limits this. A refusal uses the existing error text and "Retry channels" or "Retry channel page" as appropriate. No retry loop is added.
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
       - Five nonmatching pages return an empty list with a continuation. Resume with that cursor and the same query. With limit 1 and two matches on that page, keep both and stop before the next call. Reuse the fixture for a repeated cursor.
     - End-to-end case: "searches Slack channels that are not loaded and shows an empty search state".
       - Connect, so only page 1 (2 channels) is loaded. Type `project-7`.
       - `project-7` from page 2 appears without clicking "Load more channels". A `conversations.list` call with `cursor=workspace-page-2` happened after typing, and `team-support` is not shown.
       - Type `zzz-none`. `No channels match "zzz-none".` appears inside the box, and the box height is unchanged.

3. Joining a match still lets people continue.
   - **Today's gap.** `continue()` and `canContinue` look only at `choices`, the rows on screen (`use-workspace.ts:234-257`). After joining a channel found by search, clearing the search hides that row, and Continue turns off.
   - **Change.**
     - Keep the ID of the last successful Join and the typed search apart from the rows on screen. Hold it in `WorkspaceScreen` (`workspace-screen.tsx`), outside the keyed `WorkspaceForm`, and pass it and its setter down: the form remounts when the setup version changes, and the first Join changes that version (`workspace-store.postgres.ts:322-330`), so state inside the form is lost. Save the ID on successful Join before status refresh. Preserve both values across version changes for the same setup and account. Reset both on setup or account change and successful reconnect.
     - The end-to-end case below starts with no joined channel on the initial page or in the matching results, so the first Join is the one that bumps the version; it must still end with Continue enabled.
     - `continue()` confirms the first joined row on screen, or else that saved ID.
     - `canContinue` is true when either exists, with the other conditions unchanged.
     - A successful "Refresh channels" clears the saved ID, as it clears local Join receipts today. The existing check at `onboarding-workspace.postgres.e2e.test.ts:538-544` needs this.
     - Joining sends the same request as today (`onboardingApi.joinChannel`), and the server joins by ID. A channel does not need to be loaded before it is joined.
   - **Fixture.** `apps/core/test/e2e/support/workspace-browser.ts` cannot join a page-2 channel today:
     - `conversations.join` always answers with `PUBLIC` (lines 163-170), so the store's ID check fails for `CPROJECT7`.
     - `conversations.info` reports membership only for `CSECOND01`, `PUBLIC` and `PRIVATE`, and always names the channel `team-support` (lines 148-162).
     - Fix: keep one ID-to-name table for both pages and a set of joined IDs. `join` reads `channel` from the JSON body, adds it to the set and returns it. `info` returns the real name and membership. Use the same membership data in `list`, `info` and `join`. Reset the set per test. Keep today's `slack.joined` and `slack.privateJoined` behaviour for `PUBLIC` and `PRIVATE`, so the existing cases still pass.
   - **Tests.** End-to-end case: "joins a public channel found by search with the keyboard and continues to Assign Work".
     - Connect. Use only the keyboard from here: Tab to the search field and type `project-7`.
     - Tab to "Join project-7" and press Enter. The row shows "Joined".
     - Return to the search field with the keyboard and press Escape. Wait for the first unfiltered page. `project-7` is no longer listed, and Continue is still enabled.
     - Tab to Continue and press Enter. Check that confirmation looks up `CPROJECT7` and the "Put Alex to work" heading appears.

4. Loading as the person scrolls, with skeleton rows. Evidence, edge cases and tests are in Notes under "Owner change, 16 December 2026". Delivered by T2.

## Tasks

**T1 is done when**

- Search finds later matches and returns a cursor when more pages remain.
- An exhausted search returns an empty list. Requests without search still read one page.

**T2 is done when**

- The channel list scrolls inside a box ten rows tall.
- Search finds a channel beyond the first page and distinguishes partial from complete results.
- A person can join that channel, clear search and continue using the keyboard.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Search channels on the server | Optional `query` on the channels route, service, store, contract, web request type and OpenAPI operation, with the SDK types regenerated. The service rule trims the text, removes a leading `#` and allows at most 80 characters. With a query, the store reads Slack pages of 200 for at most 5 calls and returns the matches and the next cursor. A search with no match returns an empty list, not an error. With no query, discovery is unchanged. 6 hand-edited production files and one generated SDK file. About 170 changed lines including tests, excluding generated output. | 2, 4 | `apps/core/src/control/server/routes/browser-onboarding-workspace.ts`, `apps/core/src/control/server/routes/browser-onboarding-contract.ts`, `apps/core/src/control/server/openapi-onboarding-routes.ts`, `apps/core/src/application/onboarding/workspace-service.ts`, `apps/core/src/adapters/storage/postgres/repositories/onboarding/workspace-store.postgres.ts`, `apps/web/src/features/onboarding/api-types.ts`, `packages/sdk/src/generated/openapi.ts` | Query-rule cases in `apps/core/test/unit/application/onboarding/workspace-service.test.ts`; the `query` decode case in `apps/core/test/unit/control/server/browser-onboarding.test.ts`; page-two match, exhausted search, bounded resume, whole-page results and repeated cursor in `apps/core/test/integration/onboarding-workspace.postgres.integration.test.ts`, `npm run check:generated --workspace @gantry/sdk` | | no | |
| T2 | Ten-row channel table with search | A shared `SearchField` composition, also used by the assignment conversation picker with no pixel change. The workspace channel list becomes a focusable scroll box exactly ten rows tall, with a search field (350ms pause), empty-search states, a match-count announcement and Escape to clear. Continue works after joining a channel found by search. The Slack fake tracks joined channels, and the changed workspace baselines are re-recorded. 7 hand-edited production files. About 350 changed lines including tests, excluding snapshots. | 1, 3, 4 | `apps/web/src/ui/compositions/search-field.tsx`, `apps/web/src/features/onboarding/steps/workspace/workspace-channels.tsx`, `apps/web/src/features/onboarding/steps/workspace/workspace-screen.tsx`, `apps/web/src/features/onboarding/steps/workspace/use-workspace.ts`, `apps/web/src/features/onboarding/steps/workspace/workspace.css`, `apps/web/src/features/onboarding/steps/assignment/conversation-picker.tsx`, `apps/web/src/features/onboarding/steps/assignment/assignment.css`, `apps/web/visual-baselines/workspace/*` | Three end-to-end cases in `apps/core/test/e2e/onboarding-workspace.postgres.e2e.test.ts`: "keeps the Slack channel table ten rows tall while more channels load", "searches Slack channels that are not loaded and shows an empty search state", "joins a public channel found by search with the keyboard and continues to Assign Work"; the joined-ID and name table in `apps/core/test/e2e/support/workspace-browser.ts`; `apps/core/test/e2e/onboarding-assignment.postgres.e2e.test.ts` visual cases pass unchanged | T1 | yes | |

New moving parts: none

## Notes

- **Scope and order.** No started, unmerged part of another story claims these paths. T1 owns the optional query across both request types and the checked-in SDK output. The route test pins decoding at the service boundary. T2 consumes that contract through the existing `api.ts` query serializer, which already forwards every defined parameter.
- **Proof and size.** Allow about 100 new test lines for T1 and 150 for T2. Extend the existing discovery page fixture and reuse the workspace browser setup, Connect helpers and visual matrix. Keep the existing retry, refresh and assignment cases. Each numbered browser case below the builder heading owns one user-visible outcome.
- Ruling: retain the search text through the first Join - the keyed form remount would otherwise remove the matching row before the keyboard user can see Joined and clear the search.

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
- Ruling (superseded by the owner, 16 December 2026): the owner asked for loading as the person scrolls instead of the Load more button - first page 20, then 10 per page, with skeleton rows.
- Ruling: move the assignment conversation picker onto the shared search field - the owner's rule is one shared component, not copies per screen; its pixels must not change.
- Ruling: Continue remembers the last joined channel even when the search hides it, and "Refresh channels" clears it - this keeps Done-when 3 working and keeps today's refresh rule.
- Ruling: keep the last joined channel ID in WorkspaceScreen, above the keyed form - the first Join bumps the setup version and remounts the form (cold read round 1).
- Owner change, 16 December 2026: "instead of 10 rows make it fetch 20 with infinite loading as user scrolls in batches of 10 and show skeleton loaders". Builder notes for T2:
  - This is Done-when item 4, delivered by T2.
  - The box stays exactly ten rows tall. The first request asks for `limit: 20`; each next page asks for `limit: 10` (carry the limit in the `useInfiniteQuery` page param with the cursor). T1's route already accepts limit 1-100 and treats it as the search stop threshold, so T1 is unchanged.
  - Remove the "Load more channels" button. Put a sentinel row at the end of the scroll box and use an IntersectionObserver with the box as `root` and a rootMargin of about two rows; when it is visible, `hasNextPage` is true and no page is in flight, fetch the next page. Keyboard users reach it by scrolling the focusable box with arrow keys or Page Down.
  - While a page loads, show three skeleton rows inside the box using the shared skeleton primitive added by CONSOLE-LOADING-1 (search `apps/web/src/ui` for it; do not copy a new one). The first load shows ten skeleton rows. Mark the box `aria-busy` while fetching.
  - Search: the same scroll loading continues the search from the returned cursor. To bound Slack calls when nothing matches, auto-continue at most 3 consecutive pages that add no new rows; then show the existing text "No match in the channels checked so far." with a "Keep searching" button that loads the next page and resets the count.
  - A failed page shows the existing error text with a Retry button in place of the skeleton rows; scrolling does not retry it in a loop.
  - Tests: replace the end-to-end steps that click "Load more channels" with scrolling the box to the end (`box.scrollTop = box.scrollHeight`) and waiting for the next rows. Add an end-to-end case "loads 20 Slack channels, then 10 more as the list scrolls, with skeleton rows while loading": the fixture returns more than 30 channels, first render shows 20 rows, scrolling to the end shows skeleton rows (hold the fixture's next response), then 30 rows; the box height is unchanged throughout. Keep "Refresh channels".
  - Fixtures (cold read round 3): automatic paging loads page two as soon as the sentinel shows, and the current fixture's first page has only two rows. Make the fixture's first page at least 20 rows so the sentinel starts below the box, and in the search and Join cases assert `project-7` is absent before searching and after clearing the search (do not scroll in between).
- Owner report, 16 December 2026: Slack sometimes returns 1 or 2 channels for a cursor page. Cause: `conversations.list` applies `limit` before it drops archived channels and conversations the bot cannot see, so a page can hold fewer than `limit` items, even zero, while `next_cursor` is still set (Slack documents this). Today the store makes one Slack call per request (`workspace-store.postgres.ts:275-286`) and returns that short page.
  - Ruling: T1 applies its bounded page loop to the no-query path too - read Slack pages of 200 following `next_cursor` until the filtered rows reach the requested `limit` or the cursor ends, at most 5 Slack calls per request, and return Slack's cursor after the last page read. Return every row of the pages read, even past `limit`, so no row is skipped by the cursor. An empty result with a cursor left is not an error. This replaces "Without a query nothing changes" above.
  - T1 test: Postgres integration case with the Slack fake returning pages of 1, 0 and 30 channels with cursors; a request with `limit: 20` returns at least 20 rows from three Slack calls and the cursor after the third page.
  - T1 now also covers item 4's full-batch rule.
- Owner decision, 16 December 2026: no channel count beside the Slack channels header (Slack has no total for bots).
