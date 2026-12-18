# Consistent Console tables and page headers

6 parts · Risks: none · New moving parts: shared top bar and table controls

## What changes for you

- Give Console pages consistent titles, contextual search and breadcrumbs.
- Give every Console table a consistent height, scrolling, pagination and loading and empty states.

Design: none (these changes reuse existing Console screens, navigation and list actions without adding a screen or changing the flow)

## Why

Console pages present titles, search, tables and loading states inconsistently, making them harder to scan and navigate.

## Done when

1. **Console tables fill the available viewport height, reserve space for at least ten rows and scroll internally when needed.**
2. **Page titles appear in the top bar, with search to the left of the theme toggle where useful.**
3. **Every table offers page size, previous and next controls, and page numbers using shadcn base Pagination.**
4. **Every table shows a skeleton while loading and a clear empty state when it has no results.**
5. **Nested pages show shadcn base Breadcrumbs, including loading states, and small loaders use shadcn base Spinner.**
6. **Shared components are reusable and stateless, shared logic is extracted, and onboarding stays unchanged.**

## Risks

Risks: none

## For the builders

### Done-when details

1. **Tables use the remaining height.** DataTable defaults to six rows. Custom roles reserves 330px, audit caps at 480px and the server picker uses 240px. Replace separate limits with one table frame using the actual space below the surrounding content, existing row and header tokens and room for the pager. Reserve ten normal rows even while loading, empty or on a short last page. On short screens allow the page or dialog to scroll enough to reach the minimum and controls. Keep excess rows and wide columns inside one keyboard-accessible scroll region with sticky headings and the footer outside it. Avoid nested scroll owners from the Table primitive. Recalculate on resize and when surrounding content changes. In “People fills the available height”, measure the frame at two tall heights and a short phone size, scroll a long page and check header and pager position, ten-row minimum and no document-width overflow. Repeat the minimum check after filtering to zero.

2. **One title and the relevant search.** AppShell owns the banner and theme button. PageHeader currently puts the h1 in the body. Provide shared title and search slots in the shell, retaining heading IDs, page actions, descriptions, status and accessible labels. Cover the separate employee and channel account headings too. Keep the banner usable at phone widths with navigation, theme and full-screen actions intact. The page-width test currently waits for an h1 inside PageContainer. Wait for the loaded banner title and body separately and retain all geometry checks.

   Move existing page searches for People, Conversations, Jobs, Chat sessions, providers, MCP servers, Skills and custom roles immediately left of the theme button. Preserve submit versus live search, the roles debounce, filters, sorting, page reset, focus and browser history. Leave dialog and picker searches with their controls. In “Search follows the active page”, submit People search with a filter, try live search, navigate back and to a page without search. Check order, results, restored values, no stale field or duplicate title and narrow-screen usability.

3. **One controlled pager for all tables.** Use shadcn base Pagination with a labeled size selector, Previous, Next, numbered links or buttons, current page semantics and a bounded number window. Keep controls visible and correctly disabled for zero or one page. Reset to page one on size or filter changes, clamp after removals and preserve sort, links and row actions. Keep existing URL-owned pages and store size alongside them for audit and roles. Never slice an already paged response a second time.

   - “People fills the available height” also changes size and visits numbered, previous and next pages. Check distinct sorted rows, boundaries and search reset. Apply the same client rules to Jobs, Conversations and Archives. Preserve partial People results with retry and archive focus restoration after deletion.
   - “Roster reaches every employee” adapts the existing test that expects 100 employee links at once. Keep its two 100-record requests and verify all identities across visible pages, status, workplace and the last employee link. “Independent table controls” checks channel account links, invitations and grants with separate page state, and the inline Chat table. Chat preview supplies initial data synchronously. Keep its empty message and avoid manufacturing a loading delay.
   - “Server pages keep their context” exercises roles and the MCP eligible employee picker. Use returned totals, include size in requests and cache keys, preserve selections across pages and retain the attachment limit. Keep built-in roles independent. Check resizing from a later page and a search with no matches.
   - “Audit sizes cross a server boundary” covers Activity and employee Audit. Both use sendAuditPage in browser-activity.ts, which returns 50 events and hasNext without a total. Offer 10, 25 and 50 with 10 as default. For display page p and size s, request block floor((p − 1) × s / 50) + 1 and take s rows from offset ((p − 1) × s) modulo 50. Show known page numbers and the next reachable page when hasNext is true. Never claim an unknown last page. Preserve page or auditPage and size through reload, existing access checks, offline disabling and previous-page recovery on an empty deep link. Use the existing 101-event fixture to check ordering and no skips or repeats at the boundary.

