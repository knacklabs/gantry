# V2 Console redesign

14 parts · Risks: a new diagram library, older Console views removed from the menu and pages · New moving parts: the workflow diagram library

## What changes for you

The Console an administrator reaches after onboarding takes on the redesigned V2 look the owner chose:

- a new menu in four groups (Today, Employees, Workspace, Runtime) with a collapsible sidebar and a full-screen button
- a Roster that lists every AI employee, where it works and whether it is on shift
- an AI employee page with a diagram of what work comes in and what the employee can reach, and tabs for its conversations, jobs, access, audit history, approvers, usage and settings, including editing its persona and working instructions
- Skills and MCP server pages shown as cards, with details in a pop-up and the option to attach AI employees while installing or connecting
- a People page built from the real directory of recorded people

Chat, memory, channel accounts, capacity, activity and workflow pages leave the menu but still open from their links. The onboarding reminder and the phone layout stay. Onboarding itself does not change.

Design: docs/design/CONSOLE-1/ (28367e23b5ef99fb0910e7b24b227557aef20a9e)

## Why

Onboarding already uses the V2 look, so the Console an administrator lands in next looks like a different product. The owner reviewed the redesigned Console on the earlier onboarding branch and chose it as the Console's design (decision 2028, confirmed spec). This story rebuilds it on current main in small, separately reviewed parts.

## Done when

1. **The Console's menu, header and sidebar have the new look, every page that leaves the menu still opens from its link, and the phone layout and onboarding reminder still work.**
2. **The Roster lists every AI employee with where it works and its status, and opens that employee's page.**
3. **An AI employee's page shows a diagram of what comes in and what it can reach, and clicking a part of the diagram opens the matching tab.**
4. **An AI employee's page has its Jobs, Audit, Approvals and Settings tabs, and an administrator can edit its persona and working instructions without silently overwriting someone else's newer save.**
5. **The Skills and MCP server pages show cards with details in a pop-up, and installing a skill or connecting a server can attach AI employees in the same flow.**
6. **The People page lists every recorded person, however many there are, and a person's page shows their identities.**
7. **Onboarding looks and works exactly as it did before.**

## Risks

- **A new web library** for the workflow diagram (`@xyflow/react`), as the approved design requires.
- **Older Console views go away.** The Roster drops the combined people-and-employees list, its filters and the role library button. The People pages drop the preview invitation and merge screens. Chat, memory, channel accounts, capacity, activity and workflow pages leave the menu but keep their routes. No data is deleted and there is no database migration.
- **Each page's look is approved by the owner** against the reference in its pull request before it merges. Automated tests prove behaviour, not looks.

## For the builders

Governing documents, all on main:

- the spec: `docs/specs/console-v2-redesign.md`
- the decision: `docs/decisions/2028-console-v2-redesign.md`

**The reference** is `origin/feat/onboarding-ui-v2` at `286902ecc`. Read it with `git show 286902ecc:<path>`; never merge, cherry-pick or copy files wholesale. The commits per area:

| Area | Reference commits |
|---|---|
| Shell | `d869f9138`, `85b88a05d` |
| Roster | `85b88a05d`, `f799a33c8` |
| Employee detail and map | `42c53e205` |
| Audit paging | `f1caa8fe5` (the audit part only) |
| Profile editors | `70e4cdeb3`, `286902ecc` (the persona editor only) |
| Skills | `02c4471ee`, `f799a33c8` |
| MCP servers | `b80cc96fd` (web files only) |
| People | `31c7d8747` |

**What must not come over from the reference:**

- **No migrations, and nothing from `342eea5c3`** except the employee detail data the spec names. That commit's Slack reconnect replay, ingress cursors and roughly 40,000 lines of snapshots belong to separate work.
- **No web unit tests.** The owner keeps only the three onboarding web tests. The reference's `workflow-map-*.test.ts`, `skills-route.test.ts`, `people-queries.test.ts`, `agent-detail-route.test.ts`, `app-navigation.test.ts`, `app-shell.test.ts` and `brand-assets.test.ts` are not ported. Proof is in `apps/core/test/e2e/*.postgres.e2e.test.ts`.
- **Nothing main already has.** Main already has the error recovery screen, Sonner (use it directly, with no `toast.ts` re-export), and the fonts.
- **No second token set.** Reuse the V2 colour, type and font tokens main already ships in `apps/web/src/styles.css` and `apps/web/src/features/onboarding/onboarding.css`. Port only the reference's shell and composition rules, not its 596-line `styles.css` wholesale. No root typography change that alters onboarding.
- **No `cmdk`, `command.tsx`, `popover.tsx` or `multi-select.tsx`.** These pages don't use them.
- **No MCP capability grant.** That is its own fix.
- **No "Tablet or desktop required" screen,** and keep `ConsoleOnboardingReminder` mounted.
- **No backend change outside B1 and B2.**

