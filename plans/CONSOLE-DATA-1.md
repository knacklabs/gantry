# Connect console screens to real data

8 parts · Risks: none · New moving parts: none

## What changes for you

- Show real backend data on Overview, Diagnostics, Models, Guardrails, Activity, Capacity, Memory engine, and What I remember.
- Activity lists everything recorded in your workspace, newest first, in the same table as an employee's Audit tab. Viewers can read it too.
- Capacity shows, for the whole installation, how much work the runtime is set up to take and how much it is doing now, plus the longest wait for a message to start. It shows no token use or spending.
- Guardrails shows counts and on or off settings only: blocked outbound hosts, the sandbox type and its limits, auto-approve mode and its blocked patterns, and trusted folders.
- What I remember shows only memories shared across the workspace, and the screen says so plainly. It does not show what is remembered about one person.
- Simplify the changed screens and remove unsupported fields, sample content and buttons that do nothing.
- Remove the four Workflows screens and External systems, including their routes and sample files; leave Chat for a later story.

Design: none (no new design; the changed screens reuse the existing look of the Roster, employee pages, Tools and Onboarding: quiet panels, plain sentence-case labels, real empty states and the same shared tables, lists and badges. The five removed pages have no replacement.)

## Why

Console screens present sample or invented information, so people cannot rely on them to understand their runtime.

## Done when

1. **Each of the eight connected screens reads from existing services through a browser read route and displays only available fields.**
2. **Each connected screen has one end-to-end browser test against a real database.**
3. **The Workflows and External systems screens, routes, and sample files are removed.**

## Risks

Risks: none

## For the builders

### Done-when details

