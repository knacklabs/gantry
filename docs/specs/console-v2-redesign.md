---
slug: console-v2-redesign
title: V2 Console redesign
status: confirmed
saved: 2026-12-10T09:26:06+00:00
confirmed_by: "Ashirwad Shetye"
confirmed_hash: 8ddd4775071ead04e8d5405fa1d4e20110046a67179757d87086a2a30f9f4c7f
---

# V2 Console redesign

## Why

The browser onboarding now uses the V2 look, but the Console an administrator
lands in afterwards still uses the older layout, navigation and page
structure. The owner reviewed the redesigned Console on
`feat/onboarding-ui-v2` (commit `286902ecc`, 2026-09-23) and chose it as the
Console's design. This spec records that design so the Console can be rebuilt
on current main in small reviewed parts. The reference branch is a visual and
behaviour reference only; nothing is merged from it wholesale.

The design replaces the approved DESIGN-1 canvas for the pages below and the
Agent Detail tab structure in the confirmed Agents Web UI spec (decision
`console-v2-redesign`).

## Behaviour

### Reference

- The reference is `feat/onboarding-ui-v2` at `286902ecc`. Where this spec and
  the reference agree, the page matches the reference in layout, labels,
  states and styling in light and dark themes. Where this spec says
  otherwise, this spec wins.
- The reference branch stays on GitHub until every page here has merged.
- The V2 look reuses the colour, type and font tokens main already ships for
  onboarding. It adds no second token set and no web fonts loaded from the
  internet.

### Console shell and navigation

- The navigation has four groups, in order, with these items:
  - **Today:** Overview, Waiting on you, Conversations.
  - **Employees:** Roster (`/agents`), Skills.
  - **Workspace:** People, Model providers, Tools (`/mcp-servers`).
  - **Runtime:** Jobs, Diagnostics, Models, Guardrails.
  - The account footer keeps Profile and Authentication & Access.
- Count badges with tooltips stay on Roster, Skills, Model providers and Tools.
- Chat, What I remember, Channel accounts, Memory engine, Capacity, Activity,
  Workflow definitions and External systems leave the navigation. Their
  routes still exist and open by URL; no page is deleted by this change.
- The logo is the Gantry mark plus the word "Gantry". The sidebar can collapse
  ("Collapse navigation" / "Expand navigation") from 232px to 58px; collapsed
  items show their label as a tooltip.
- The header is 52px, keeps the theme toggle, and adds a full-screen toggle
  ("Enter full screen" / "Exit full screen"). The connection state is
  announced to screen readers rather than shown as text. The sidebar uses the
  reference's frosted-glass style.
- Page headers, panels, route tabs and data tables use the reference's V2
  styling (display-font titles, small eyebrows, 11px panel radius, monospace
  uppercase panel titles and table headers).
- **Kept from main, restyled to V2:** the onboarding reminder banner that
  takes an administrator back to unfinished onboarding, and the phone layout
  with its menu. The reference's "Tablet or desktop required" screen is not
  adopted.

### Roster (`/agents`)

- Header: eyebrow "Employees", title "Roster", description "Review your AI
  employees, the channels they work in, and their current status.", action
  "Onboard an AI employee".
- One panel with a table: Employee (mark, name, role or "AI employee", linking
  to the employee's Overview tab), Works in (provider or "Not assigned", plus
  model alias or "Model not configured"), Status ("On shift" or "Paused") and
  Today.
- States: "Loading roster"; "Roster could not be loaded" with Retry; "No AI
  employees yet. Onboard one to start your roster."
- The Roster lists AI employees only. The people listing, kind picker,
  filters, Role library button and page controls on main's Directory page
  are removed; people move to the People page.
- The Roster has no page controls, so it loads every page of AI employees
  from the server and lists them all; an employee beyond the first server
  page is listed and opens like any other.

### AI employee detail (`/agents/:id`)

- The header shows a "← Roster" link and the employee's status ("on shift",
  "paused" or "offboarded").