Write plain, standard code: no clever abstractions, no facade that only forwards calls, no duplicated fetch helpers.

### Done-when details

1. Navigation groups, labels, order, the collapse toggle (232px to 58px with tooltips), the full-screen toggle, the 52px header, screen-reader-only connection state, and the V2 page header, panel, route tab and data table styling all follow the spec.
   - Routes that leave the menu (chat, memory, channel accounts, runtime memory, capacity, activity, workflows, external systems) still render at their URLs.
   - Below 768px the existing phone menu works.
   - Tests:
     - new `apps/core/test/e2e/console-shell.postgres.e2e.test.ts`: desktop navigation, collapse, full screen, and each removed-from-menu route opening by URL
     - the existing `apps/core/test/e2e/phone-console-navigation.postgres.e2e.test.ts`, updated for the new menu
     - `apps/core/test/e2e/onboarding-console-reminder.postgres.e2e.test.ts`, which stays green unchanged
2. The Roster has no page controls, so it requests every page of `/ui/api/agents` at the server's largest page size until `hasNext` is false. It lists employees only, with the spec's columns, states and copy. The Employee link opens `/agents/:id?tab=overview`.
   - Test: new `apps/core/test/e2e/console-roster.postgres.e2e.test.ts` seeds more AI employees than one server page holds and opens an employee from beyond the first page.
3. The map reads B1's workflow-map endpoint. Columns, node kinds, placeholders, edges and node-to-tab targets follow the spec.
   - Nodes cannot be dragged, selected or connected.
   - Zoom is 0.45–1.25.
   - The full-screen view closes on Esc.
   - Each node is reachable by keyboard and opens its tab on Enter. Focus lands on the destination tab.
   - Test: new `apps/core/test/e2e/console-employee-map.postgres.e2e.test.ts`
     - seeds one employee with a conversation, a job, a skill, an MCP server and an approver, and a second employee with no relationships
     - sees every node kind, and every placeholder on the second employee
     - clicks one node per target tab, and opens another from the keyboard
     - asserts a node does not move when dragged, Esc closes full screen, and focus lands on the destination tab
4. Tabs, in order: Overview, Conversations, Jobs, Access, Audit, Approvals, Usage, Settings.
   - **Jobs** is read-only from the map data.
   - **Audit** pages at 50 per page through B1's page parameter, newest first. This is a separate audit read; the ascending, after-id runtime event reads that subscriptions and job actions use are unchanged.
   - **Approvals** shows approver names or "No approver assigned".
   - **Settings** holds role, the two profile editors, Version history (moved from the header), then the existing settings with Enable and Disable.
   - **Profile editors:**
     - Each editor pins the version it loaded when editing started.
     - A background refetch never changes that pinned version; only the explicit reload adopts a newer one.
     - Saving against a stale version returns 409 and shows "This profile changed elsewhere".
     - The browser write route rejects a missing or malformed `expectedVersion` with 400 before writing anything. It never falls back to an unchecked write.
   - Tests:
     - B2's Postgres integration test proves the stale-version 409 and the missing-version 400.
     - new `apps/core/test/e2e/console-employee-tabs.postgres.e2e.test.ts` (W3) walks the tabs, opens Jobs from a link, and pages the audit.
     - new `apps/core/test/e2e/console-employee-profiles.postgres.e2e.test.ts` (W4) saves the persona and the working instructions independently, checking each editor reads and writes only its own file, and proves the conflict after a background refetch.