1. **Show only what the runtime reports.** Use signed-in GET requests under `/ui/api`. Follow `browser-jobs.ts` for session, role and method checks. Take the app from the session. Register each path in both browser dispatch checks (`isBrowserControlPath` and the handler chain, plus the `BrowserSettings` type) and document the method, session, scope and purpose in OpenAPI. Add each new `GET /ui/api/...` to the route inventory in `apps/core/test/unit/control/openapi.test.ts`. Keep machine credentials and internal endpoints out of the browser. Return only fields the page uses. Add no new scope; use the existing browser policy in `apps/core/src/control/server/browser-scope-policy.ts`.
   - **Overview and Diagnostics.**
     - Share one `/ui/api/diagnostics` query with `sessions:read`.
     - Extract the existing readiness call and its dependencies (`runtimeQuery`, `shippedMigrationCount`, `settingsLoaded` and the `ReadinessDeps` object) from `routes/system.ts` into one exported builder. The browser and `/readyz` then use the same evaluation. Preserve the internal response and status codes.
     - Show the draining state separately, and show the returned checks, including database and migrations, even when the process is not ready. Count only those checks.
     - Use the stored check words. Readiness returns `pass` and `fail` and never a warning, so `diagnosticSearchSchema` in `operations-search.ts` becomes `all`, `pass` and `fail`, with plain labels ("Passing", "Failing").
     - Add `pass`, `warn` and `fail` tones to the shared `StatusBadge` (`apps/web/src/ui/compositions/status-badge.tsx`), with `warn` as attention, because the doctor check shape uses all three.
     - Keep filtering, and make refresh refetch the query.
     - Remove the warning category, sample timings, area badges, `check:` ID lines and suggested repairs.
     - Overview uses the same totals. It keeps real provider readiness, waiting questions, conversation counts and recent links. Drop the fixed metrics, cost and budget, and setup blockers.
   - **Models.** For `/ui/api/models` use `sessions:read`, the model catalog and active credential provider IDs for this app, as in `routes/models.ts`. Show names, route labels and configured availability using the same route ID comparison. Derive filter choices from results. Omit fabricated traffic and costs, and never return the catalog's per-million-token price fields.
   - **Guardrails.** For `/ui/api/guardrails` use `agents:admin`, the same permission as the settings routes, and read `getRuntimeSettingsForConfig()`. Return counts and on/off values only:
     - blocked outbound hosts: the count of `permissions.egress.denylist`
     - sandbox: `runtime.sandbox.provider`, shown as a plain label ("Direct" or "Sandbox runtime"), and its `resourceLimits` (CPU seconds, memory in MB, maximum processes)
     - auto-approve mode: `permissions.yoloMode.enabled`, and the count of its blocked patterns (`denylist` plus `denylistPaths`)
     - trusted folders: the count of `permissions.trustedRoots`
     Never return host patterns, command or path patterns, folder paths or raw settings, and make no claims about enforcement. Viewers see the restricted-access state.
   - **Activity.**
     - For `/ui/api/activity` use `sessions:read`. It is `viewer_read` in `browser-scope-policy.ts`, so both administrators and viewers can read the audit trail, as `docs/product/CONSTITUTION.md` requires.
     - Call `runtimeEvents.listRuntimeEvents({ appId, auditPage: page, limit: 51 })` without `agentId`. This is the same paged read as `/ui/api/agents/{agentId}/audit` in `browser-agent-observability.ts`, and the repository's audit ordering works without an agent.
     - Return the same page shape and event fields: `eventId`, `eventType`, `actor`, `conversationId` and `createdAt`, plus `page`, `pageSize` and `hasNext`. Validate the page the same way.
     - Activity shows Time, Action, Actor and Conversation, newest first, with Previous and Next. `activitySearchSchema` keeps only `page`.
     - Drop the type and outcome filters, search, the selection panel, the redacted-payload line and "Open resource".
     - The employee audit route keeps its current permission; changing it is outside this story.
   - **Capacity: installation-wide limits and use.** For `/ui/api/capacity` use `sessions:read`. The route reads only configured settings and the shared database, never the serving process's role, host CPUs or in-process counters. Every figure covers the whole installation, so limits and use have the same scope.
     - Workers: count healthy workers from `worker_instances`, using the metrics rule: `status = 'healthy'` and a heartbeat within 60 seconds. Group them by `process_role`. Live-capable roles are `all` and `live-worker`. Job-capable roles are `all` and `job-worker`.
     - Live limit: configured `runtime.queue.maxMessageRuns` times the number of healthy live-capable workers. Live in use: unexpired `run_slots` whose key starts with `LIVE_TURN_SLOT_KEY_PREFIX` (`live:messages:`), across all workers, which is the existing cluster-wide query.
     - Job limit: configured `runtime.queue.maxJobRuns` times the number of healthy job-capable workers. Jobs in use: unexpired `run_slots` that match neither `LIVE_TURN_SLOT_KEY_PREFIX` nor `HOST_EXECUTION_SLOT_KEY_PREFIX` (`host:execution:`), counted as rows. These are the exact exclusions of the existing background-slot query in `system-health.ts`. One running job therefore counts once, even though it also holds two host reservations: the host budget key and the host `:background` key.
     - Oldest wait: the count and oldest age of queued or due-deferred `live_admission_work_items`, which the existing backlog query in `system-health.ts` reads. It is shared across workers. Do not use the in-process `ctx.oldestWaitingLiveAdmissionSeconds()`.
     - Extract the live-slot, background-slot and backlog queries in `system-health.ts` into named readers, and add a healthy-worker count by role. `renderMetrics` calls the same readers, so no SQL is copied and the metrics output is unchanged.
     - Label the limits "as configured". Host CPU limits can lower what a worker actually runs, and the screen should say so in one plain sentence.
     - When no live-capable or job-capable worker is healthy, show that no workers are reporting, not a zero limit. Never show a missing figure as zero.
     - Remove the invented queue table, budget and percentage bars.
   - **Memory engine.** For `/ui/api/memory-engine` use `memory:read` and `AppMemoryService.isEnabled()`. When enabled, show recent maintenance run times and statuses from `dreamingStatus` for the app's agents. Keep run content and subject identifiers private. Distinguish disabled memory from no runs. Remove sample pipeline, store and retention claims.
   - **What I remember.**
     - For `/ui/api/memories` use `memory:read` and the service's read-only `list` with `subjectTypes: ['common']` for each app agent.
     - Title the panel and description so they say plainly that these are memories shared across the workspace, not memories about one person.
     - Show the agent name, saved value, kind and recorded confidence. Filter by the real `MemoryKind` values.
     - Remove invented categories, confidence bands, contradiction notes, "Review" and "Review memory".
     - Keep Chat sessions, messages and their sample data intact. Remove only the memory parts of `chat-queries.ts`, `chat-preview.ts` and `chat-search.ts`.
   - **Rules for both memory reads.**
     - Both reads need an agent ID even when the app is known. Resolve agents with `repositories.agents.listAgents(appId)`. Never substitute a browser account ID for a memory subject.
     - Use the existing service limits, and label recent results accordingly.
     - An empty roster yields an empty list.
     - When memory is disabled, both screens say memory is off, not that nothing is saved.
   - **Data loading on every screen.** Use React Query and `browserFetch`. Reuse page states for pending, failed, empty and denied reads. Never turn an unavailable read into a zero, a healthy result or a sample. Remove each screen's example imports and initial data. Keep existing URLs and page headings.
   - **Design: follow the latest Console look.** Use the Roster and employee pages (`apps/web/src/features/agents/routes/agents-route.tsx`, `agent-detail-route.tsx`), Tools (`apps/web/src/features/operations/routes/mcp-servers-route.tsx`), Onboarding (`apps/web/src/features/onboarding/`) and `DESIGN.md` as the reference for every changed screen. Reuse the shared pieces and their variants. Do not copy UI into a screen.
     - Page structure: `PageHeader`, `Panel` and `PageState` from `apps/web/src/ui/compositions/`. Use the eyebrow only where Roster and Tools use it, and keep descriptions to one plain sentence.
     - Read states: `AgentDetailReadState` (`apps/web/src/features/agents/detail/agent-detail-read-state.tsx`) for loading, offline and error, as Jobs already does.
     - Tables: `DataTable` (`ui/compositions/data-table.tsx`) as Jobs uses it, or the `Table` primitives with DM Mono uppercase headers as Roster uses them.
     - Lists and figures: `StatusList` for checks and settings rows, and `MetricTile` for counts.
     - Controls: `SelectField` and `TextField`.
     - Status: `StatusBadge` and the `Badge` success, attention, danger and neutral variants (`ui/primitives/badge.tsx`).
     - Activity and the employee Audit tab share one event table. Lift the table out of `agent-audit-tab.tsx` into `apps/web/src/features/runtime/components/runtime-event-table.tsx` and use it in both places. Keep the Audit tab's wording so the existing "item 4 walks the employee tabs…" case in `console-employee-tabs.postgres.e2e.test.ts` stays green.
     - Remove these per-screen copies and use the shared pieces instead: `Summary` (diagnostics), `HealthRow` (overview), `Indicator` (capacity), `Usage` (models), both `Detail` helpers (activity, memory engine), and the duplicated `FilterSelect` (activity and `chat/routes/memory-route.tsx`).
     - Remove every button that calls `requestConnection(...)` on these screens, because nothing stands behind them: "Run checks" and "Review" (Diagnostics), the setup-blocker actions (Overview), "Model defaults" (Models), "Review settings" and the per-card review buttons (Guardrails), "Open resource" (Activity), "Capacity settings" (Capacity), "Refresh" and "Review 4 records" (Memory engine), and "Review memory" and "Review" (What I remember). Drop `useConnectionGate` from these screens. Diagnostics keeps a real refresh that refetches its query.
     - Remove decorative chrome: header icons that only decorate, `[redacted]` and `secret:[never shown]` badges, and mono ID lines.