- Below it, a workflow map titled "How the work flows" ("what comes in · who
  decides · what it can reach"):
  - Left, "Comes in from": each connected conversation ("Channel") and each
    scheduled job ("Schedule").
  - Centre: the employee.
  - Right, "Can reach": its model, each attached skill and MCP server, and
    each conversation approver.
  - Empty categories show placeholders: "No channel connected", "No schedule
    yet", "Deployment default", "No sources attached", "No approver assigned".
  - Clicking a node opens the matching tab: conversations open Conversations,
    jobs open Jobs, the employee opens Overview, model and sources open
    Access, approvers open Approvals.
  - Nodes cannot be moved or connected. The map pans, zooms between 0.45 and
    1.25, and has a full-screen view ("Open diagram fullscreen" / "Exit
    diagram fullscreen") that Esc closes. It uses `@xyflow/react`.
- Tabs, in order: Overview, Conversations, Jobs, Access, Audit, Approvals,
  Usage, Settings. Switching tabs focuses the active tab.
  - **Overview, Conversations, Access, Usage:** as on main, restyled.
  - **Jobs:** "Scheduled work", read-only, each job's name, schedule, status
    and next run, with "Manage jobs" linking to Jobs. Empty: "No jobs are
    configured for this AI employee."
  - **Audit:** 50 records per page with previous and next page controls and
    "Page N · 50 records per page".
  - **Approvals:** each conversation's approver by name, or "No approver
    assigned", with error and Retry states.
  - **Settings:** role snapshot with Assign or Update role, then two profile
    editors, then Version history (moved here from the header), then the
    existing settings including Enable and Disable.
- The two profile editors are "Persona · SOUL.md" (up to 3,000 characters)
  and "Working instructions · AGENTS.md" (up to 4,500 characters). Each shows
  whether it is the default or a saved version, has Edit, Save and Cancel and
  a character counter, and reports "This profile changed elsewhere" with a
  reload when someone saved first. Saving writes a new profile version
  through the existing profile service.
- A save is checked against the version that was loaded when editing
  started. A background refresh during an edit never moves that version, so
  saving over someone else's newer save always reports the conflict; only
  the explicit reload adopts the newer version.
- The employee page reads its map from one browser read endpoint and its
  profiles from browser read and write endpoints. These endpoints use the
  same browser session, same-site and administrator rules as the existing
  employee endpoints and go through application services, not direct
  repository access.

### Skills (`/skills`)

- Header: eyebrow "Configure", title "Skills", description "Inspect installed
  skill packages, their declared actions, and where they are attached.";
  administrators see "Install skill".
- A search field ("Name, description, ID, source, or status") and a grid of
  cards (name, description, source, "Manage →"), loading more as the user
  scrolls.
- Opening a card shows a details dialog with tabs Overview, Files, Actions and
  AI employees; the AI employees tab keeps attach and access links. The
  selected skill and tab live in the URL.
- Installing is two steps: upload (ZIP only, up to 5 MB, with a warning when
  the name matches an installed skill), then optionally attach AI employees.
- States: loading, "Skills could not be loaded" with Retry, "No skills
  installed", "No skills match this search".

### MCP servers (`/mcp-servers`, "Tools" in the navigation)

- Header: eyebrow "Configure", title "MCP servers", description "Connect
  reviewed source inventory. Source access never grants tool execution
  authority.", action "Connect MCP server".
- Search ("Name or transport") and a Status filter (All, Active, Disabled)
  over a card grid (name, status, transport, endpoint, risk, source,
  "Manage →").
- A details dialog with tabs Overview and AI employees keeps today's
  validate, replace, disable, reconnect, attach and detach actions. The
  selected server and tab live in the URL.
- Connecting is two steps: the server form (HTTP/SSE or local process, with
  an Advanced section), then optionally attach AI employees.
- Attaching uses one searchable, paged picker that marks each employee as
  Attached, Eligible or "Unavailable · AI employee is disabled".

### People (`/people`, `/people/:id`)

- The People page lists the real people directory. Header: eyebrow
  "Relationships", title "People", description "People and service
  identities recorded from your connected accounts."
- Filters: search ("Name or provider identity"), provider, status, and
  Search. A "People directory" table shows Person, Provider identities,
  Verification ("N verified · N unverified"), Status and Updated, with "X of Y
  recorded identities shown".
- The list loads every page of the directory by following the server's next
  page cursor and stops if a cursor repeats.
- The person page shows "← People", the person's name and status, their
  provider identities with verification, and their Gantry person ID, with
  loading, error and "Person not found" states.
- The preview-data People pages, the invitation form and the merge preview are
  removed.

## Acceptance criteria

- The navigation, header and sidebar match the reference, every route that
  leaves the navigation still opens by URL, and the phone layout and the
  onboarding reminder still work in the V2 style.
- The Roster lists AI employees as the reference does, including employees
  beyond the first server page, and opens an employee's Overview.
- An employee's page shows the workflow map with its conversations, jobs,
  model, sources and approvers, and clicking a node opens the matching tab.
- The Jobs, Audit, Approvals and Settings tabs behave as described, and both
  profile editors save a new version and report a conflicting save, even
  when the profile was refreshed in the background during the edit.
- The Skills and MCP servers pages show card grids and details dialogs, and
  installing a skill or connecting a server can attach AI employees in the
  same flow.
- The People page lists real people across more than one page of the
  directory, and a person's page shows their identities.
- Onboarding screens are unchanged.
- Each page's look is approved by the owner against the reference in its pull
  request before it merges.
- Proof is one end-to-end browser test per page in `apps/core/test/e2e/`; no
  web unit tests are added.

## Success measure

- Metric: The share of Console pages an administrator uses after onboarding
  that match the approved V2 look.
- Baseline: 0 of the 6 Console areas in this spec (shell, Roster, employee
  detail, Skills, MCP servers, People) use the V2 look on main.
- Target: All 6 areas match the reference and are owner-approved.
- Check date: 2027-02-28

## Non-goals

- Granting an AI employee the capability to run an attached MCP server's
  tools. That bug ships first as its own fix.
- Slack reconnect replay, the `send_notification` tool, notification route
  approval and the other backend changes on the reference branch.
- Any database migration.
- Changing onboarding, or adopting the reference's "Tablet or desktop
  required" screen.
- One combined Directory for people and AI employees. The Roster and People
  stay separate pages.

## Roadmap

- CONSOLE-1: V2 Console redesign
