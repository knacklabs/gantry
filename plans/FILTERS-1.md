# Every page puts its filter dropdowns at the top right, beside the page's other action

2 parts · Risks: none · New moving parts: none

## What changes for you

- On the Models, Jobs, People, Chat, Tools, Model providers, Diagnostics, Memory and Waiting on you pages, the filter dropdowns leave the page body and sit in the header's action area, to the left of any existing button, using the compact style the Conversations fix adds.
- The dropdowns show no visible label. Each keeps its current name for screen readers and tests, and its chosen value stays visible in the dropdown.
- The table or list below moves up and fills the height the dropdowns used to take, so the page does not need to scroll where a table fills the screen.
- On a phone the dropdowns and the button wrap onto the next line without overflowing.

Design: none (reuses the compact SelectField from the Conversations fix; no new design)

## Why

Only Conversations will have its filter at the top right, and every other page keeps its filter in a different place, with different widths and spacing, so the owner sees an inconsistent console.

## Done when

1. **On each of those pages, every filter dropdown sits at the top right, left of the page's button, with no visible label, and each keeps its current accessible name.**

## Risks

Risks: none

## For the builders

### Done-when details

**What is there today (checked in the code).** Every page below builds its filter with `SelectField` from `apps/web/src/ui/compositions/select-field.tsx`. Each is wrapped in its own width `div`, in the page body or in a `Panel` action. `PageHeader` (`apps/web/src/ui/compositions/page-header.tsx:80-104`) already renders an `action` node at the right of a wrapping header row.

| Page | Filter today | Header action today |
|---|---|---|
| Tools | `operations/routes/mcp-servers-route.tsx:95` Status, in `div.sm:max-w-48` under the search | Connect MCP server button (administrators only) |
| Models | `runtime/routes/models-route.tsx:134` Provider, in `ModelTable`, under the search | none |
| Jobs | `runtime/routes/jobs-route.tsx:94` Status, under the search | none |
| People | `people/routes/people-route.tsx:172` Role and `:180` Channel provider, in a two-column grid under the search | none |
| Chat | `chat/routes/chat-route.tsx:66` Status and `:74` AI employee, through `FilterSelect` (`:126`, `SelectField` at `:138`) | New chat button |
| Model providers | `operations/routes/providers-route.tsx:47` Status, already in the header but with a visible label | none |
| Diagnostics | `operations/routes/diagnostics-route.tsx:132` Status, inside the Readiness checks `Panel` action | Refresh button |
| Memory | `chat/routes/memory-route.tsx:67` Kind, inside the shared memories `Panel` action | none |
| Waiting on you | `operations/routes/interactions-route.tsx:207` Show, under the search, shown only when the person sees stuck items | an "N waiting" badge |

- **Compact size comes from the Conversations fix.** The fix `fix/the-status-dropdown-in-the-page-body-pus` adds `size="compact"` to `SelectField` (`w-44 shrink-0`, label visually hidden with `sr-only`, the label still names the trigger) and a header e2e case in `console-tables.postgres.e2e.test.ts`. This story starts after that fix merges and edits neither `select-field.tsx` nor `conversations-route.tsx`.
- **Tables already fill the freed height.** `TableFrame` (`ui/compositions/table-frame.tsx`) sets the table height from its own top position and re-measures when anything above it changes size. Models, Jobs, People and Waiting on you render through it, so removing the body-level dropdown row needs no table change. Tools is a card grid, and Chat, Model providers, Diagnostics and Memory are lists, so only the four table pages are checked for page scroll.
- **Header and filter are in different components on three pages.**
  - Models: `ModelsRoute` renders the header, but `ModelCatalog` loads the data and builds the provider list.
  - Memory: `MemoryRoute` renders the header, but `SharedMemories` loads the data and decides if memory is on.
  - Diagnostics: the select is shown only once the checks have loaded.
  - On these pages, move the `useQuery` call up into the route component, which shares the same cache entry and so makes no extra request. Show the dropdown in the header only when the data is loaded and (for Models and Memory) when the old code showed it. While the page loads, errors or is off, the header shows only its button, as it does today.