5. **Skills:**
   - card grid and search
   - a details dialog with tabs Overview, Files, Actions and AI employees, with the selected skill and tab in the URL
   - the two-step install: ZIP only, 5 MB, name-clash warning, then optional attach

   **MCP:**
   - card grid, search and status filter
   - a details dialog with tabs Overview and AI employees, keeping validate, replace, disable, reconnect, attach and detach, with the selected server and tab in the URL
   - the two-step connect and the shared eligible-employee picker

   **Attach failure after a successful install or connect:**
   - The skill or server stays installed or connected, and stays visible.
   - After any attach failure, the step re-reads the resource's attachments from the server, keeping main's existing reconciliation, and shows the confirmed state.
   - It then offers Retry for the employees that are not attached.
   - Retrying attaches without installing or connecting again.
   - Closing the step leaves whatever attachments the server confirmed.

   - Tests:
     - `console-skills-browse.postgres.e2e.test.ts` (W6): search, open details from the URL, each tab
     - `console-skills-install.postgres.e2e.test.ts` (W7): install and attach in one flow; a forced attach failure, then Retry, with exactly one installed skill
     - `console-mcp-browse.postgres.e2e.test.ts` (W8): search and filter, then reopen a server's dialog and tab from the URL, validate, replace, disable and reconnect
     - `console-mcp-attachments.postgres.e2e.test.ts` (W9): attach through the picker, see Attached, Eligible and Unavailable states, and detach an attached employee
     - `console-mcp-connect.postgres.e2e.test.ts` (W10): connect and attach in one flow; a forced attach failure, then Retry, with exactly one connected server
   - Each failure test covers two cases, by intercepting the browser's attach request; the server is not changed for them:
     - a refusal before dispatch
     - a response lost after the server committed the attachment, which the step must show as attached
6. The People list follows `nextCursor` until it is empty.
   - If a cursor repeats, it stops and keeps the people already loaded.
   - It then shows "The directory could not be fully loaded" with Retry, and never shows the "X of Y" count as complete.
   - The list and person page follow the spec.
   - Tests:
     - new `apps/core/test/e2e/console-people.postgres.e2e.test.ts` (W11) seeds more people than one directory page holds, sees the last one, and opens a person.
     - In the same suite, an intercepted response with a repeated cursor shows the incomplete-directory alert and Retry, and doesn't loop.
   - W12 removes `people-preview.ts`, `invite-person-form.tsx`, `merge-person-preview.tsx` and the preview search schema once nothing imports them. The proof is the build and the People suite staying green.
7. No file under `apps/web/src/features/onboarding/**`, `apps/web/visual-baselines/**` or `apps/web/public/onboarding/**` changes.
   - Tests: the onboarding end-to-end suites and the three onboarding web tests stay green unchanged.

### Shared seams and wiring

- **The backend runs first, in two parts.** No web task edits `apps/core/**` except its own end-to-end file.
  - **B1** adds:
    - `GET /ui/api/agents/:id/workflow-map`, built in an application service with no direct repository imports in the route
    - a `page` parameter on `/ui/api/agents/:id/audit`: 50 per page, newest first by event time then id, returning `page`, `pageSize` and `hasNext`. This is an explicit, separate newest-first read with an offset. `listRuntimeEvents`' default ascending, after-id order stays unchanged, and B1's test proves ordinary cursor reads still return successive batches.
  - **B2** adds:
    - `GET` and `PUT /ui/api/agents/:id/persona` and `/instructions`, with body `{content, expectedVersion}`, through the existing agent profile service: 409 on a stale version, 400 on a missing or malformed one
    - a `cursor` parameter and `nextCursor` on `/ui/api/people`
  - Both use the existing browser session, same-site and administrator checks.
  - Browser agent routes have no OpenAPI entries on main today, so follow that pattern.
- **W1 owns the shell and shared compositions.** These are `app-navigation.tsx`, `app-shell.tsx`, `ui/compositions/**`, the shared primitives it restyles, and the shell rules in `styles.css`. Later web tasks don't edit them.
- **Agent query files:**
  - The Roster query lives in its own file, `apps/web/src/features/agents/roster-queries.ts`, owned by W2.
  - `agents-queries.ts` and `agents-search.ts` belong to W3, which adds:
    - the `jobs` tab value
    - the detail and audit-page queries
    - the workflow-map query and its response types, because the Jobs tab reads them
  - W4 adds the profile queries to `agents-queries.ts`, after W3.
  - W5 adds no query; it consumes W3's map query.
  - W3 leaves one mount point for the map in the detail route, and W5 fills it.
  - W3 builds the eight-tab list, with Settings still showing the existing settings. W4 adds `detail/tabs/agent-settings-tab.tsx` and changes only that tab's line.