2. **One browser case per connected screen.** Use the eight named cases below.
   - **Shared setup.** T1 extracts the signed-in setup from `console-activity.postgres.e2e.test.ts` into the shared harness. Keep that suite's existing cases and assertions, including Overview links and question wording.
   - **How every case runs.** Use Chromium, Vite, the real control server and an isolated Postgres runtime per case. Guard with `hasPostgresIntegrationDatabase`, bind storage before startup and clean up after each case. Allow settings to be saved before startup. Use real browser requests throughout. Call `checkScreen` from `.forge/design/render-check.mjs` on each changed screen, as the existing console suites do.
   - **Overview** checks the health total against the returned checks, alongside a seeded conversation.
   - **Diagnostics** checks the database result and verifies that refresh makes a second request. Call `markDraining()` before refresh, assert the changed state, and reset it in cleanup.
   - **Models** compares a catalog entry with and without its stored provider credential after reload.
   - **Guardrails** saves settings with distinct values before startup, for example 3 blocked hosts, auto-approve on with 2 blocked patterns, 4 trusted folders and distinct sandbox limits. It checks each count and on/off value on screen. It also checks the response body contains none of the saved host, command or path patterns.
   - **Activity** seeds runtime events with distinct types and actors in this app, plus one event in another app.
     - It opens Activity and checks this app's events appear newest first, and the other app's event does not.
     - It then makes the signed-in user a viewer and reloads, and checks the same events are still shown. Switch the role with `UPDATE console_access_grants SET role = 'viewer'`, as `console-agent-reads.postgres.integration.test.ts` does.
   - **Capacity** saves distinct `runtime.queue.maxMessageRuns` and `runtime.queue.maxJobRuns` values before startup, then seeds the following:
     - healthy `worker_instances` rows: one `all`, one `live-worker` and one `job-worker`, plus one `job-worker` whose heartbeat is 5 minutes old
     - one running job with its real reservation shape: a workspace slot, a `host:execution:<worker>` budget slot and a `host:execution:<worker>:background` slot
     - one live turn: a `live:messages:<worker>` slot and its `host:execution:<worker>:interactive` slot
     - one queued `live_admission_work_items` row created 2 minutes ago
     It checks the live limit is `maxMessageRuns` × 2 and the job limit is `maxJobRuns` × 2 (the stale worker is left out). It checks 1 live slot and 1 job are in use, so the host rows are excluded. It checks the oldest wait shows about 2 minutes.
   - **Memory engine** checks a persisted maintenance run for the correct agent.
   - **What I remember** shows a saved common statement under the shared-memories wording. It leaves out a private statement and another app's data. Bind the memory service to the isolated database.