1. **Every filter sits at the top right, left of the page's button, label hidden, name kept.**
   - **Shared header group (T1).** A small `PageHeaderActions` in `page-header.tsx`: `div.flex.min-w-0.flex-wrap.items-center.justify-end.gap-2`, which takes the page's dropdowns first and its button last. On a phone it takes the full row and wraps.
     - The compact dropdowns are `w-44`, so two dropdowns fit beside a button at desktop width and wrap in turn at 375px. No other width class is needed on the page.
     - Every page below passes its dropdowns and button through it. No page keeps its own flex wrapper.
   - **Page changes.** For each page, pass `size="compact"`, remove the old wrapper `div` and the old body row, and put the dropdown in `PageHeader action`. The labels, option text, search keys and URL values do not change.
     - Tools: the dropdown goes left of Connect MCP server. A non-administrator sees the dropdown alone.
     - Models: Provider alone.
     - Jobs: Status alone.
     - People: Role, then Channel provider. The old `max-md:[&_[role=combobox]]:min-h-11` rule moves onto the dropdowns so the phone touch height stays 44px.
     - Chat: Status, then AI employee, then New chat. `FilterSelect` passes `size="compact"`.
     - Model providers: drop the `sm:w-48` wrapper and the visible label. The header action stays a single dropdown.
     - Diagnostics: the dropdown goes left of Refresh. The Readiness checks `Panel` loses its action.
     - Memory: Kind alone. The shared memories `Panel` loses its action.
     - Waiting on you: Show goes left of the "N waiting" badge, and only where `seesStuck` is true today.
   - **Existing tests that find a filter by its name must keep passing, unchanged.** The names are the same, so they need no edit:
     - `console-mcp-browse.postgres.e2e.test.ts:127` (Status on Tools);
     - `console-search.postgres.e2e.test.ts:53` (Role on People);
     - `console-people.postgres.e2e.test.ts:482` (Channel provider);
     - `console-tables.postgres.e2e.test.ts:315` and `:335` (Provider on Models);
     - `console-waiting-on-you.postgres.e2e.test.ts:129` (Show);
     - `console-data.postgres.e2e.test.ts:491` (Kind on Memory).
   - **Proof (T1 and T2).** One new end-to-end test file, `apps/core/test/e2e/console-filter-placement.postgres.e2e.test.ts`, with the test "puts every page's filter dropdowns at the top right beside its button, without a visible label, and keeps the page from scrolling where a table fills the screen". It uses `withSignedInConsole` and `seedHistoryAccount` from `apps/core/test/harness/signed-in-console.ts`. T1 creates the file with a helper and the T1 pages. T2 adds its pages to the same list.
     - At 1440x900, for each page, it opens the page and reads the bounding boxes of the dropdowns (by role `combobox` and name), the page's button (by role `button` and name) and the page's own header.
       - **The page header is the `header` inside `main`** (`page.locator('main header')`, the element `PageHeader` renders at `page-header.tsx:93`). It is not the `role=banner` element: the only banner is the shell top bar (`app-shell.tsx:184`), which holds only the page title and the search field. `ConsoleSearch` and `ConsoleSearchSlot` portal the search into that top bar, so the search never sits in the page body.
       - Each dropdown is inside that `main header` (`main header` contains it), so a dropdown left in the body fails.
       - Each dropdown's right edge is at or before the button's left edge, and within 24px of it (or of the next dropdown). Each dropdown has the same height and top as the button, within 2px.
       - On pages with no button (Models, Jobs, People, Memory), the last dropdown's right edge is within 2px of the `main header` right edge. On Waiting on you, the badge is the right neighbour.
       - Each dropdown's bottom is above the first body content: the table `region` top on the table pages (Models, Jobs, People, Waiting on you), and the first `Panel` or the card grid or list top on Tools, Chat, Model providers, Diagnostics and Memory. This mirrors the Conversations fix test, which compares the dropdown bottom with the table `region` top.
       - The old visible label is hidden: `label` with the dropdown's text has height at most 1px, and `getByRole('combobox', { name })` still finds it for the names Status, Provider, Role, Channel provider, AI employee, Kind and Show.
     - For Models, Jobs, People and Waiting on you, `document.documentElement.scrollHeight - clientHeight` is 0 at 1440x900. The table `region` bottom plus the pager height is within 36px of 900, the same check as the Conversations header test, so the freed height is used.
     - At 375x812, for every page, `document.documentElement.scrollWidth <= 375`. Every dropdown and the page button are fully inside the viewport (left at least 0, right at most 375). The dropdowns and the button are on one or more rows that each fit, with no control overlapping another (compare boxes).
     - **Seed.**
       - One shared memory (as in `console-data.postgres.e2e.test.ts` around line 440) so Memory shows its list.
       - **Waiting on you needs rows, or it shows only the "Nothing is waiting on you" state with no table** (`interactions-route.tsx:143-147` and `:224`), and the fill check would have nothing to measure. Save an employee (`runtime.repositories.agents.saveAgent`, as `console-waiting-on-you.postgres.e2e.test.ts` does near line 28) and record two attention items with `new OwnerAttentionService(() => runtime.repositories)` and `attention.record`, copying the `credential_missing` model item and the `internal_error` item from that test (lines 44 and 53). Wait for the `Waiting on you` list items before measuring. Two rows are enough: `TableFrame` sets the region height from the viewport, not from the row count. The signed-in administrator sees Show because stuck items are visible to them, and Tools shows the Connect button.
       - Chat runs on its sample data, as in `console-page-width.postgres.e2e.test.ts`.
     - Paths: `/ui/mcp-servers`, `/ui/runtime/models`, `/ui/jobs`, `/ui/people`, `/ui/chat`, `/ui/providers`, `/ui/diagnostics`, `/ui/memory`, `/ui/interactions`.
   - Edge cases the builder checks by hand: a long option label such as a long provider name does not widen the dropdown (it stays `w-44` and truncates); dark mode and keyboard focus on the dropdown are unchanged from Conversations.
   - Run unslop and simplify on the changed routes, as the console design rule asks. Change nothing beyond the dropdown and its wrapper.