- **Operations files:**
  - W6 owns `skills-route.tsx`, `apps/web/src/lib/utils.ts` and the route's wiring to the install dialog. W7 owns `skills-admin-dialogs.tsx` only.
  - **Dialog interfaces stay as on main.** The install dialog's and the MCP connect and attach dialogs' existing props stay unchanged, so the page tasks and the dialog tasks don't wait on each other. W10 uses W9's picker, which is the only dialog dependency.
  - W8, W9 and W10 own the MCP route files as their rows divide them, and W8 owns `operations-queries.ts` (including the eligible-employees query that W9 and W10 use), `operations-search.ts`, and the MCP search validator line in `apps/web/src/app/routes/operations-routes.ts`.
- **People files:** W11 and W12 own `apps/web/src/features/people/**` and the People lines in `apps/web/src/app/routes/administration-routes.ts`.
- **Prerequisite outside this story:** W8, W9 and W10 start only after the separate MCP capability-grant fix ("Attaching an MCP server never lets the AI employee run its tools") has merged. The coordinator checks main before starting them. This story does not carry that fix's changes.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing |
|---|---|---|---|---|---|---|---|
| B1 | Workflow map and audit reads | Workflow-map read model and route; audit paging | 3, 4 | `apps/core/src/application/agents/agent-workflow-map*.ts`, `apps/core/src/control/server/routes/browser-agent-observability.ts`, `apps/core/src/control/server/routes/browser-agents.ts`, `apps/core/src/adapters/storage/postgres/repositories/runtime-event-repository.postgres.ts`, `apps/core/src/domain/events/events.ts`, `apps/core/test/integration/console-agent-reads.postgres.integration.test.ts` | Map relationships from real installs, jobs, model, skill and MCP sources and approvers, and an empty employee; audit page boundaries and order; default ascending cursor reads still return successive batches; cross-site and non-admin reads refused | - | No |
| B2 | Profile and directory endpoints | Persona and instructions read and write with version checks; people cursor | 4, 6 | `apps/core/src/control/server/routes/browser-agent-profiles.ts`, its line in `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/routes/browser-people.ts` and its dispatch line, `apps/core/test/integration/console-profile-directory.postgres.integration.test.ts` | Profile save; stale version 409; missing or malformed version 400 with nothing written; people cursor continuation; cross-site and non-admin writes refused | B1 | No |
| W1 | Console shell | V2 navigation, collapsible sidebar, header with full-screen toggle, restyled compositions; phone layout and onboarding reminder kept | 1, 7 | `apps/web/src/app/app-navigation.tsx`, `apps/web/src/app/app-shell.tsx`, `apps/web/src/ui/compositions/**`, `apps/web/src/ui/primitives/button.tsx`, `dialog.tsx`, `switch.tsx`, new `copy-button.tsx`, shell rules in `apps/web/src/styles.css`, `apps/core/test/e2e/console-shell.postgres.e2e.test.ts`, `apps/core/test/e2e/phone-console-navigation.postgres.e2e.test.ts` | Item 1 end-to-end; phone navigation updated; reminder suite unchanged and green | - | Yes |
| W2 | Roster | Employees-only Roster loading every page, with the spec's columns and states; unused directory components removed | 2 | `apps/web/src/features/agents/routes/agents-route.tsx`, new `apps/web/src/features/agents/roster-queries.ts`, removing `apps/web/src/features/agents/components/agent-directory-table.tsx` and `agents-directory-toolbar.tsx` if unused, `apps/core/test/e2e/console-roster.postgres.e2e.test.ts` | Item 2 end-to-end beyond the first server page | W1 | Yes |
| W3 | Employee tabs | Header, eight tabs, Jobs tab, paged Audit, named Approvals; the map query and the map mount point | 4 | `apps/web/src/features/agents/routes/agent-detail-route.tsx`, `apps/web/src/features/agents/detail/**` (except `workflow-map/**` and `tabs/agent-settings-tab.tsx`), `apps/web/src/features/agents/agents-queries.ts`, `apps/web/src/features/agents/agents-search.ts`, `apps/core/test/e2e/console-employee-tabs.postgres.e2e.test.ts` | Item 4 tabs end-to-end | B1, W1 | Yes |
| W4 | Profile settings | Settings tab with role, persona and working-instructions editors, Version history and enable or disable | 4 | `apps/web/src/features/agents/detail/tabs/agent-settings-tab.tsx`, the Settings tab line in `agent-detail-route.tsx`, `apps/web/src/features/agents/components/agent-persona-editor.tsx`, `agent-version-history.tsx`, `agent-settings.tsx`, `apps/web/src/features/agents/agents-queries.ts` (profile queries only), `apps/core/test/e2e/console-employee-profiles.postgres.e2e.test.ts` | Item 4 profiles end-to-end: both editors independently, and the conflict after a background refetch | B2, W3 | Yes |
| W5 | Workflow map | The workflow diagram on the employee page | 3 | `apps/web/src/features/agents/detail/workflow-map/**`, its mount line in `agent-detail-route.tsx`, `apps/web/package.json`, `package-lock.json`, `apps/core/test/e2e/console-employee-map.postgres.e2e.test.ts` | Item 3 end-to-end, including no drag, Esc, keyboard activation and tab focus | W3 | Yes |
| W6 | Skills browsing | Skills card grid, search and details dialog from the URL | 5 | `apps/web/src/features/operations/routes/skills-route.tsx`, `apps/web/src/lib/utils.ts`, `apps/core/test/e2e/console-skills-browse.postgres.e2e.test.ts` | Item 5 skills browsing end-to-end | W1 | Yes |
| W7 | Skills install | Two-step skill install with attach and retry | 5 | `apps/web/src/features/operations/routes/skills-admin-dialogs.tsx`, `apps/core/test/e2e/console-skills-install.postgres.e2e.test.ts` | Item 5 install, attach, failure and retry end-to-end | W1 | Yes |
| W8 | MCP browsing | MCP card grid, search and filter, and the details dialog's Overview with validate, replace, disable and reconnect, from the URL; route wiring for the existing attach and connect dialogs | 5 | `apps/web/src/features/operations/routes/mcp-servers-route.tsx`, `mcp-server-detail.tsx` (except its AI employees tab section), `apps/web/src/features/operations/operations-queries.ts`, `operations-search.ts`, the MCP validator line in `apps/web/src/app/routes/operations-routes.ts`, `apps/core/test/e2e/console-mcp-browse.postgres.e2e.test.ts` | Item 5 MCP browsing and management end-to-end | W1 | Yes |
| W9 | MCP attachments | The AI employees tab, attach dialog, detach, and the shared eligible-employee picker | 5 | `apps/web/src/features/operations/routes/mcp-agent-attachments-dialog.tsx`, new `mcp-eligible-agents-picker.tsx`, the AI employees tab section of `mcp-server-detail.tsx`, `apps/core/test/e2e/console-mcp-attachments.postgres.e2e.test.ts` | Item 5 MCP attach and detach end-to-end, with the picker's Attached, Eligible and Unavailable states | W8 | Yes |
| W10 | MCP connect | Two-step connect with attach and retry | 5 | `apps/web/src/features/operations/routes/mcp-connect-server-dialog.tsx`, `apps/core/test/e2e/console-mcp-connect.postgres.e2e.test.ts` | Item 5 connect, attach, failure and retry end-to-end | W9 | Yes |
| W11 | People | People list on the real directory with cursor paging and the incomplete-directory alert; person page | 6 | `apps/web/src/features/people/people-queries.ts`, `people-search.ts`, `routes/people-route.tsx`, `routes/person-detail-route.tsx`, the People lines in `apps/web/src/app/routes/administration-routes.ts`, `apps/core/test/e2e/console-people.postgres.e2e.test.ts` | Item 6 end-to-end beyond one directory page, and the repeated-cursor alert | B2, W1 | Yes |
| W12 | Remove people previews | Deletes the preview People data, invitation form and merge preview | 6 | removing `apps/web/src/features/people/people-preview.ts`, `components/invite-person-form.tsx`, `components/merge-person-preview.tsx` and the preview search schema | Build passes and the People suite stays green | W11 | No |

New moving parts: `@xyflow/react` for the workflow diagram (item 3).

## Notes

- Decided: the reference is `feat/onboarding-ui-v2` at `286902ecc`, matched exactly except for the onboarding reminder and phone layout, which stay. The MCP capability grant is its own fix. Proof is end-to-end tests only, plus the owner's look approval per pull request (owner, 2026-12-10).
- Keep `feat/onboarding-ui-v2` on GitHub until this story is done.
- Round 1 of the cold read split the plan into 13 smaller parts. The MCP capability-grant fix must merge before the MCP parts start.
- Round 2 split MCP browsing from MCP attachments (14 parts). Page tasks and dialog tasks are decoupled by keeping the dialogs' existing props.