4. **Loading and empty results stay distinct.** Reuse PageState and Skeleton with a visible loading label in a busy region until the initial read settles. Keep existing rows during background refresh. Show a specific empty message only after successful completion, distinguishing no records from no matches. Keep errors, offline, restricted access and retry separate. This includes the access route’s text-only pending branch and the picker’s loading cell. Extend the existing delayed People and custom roles checks in console-loading with the frame and settled states. Use the same request-gating pattern for distinct access, picker and audit branches in their owning cases. No fixed sleeps.

5. **Nested pages keep their place.** Use shadcn base Breadcrumb and Spinner. Resolve parents from real router destinations for employee, person, channel account, conversation, job and chat details, plus the direct new-employee route. Represent Settings and Runtime group paths without inventing links to missing index pages. Keep dialog titles and tab semantics. Render the parent and a labeled pending current item before detail data arrives, then the actual title. Avoid stale names on navigation or failure. Use Spinner for compact pending indicators including ConnectionState’s LoaderCircle. In “Breadcrumbs survive delayed detail reads”, gate a cold detail request, verify the pending trail, spinner and resolved name, then follow the parent without reloading. Check a grouped route and a missing record too.

6. **State stays with each caller.** Share presentation and extract common sizing, paging and search logic. Keep query, selection and navigation state in routes, feature owners or their hooks. Use controlled props and callbacks for reusable views. “Independent table controls” proves changing one table leaves its sibling unchanged. Review imports and the diff for duplicate logic. RootLayout already separates OnboardingLayout from AppShell. Keep onboarding routes, fields, styles and visual baselines untouched. Retain the existing onboarding-to-Console browser coverage.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Keep the current page visible | The top bar shows one title and provider search where relevant. Nested pages keep their trail while loading. Small loaders use Spinner. | 2, 5, 6 | apps/web/src/app/app-shell.tsx, apps/web/src/features/operations/routes/providers-route.tsx, apps/web/src/ui/compositions/page-header.tsx, apps/web/src/ui/primitives/breadcrumb.tsx, apps/web/src/ui/primitives/spinner.tsx, apps/web/src/ui/compositions/connection-state.tsx, apps/web/src/features/agents/detail/agent-detail-header.tsx, apps/web/src/features/channel-accounts/routes/channel-account-detail-route.tsx, apps/web/src/styles.css, apps/core/test/e2e/console-page-width.postgres.e2e.test.ts, apps/core/test/e2e/console-shell.postgres.e2e.test.ts | apps/core/test/e2e/console-page-width.postgres.e2e.test.ts — banner titles and existing width matrix, apps/core/test/e2e/console-shell.postgres.e2e.test.ts — Breadcrumbs survive delayed detail reads and provider search clears on exit |  | yes |  |
| T2 | Browse full-height directories | People, Jobs, Conversations and Archives fill the available space. Their rows scroll and page consistently. Loading and empty results keep the same frame. | 1, 3, 4 | apps/web/src/ui/primitives/pagination.tsx, apps/web/src/ui/compositions/table-frame.tsx, apps/web/src/ui/compositions/table-pager.tsx, apps/web/src/ui/compositions/use-table-page.ts, apps/web/src/ui/compositions/data-table.tsx, apps/web/src/features/people/routes/people-route.tsx, apps/web/src/features/operations/routes/conversations-route.tsx, apps/web/src/features/runtime/routes/jobs-route.tsx, apps/web/src/features/archives/archives-route.tsx, apps/core/test/e2e/console-tables.postgres.e2e.test.ts, apps/core/test/e2e/console-loading.postgres.e2e.test.ts | apps/core/test/e2e/console-tables.postgres.e2e.test.ts — People fills the available height and directory route checks, apps/core/test/e2e/console-loading.postgres.e2e.test.ts — delayed People and settled empty results |  | yes |  |
| T3 | Browse local records independently | Roster, channel accounts, both access tables and Chat tables share the same controls. Each keeps its own page. Pending reads and empty lists stay distinct. | 1, 3, 4 | apps/web/src/features/agents/routes/agents-route.tsx, apps/web/src/features/channel-accounts/routes/channel-accounts-route.tsx, apps/web/src/features/auth/authentication-access-route.tsx, apps/web/src/features/auth/console-access-panel.tsx, apps/web/src/features/chat/components/content-interaction-renderer.tsx, apps/core/test/e2e/console-roster.postgres.e2e.test.ts, apps/core/test/e2e/console-local-tables.postgres.e2e.test.ts | apps/core/test/e2e/console-roster.postgres.e2e.test.ts — Roster reaches every employee, apps/core/test/e2e/console-local-tables.postgres.e2e.test.ts — Independent table controls | T2 | yes |  |
| T4 | Page through roles and eligible employees | Custom roles and the employee picker resize and page through server results. Search and selection survive paging. Loading and empty results are clear. | 1, 3, 4 | apps/web/src/features/agents/routes/role-library-route.tsx, apps/web/src/features/agents/components/roles-library.tsx, apps/web/src/features/agents/components/custom-roles-table.tsx, apps/web/src/features/operations/routes/mcp-eligible-agents-picker.tsx, apps/core/test/e2e/console-loading.postgres.e2e.test.ts, apps/core/test/e2e/console-mcp-attachments.postgres.e2e.test.ts, `apps/web/src/features/agents/agents-search.ts` | apps/core/test/e2e/console-loading.postgres.e2e.test.ts — delayed custom roles and server paging, apps/core/test/e2e/console-mcp-attachments.postgres.e2e.test.ts — Server pages keep their context | T2 | yes |  |
| T5 | Read activity in smaller pages | Activity and employee Audit show the same scrollable event table. Changing page size keeps events in order. Pending and empty pages remain navigable where possible. | 1, 3, 4 | apps/web/src/features/runtime/components/runtime-event-table.tsx, apps/web/src/features/runtime/components/audit-pagination.ts, apps/web/src/features/runtime/routes/activity-route.tsx, apps/web/src/features/runtime/runtime-search.ts, apps/web/src/features/agents/detail/tabs/agent-audit-tab.tsx, apps/web/src/features/agents/routes/agent-detail-route.tsx, apps/web/src/features/agents/agents-search.ts, apps/core/test/e2e/console-employee-tabs.postgres.e2e.test.ts, apps/core/test/e2e/console-activity.postgres.e2e.test.ts | apps/core/test/e2e/console-employee-tabs.postgres.e2e.test.ts — Audit sizes cross a server boundary, apps/core/test/e2e/console-activity.postgres.e2e.test.ts — Activity size, pending and empty recovery | T2, T4 | yes |  |
| T6 | Search the page from the top bar | The active page’s search appears beside the theme switch. Filters and history still work. Pages without search clear the field. | 2, 6 | apps/web/src/ui/compositions/console-search.tsx, apps/web/src/features/people/routes/people-route.tsx, apps/web/src/features/operations/routes/conversations-route.tsx, apps/web/src/features/runtime/routes/jobs-route.tsx, apps/web/src/features/chat/routes/chat-route.tsx, apps/web/src/features/operations/routes/mcp-servers-route.tsx, apps/web/src/features/operations/routes/skills-route.tsx, apps/web/src/features/agents/components/roles-library.tsx, apps/core/test/e2e/console-search.postgres.e2e.test.ts | apps/core/test/e2e/console-search.postgres.e2e.test.ts — Search follows the active page and checks all eight placements | T1, T4 | yes |  |