## Tasks

**T1 is done when**

- Tools, Models, Jobs, People and Waiting on you show their dropdowns at the top right, left of the button or badge, with no visible label and the same names.
- On Models, Jobs, People and Waiting on you the page does not scroll at 1440x900, and at 375px nothing overflows.

**T2 is done when**

- Chat, Model providers, Diagnostics and Memory show their dropdowns at the top right, left of the button, with no visible label and the same names, and nothing overflows at 375px.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Header filters on the table pages | `PageHeaderActions` in the shared header file. Tools, Models, Jobs, People and Waiting on you move their dropdowns into the header group using the compact size. The Models query moves up into `ModelsRoute`. The new e2e file with the placement helper and the five pages, the scroll check and the phone check. About 140 production lines and 140 test lines. | 1 | `apps/web/src/ui/compositions/page-header.tsx`, `apps/web/src/features/operations/routes/mcp-servers-route.tsx`, `apps/web/src/features/runtime/routes/models-route.tsx`, `apps/web/src/features/runtime/routes/jobs-route.tsx`, `apps/web/src/features/people/routes/people-route.tsx`, `apps/web/src/features/operations/routes/interactions-route.tsx` | `apps/core/test/e2e/console-filter-placement.postgres.e2e.test.ts` | | yes | |
| T2 | Header filters on the list pages | Chat, Model providers, Diagnostics and Memory move their dropdowns into the header group using `PageHeaderActions` from T1. The Memory query moves up into `MemoryRoute`. The four pages are added to the same e2e file. About 100 production lines and 80 test lines. | 1 | `apps/web/src/features/chat/routes/chat-route.tsx`, `apps/web/src/features/chat/routes/memory-route.tsx`, `apps/web/src/features/operations/routes/providers-route.tsx`, `apps/web/src/features/operations/routes/diagnostics-route.tsx` | `apps/core/test/e2e/console-filter-placement.postgres.e2e.test.ts` | T1 | yes | |

New moving parts: none

## Notes

- **Order.** T1 → T2. T1 pins `PageHeaderActions` and the e2e file, and T2 uses both, so T2 waits for T1. The two parts share no production file.
- **Start after other work.**
  - Start after the Conversations fix merges. It adds `size="compact"` to `SelectField`, and this story needs it.
  - Start after ATTN-2/T1. This story edits only `mcp-servers-route.tsx` on the Tools page, and ATTN-2/T1 changes the connect dialog and `console-mcp-browse.postgres.e2e.test.ts`. The two share only that test file, and this story does not change it. The owner asked for this order to avoid a merge clash.
  - Start after CONV-LIST-1/T1. It also changes `people-route.tsx`.
- **Proof.** End-to-end tests run nightly. The new named test in `apps/core/test/e2e/` is the proof for review, and the existing named tests listed above must keep passing. No live Slack or Telegram checks. No packaging or build files change, so there is no smoke check.
- Ruling: one shared `PageHeaderActions` in `page-header.tsx`, not a flex wrapper on each page - the owner asked for the same place on every page, and the console rule is shared components, not copies. T1 owns it, and T2 uses it.
- Ruling: a page with a table gets no table change - `TableFrame` already measures from its own top position and re-measures when the header changes, so the freed height is used without code.
- Ruling: dropdowns that need loaded data (Models, Diagnostics, Memory) show in the header only once the data is there - their options come from that data, and the old code showed them in the same cases. The header button stays where it is, so the header does not jump.
- Ruling: Waiting on you keeps its rule of showing the dropdown only to people who see stuck items - the owner asked only to move it, and the badge stays its right neighbour.
- Ruling: Tools is checked for placement but not for page scroll - it is a card grid, not a table, and the owner's words are "where a table fills the screen".
- Cold read round 1, finding 1 (placement anchors): Disposition: keep - answered in the plan, Done-when details item 1, Proof: the check is anchored to `main header` and the table region or first panel, not `role=banner` or the search field.
- Cold read round 1, finding 2 (Waiting on you seed empty): Disposition: keep - answered in the plan, Done-when details item 1, Proof, Seed: two attention items are recorded so the table exists.
- Ruling: no edit to the existing named tests - the accessible names do not change, so a clean pass of those tests is part of the proof.