3. **Remove the five pages together.**
   - Remove the route group from the router, its route definitions, and the entire workflows feature: `new-workflow-route.tsx`, `workflows-route.tsx`, `workflow-editor-route.tsx`, `workflow-run-route.tsx`, `external-systems-route.tsx`, `components/workflow-builder.tsx`, and the feature's queries, search and samples.
   - Drop the two deleted entries (`/workflows` and `/workflows/external`, lines 208–209) from "item 1 keeps routes that leave the menu available by URL" in `console-shell.postgres.e2e.test.ts`. Add no test that the pages stay gone.
   - These pages have no menu entries.
   - Preserve all remaining direct links, and the separate agent workflow map under `features/agents/detail/workflow-map/`.
   - Verify the tracked feature and route files are gone, the router has no references, and web type checking passes. Deletion needs no new browser case.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Show runtime health | Overview summarizes real checks. Diagnostics shows the same checks and refreshes them. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/system.ts`, `apps/core/src/control/server/routes/browser-diagnostics.ts`, `apps/web/src/ui/compositions/status-badge.tsx`, `apps/web/src/features/operations/operations-queries.ts`, `apps/web/src/features/operations/operations-preview.ts`, `apps/web/src/features/operations/operations-search.ts`, `apps/web/src/features/operations/routes/overview-route.tsx`, `apps/web/src/features/operations/routes/diagnostics-route.tsx`, `apps/core/test/e2e/console-activity.postgres.e2e.test.ts`, `apps/core/test/harness/signed-in-console.ts`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | “Overview shows the current check total and a saved conversation” and “Diagnostics refreshes database and readiness checks” (1, 2). Add `GET /ui/api/diagnostics` to the inventory in `openapi.test.ts`. Retain existing console activity cases. | - | Yes | |
| T2 | Show configured models | Models shows which catalog entries are configured for this app. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-models.ts`, `apps/web/src/features/runtime/runtime-queries.ts`, `apps/web/src/features/runtime/runtime-preview.ts`, `apps/web/src/features/runtime/runtime-search.ts`, `apps/web/src/features/runtime/routes/models-route.tsx`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | “Models reflects a saved provider credential” (1, 2). Add `GET /ui/api/models` to the inventory in `openapi.test.ts`. | T1 | Yes | |
| T3 | Show guardrail settings | Guardrails shows administrators counts and on/off values for hosts, sandbox, auto-approve and trusted folders. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-guardrails.ts`, `apps/web/src/features/runtime/runtime-queries.ts`, `apps/web/src/features/runtime/runtime-preview.ts`, `apps/web/src/features/runtime/routes/guardrails-route.tsx`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | “Guardrails shows configured counts and settings without revealing patterns” (1, 2). Add `GET /ui/api/guardrails` to the inventory in `openapi.test.ts`. | T2 | Yes | |
| T4 | Show recorded activity | Activity lists this app's recorded events in the shared audit table, for administrators and viewers. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-activity.ts`, `apps/web/src/features/runtime/runtime-queries.ts`, `apps/web/src/features/runtime/runtime-preview.ts`, `apps/web/src/features/runtime/runtime-search.ts`, `apps/web/src/features/runtime/components/runtime-event-table.tsx`, `apps/web/src/features/agents/detail/tabs/agent-audit-tab.tsx`, `apps/web/src/features/runtime/routes/activity-route.tsx`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | “Activity lists this app’s recorded events newest first, also for a viewer” (1, 2). Add `GET /ui/api/activity` to the inventory in `openapi.test.ts`. Existing “item 4 walks the employee tabs…” in `console-employee-tabs.postgres.e2e.test.ts` stays green. | T3 | Yes | |
| T5 | Show installation capacity | Capacity shows installation-wide live and job limits, slots in use and the oldest wait. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/system-health.ts`, `apps/core/src/control/server/routes/browser-capacity.ts`, `apps/web/src/features/runtime/runtime-queries.ts`, `apps/web/src/features/runtime/runtime-preview.ts`, `apps/web/src/features/runtime/routes/capacity-route.tsx`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | “Capacity totals limits across healthy workers and counts each job once” (1, 2). Add `GET /ui/api/capacity` to the inventory in `openapi.test.ts`. | T4 | Yes | |
| T6 | Show memory processing | Memory engine shows whether memory is enabled and when it ran. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-memory.ts`, `apps/web/src/features/runtime/runtime-queries.ts`, `apps/web/src/features/runtime/runtime-preview.ts`, `apps/web/src/features/runtime/routes/memory-engine-route.tsx`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | “Memory engine shows a saved maintenance run for an app agent” (1, 2). Add `GET /ui/api/memory-engine` to the inventory in `openapi.test.ts`. | T5 | Yes | |
| T7 | Show shared memories | What I remember lists statements shared across the workspace and says so. Private statements stay out of the list. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-memory.ts`, `apps/web/src/features/chat/chat-queries.ts`, `apps/web/src/features/chat/chat-preview.ts`, `apps/web/src/features/chat/chat-search.ts`, `apps/web/src/features/chat/routes/memory-route.tsx`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | “What I remember shows only shared statements from this app” (1, 2). Add `GET /ui/api/memories` to the inventory in `openapi.test.ts`. | T6 | Yes | |
| T8 | Remove unused pages | The four Workflows pages and External systems are gone. Other direct links still open. | 3 | `apps/web/src/app/router.tsx`, `apps/web/src/app/routes/workflow-routes.ts`, `apps/web/src/features/workflows/**`, `apps/core/test/e2e/console-shell.postgres.e2e.test.ts` | Check deleted paths and router imports, run `npm run typecheck:web`, and remove the `/workflows` and `/workflows/external` rows from “item 1 keeps routes that leave the menu available by URL” (3) | - | Yes | |

New moving parts: none

## Notes

- Ruling: Reuse the existing page URLs and service reads - the unsupported information comes from local preview queries and constants. No new dashboard service, storage, background refresh or write flow is needed.
- Decided: Activity lists app-wide runtime events (`runtimeEvents.listRuntimeEvents` without `agentId`). It reuses the employee Audit tab table, not job runs.
- Decided: Capacity shows limits and use. That means live and job capacity limits, slots in use now and the oldest admission wait, from `system-health.ts` and the runtime admission loop's reported wait. It does not show token use. The Capacity ruling below takes the wait from the shared admission backlog, so it covers the whole installation.
- Decided: What I remember shows shared workspace memories only, and the screen says so plainly. The browser session supplies an app and role but no memory subject, so no screen shows memories about one person.
- Decided: Guardrails shows counts and on/off values only. It covers blocked outbound hosts, the sandbox type and its limits, auto-approve mode on/off with its blocked-pattern count, and the trusted folders count.
- Ruling: Activity uses `sessions:read`. That scope is `viewer_read`, and the constitution gives viewers read access to the audit trail. `agents:admin` would shut viewers out. The employee audit route keeps its own permission in this story.
- Ruling: Capacity limits and use are both installation-wide.
  - Limits are the configured `runtime.queue` values times the healthy workers that can run that kind of work. Use is counted across all workers from `run_slots` and `live_admission_work_items`.
  - The serving process's role, its host CPUs and its in-process wait counter are not used. A control-only process would report zero capacity while other workers run jobs.
  - The admission wait therefore comes from the shared backlog table that `system-health.ts` already reads, not from the in-process counter.
  - The job count keeps the metrics query's exclusion of the live and host slot prefixes, so each running job counts once.
- No supplied scope overlaps another started story.
  - T8 can start alongside T1. T1 to T7 form one chain through After, because they share the dispatch file, OpenAPI, the browser suite and the runtime query and sample files. Each part registers and documents only its own reads, in order.
  - T1 owns the shared browser test setup and proves it through both health screens. T2 to T7 add cases to that suite through the same `withSignedInConsole` callback, with page, runtime and origin.
  - T1 extracts the readiness dependency builder in `routes/system.ts`, and owns the `pass`/`warn`/`fail` tones in the shared `StatusBadge`.
  - T2 establishes the live runtime query key and removes only its own samples. T3 to T5 each remove their own samples.
  - T4 lifts the audit table into the shared runtime event table.
  - T5 alone changes `system-health.ts`.
  - T6 removes the last runtime sample and the file. It also owns agent resolution and the memory route matcher, reserving the two memory path names together. T7 extends that matcher for the list.
  - No coordinator guide edits.
- Size estimates count hand-edited production lines outside tests, split into added and removed. Removed lines are mostly sample data, fake controls and per-screen helpers.

  | Part | Added | Removed | New test lines |
  |---|---|---|---|
  | T1 | about 320 | about 400 | about 110 |
  | T2 | about 215 | about 160 | about 60 |
  | T3 | about 220 | about 100 | about 70 |
  | T4 | about 280 | about 420 | about 80 |
  | T5 | about 320 | about 230 | about 130 |
  | T6 | about 215 | about 160 | about 70 |
  | T7 | about 210 | about 200 | about 80 |
  | T8 | none | about 1,650 | none (2 lines deleted) |

  - T5's added lines include the readers moved out of `renderMetrics`.
  - T8 is a pure deletion. It removes all of `apps/web/src/features/workflows/` (about 1,576 lines in ten files) plus `apps/web/src/app/routes/workflow-routes.ts`. It changes about 2 lines in `apps/web/src/app/router.tsx` and deletes 2 test lines in `console-shell.postgres.e2e.test.ts`.
  - All test lines reuse the shared sign-in setup.
- Apply unslop and simplify to every changed screen: quiet chrome, plain sentence-case labels, no sample filler, and shared components with their variants. Never copy UI per screen.
- The owner prefers fixing design checks over waivers. Do not add `forge-ui-ignore` lines to pass a check.
- UI pull requests attach light and dark, desktop and phone screenshots of each changed screen to the PR description as GitHub attachments. Never commit them.
- Keep `npm run lint:changed`, `npm run lint:web`, `npm run typecheck` and `npm run typecheck:web` as static checks. Leave required change tests to pull request CI. The nightly `npm run test:e2e:postgres` discovers the named suite by its filename.