New moving parts: Console title and search slots (2, 5, 6), shared table frame, pager and paging helpers (1, 3, 4, 6), local shadcn base Pagination (3), Breadcrumb and Spinner (5). No new package, service or storage.

## Notes

Ruling: extend AppShell, PageHeader, DataTable and PageState - the existing router, TanStack Table, shadcn setup and table tokens already cover most of the work. Keep specialized cells and actions. No new data service or global state store is needed.

Ruling: start T1 and T2 independently - neither touches the other’s files. T1 owns shell styles and exports ConsoleTitle and ConsoleSearchSlot for route content. Wire the title through PageHeader and exercise both slots across navigation in the shell test using Model providers as the first search caller. T2 owns TableFrame, TablePager and useTablePage. Pin page, pageSize, size choices, total or hasNext, disabled state and change callbacks in the first implementation. Prove the contract through People. Keep table sizing styles local to the frame. T3–T5 consume these exports. T6 waits for T1 and T4, which also brings in T2. It changes only search placement and wiring in the shared route files. T2 and T4 extend separate cases in console-loading in that order.

Ruling: use local size state for complete client lists and keep the existing router page callbacks - these lists already hold every row. Server-backed roles retain URL size, the dialog keeps local size and audit adds optional validated size to its two route schemas so a reloaded page identifies the same events. The fixed 50-event API supports smaller divisors without changing storage or fetching the entire event history.

Ruling: keep all six parts outside the active onboarding search work - compared production, test and baseline paths before assigning tasks. No part edits search-field.tsx, onboarding steps, workspace baselines or coordinator guides. Use the existing onboarding-console-reminder.postgres.e2e.test.ts as regression coverage without editing it.

Ruling: group by how the screens get their rows - estimates below count distinct hand-edited production files per part. T1, T2 and T6 include small caller edits alongside shared code. Splitting those further would separate the reusable controls from their first use or repeat the same search change.

| Part | Production files | Estimated changed lines | New test lines included |
|---|---|---|---|
| T1 | 9 | 380 | 95 |
| T2 | 9 | 430 | 110 |
| T3 | 5 | 350 | 125 |
| T4 | 4 | 310 | 85 |
| T5 | 7 | 320 | 95 |
| T6 | 8 | 330 | 80 |

Use the signed-in Console Playwright harness with Postgres and reuse existing seeded cases and request gates. Keep the browser tests in the nightly suite. Leave required change tests to pull request CI. Review the existing phone navigation, People, Skills and MCP browse checks alongside the named cases. No live channel checks are needed.
- Owner decisions, 16 December 2026: (a) table height - each table fills the page down to the bottom of the window but is never shorter than ten rows; extra rows scroll inside the table. (b) pagination and internal scroll together - default page size 10; larger page sizes (25, 50) scroll inside the table.
- Ruling: the repo uses shadcn's Radix style (`apps/web/components.json` "radix-nova"), so add the Radix versions of Pagination, Breadcrumb and Spinner with the shadcn CLI - they look the same as the base docs the owner linked.
- Ruling: Activity and employee Audit need no server change - the API returns blocks of 50 with has-next and no total; page sizes 10, 25 and 50 divide 50, so each page maps to one block and an offset, and page numbers show the known pages plus the next one.
- Ruling: every table defaults to 10 rows per page with sizes 10, 25 and 50, including Custom roles (agentListSearchSchema in agents-search.ts changes from 25/50/100 default 25, and roles-library.tsx's size options follow) and Activity/employee Audit - this is the owner's decision; servers already accept 1-100 (cold read round 1).
- Ruling: T4 owns agents-search.ts first for the roles size schema; T5 waits on T4 and then adds the employee Audit fields to the same file (cold read round 1).
