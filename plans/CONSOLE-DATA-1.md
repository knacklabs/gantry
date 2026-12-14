# Connect console screens to real data

6 parts · Risks: none · New moving parts: none

## What changes for you

- Show real backend data on Overview, Diagnostics, Models, Guardrails, Activity, Capacity, Memory engine, and What I remember.
- Simplify the changed screens and remove unsupported fields and sample content.
- Remove the four Workflows screens and External systems, including their routes and sample files; leave Chat for a later story.

Design: none (the eight screens keep their existing layouts and read-only flows. The five removed pages have no replacement.)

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

1. **Show only what the runtime reports.** Use signed-in GET requests under `/ui/api`. Follow `browser-jobs.ts` for session, role and method checks. Take the app from the session. Register each path in both browser dispatch checks and document the method, session, scope and purpose in OpenAPI. Keep machine credentials and internal endpoints out of the browser. Return only fields the page uses.
   - **Overview and Diagnostics.** Share one `/ui/api/diagnostics` query with `sessions:read`. Extract the existing readiness call and its dependencies from `routes/system.ts` so the browser and `/readyz` use the same evaluation. Preserve the internal response and status codes. Show the draining state separately and the returned pass/fail checks, including database and migrations, even when the process is not ready. Count only those checks. Keep filtering and make refresh refetch. Remove the warning category, sample timings and suggested repairs. Overview uses the same totals and keeps real provider readiness, waiting questions, conversation counts and recent links. Drop fixed metrics and setup blockers.
   - **Models and Guardrails.** For `/ui/api/models` use `sessions:read`, the model catalog and active credential provider IDs for this app, as in `routes/models.ts`. Show names, route labels and configured availability using the same route ID comparison. Derive filter choices from results. Omit fabricated traffic and costs. For `/ui/api/guardrails` follow the settings read permission (`agents:admin`). Show the configured outbound denylist count from `ctx.getEgressSettings()` when available. Do not expose patterns, raw settings or claims about enforcement. Show restricted access for viewers.
   - **Activity and Capacity.** Label Activity as recent job runs. For `/ui/api/activity` use `jobs:read` and the app-wide `listJobRuns(undefined, 100, { ownerAppId: appId })` read in `routes/runs.ts`. Keep time, job, status and selection tied to the returned run. Align search, paging and filters with those fields. For `/ui/api/capacity` use `usage:read` and the app's `runtimeEvents.queryUsage` totals for the last 24 hours. Label input and output tokens and the time window. Show the process live capacity limit only if supplied. Remove invented queue, budget and utilization figures.
   - **Memory engine.** For `/ui/api/memory-engine` use `memory:read` and `AppMemoryService.isEnabled()`. When enabled, show recent maintenance run times and statuses from `dreamingStatus` for the app's agents. Keep run content and subject identifiers private. Distinguish disabled memory from no runs. Remove sample pipeline, store and retention claims.
   - **What I remember.** For `/ui/api/memories` use `memory:read` and the service's read-only `list` with `subjectTypes: ['common']` for each app agent. Label the list as shared memories with the agent name, saved value, kind and recorded confidence. Use actual kinds for filtering. Remove invented categories, confidence bands and unsupported actions. Keep Chat sessions, messages and their sample data intact.
   - Both memory reads need an agent ID even when the app is known. Resolve agents with `repositories.agents.listAgents(appId)`. Never substitute a browser account ID for a memory subject. Use the existing service limits and label recent results accordingly. An empty roster yields an empty list.
   - Use React Query and `browserFetch`. Reuse page states for pending, failed, empty and denied reads. Never turn an unavailable read into a zero, healthy result or sample. Remove each screen's example imports, initial data and connection prompts. Keep existing URLs and page headings.
2. **One browser case per connected screen.** Use the eight named cases below. T1 extracts the signed-in setup from `console-activity.postgres.e2e.test.ts` into the shared harness. Keep its existing cases and assertions, including Overview links and question wording. Use Chromium, Vite, the real control server and an isolated Postgres runtime per case. Guard with `hasPostgresIntegrationDatabase`, bind storage before startup and clean up after each case. Allow settings to be saved before startup. Use real browser requests throughout.
   - Overview checks the health total against the returned checks alongside a seeded conversation. Diagnostics checks the database result and verifies a second request on refresh. Call `markDraining()` before refresh, assert the changed state and reset it in cleanup.
   - Models compares a catalog entry with and without its stored provider credential after reload. Guardrails checks a distinctive configured count and that the response excludes the host patterns.
   - Activity opens a seeded run and excludes another app's run. Capacity checks distinct token totals with an older event and another app's usage excluded.
   - Memory engine checks a persisted maintenance run for the correct agent. What I remember shows a saved common statement and excludes a private statement and another app's data. Bind the memory service to the isolated database.
3. **Remove the five pages together.** Remove the route group from the router, its route definitions and the entire workflows feature including the builder, queries, search and samples. Drop the two deleted entries from the shell's direct-link case. Preserve all remaining direct links and the separate agent workflow map. Verify the tracked feature and route files are gone, the router has no references and web type checking passes. No new browser case for deletion.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Show runtime health | Overview summarizes real checks. Diagnostics shows the same checks and refreshes them. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/system.ts`, `apps/core/src/control/server/routes/browser-diagnostics.ts`, `apps/web/src/features/operations/operations-queries.ts`, `apps/web/src/features/operations/operations-preview.ts`, `apps/web/src/features/operations/operations-search.ts`, `apps/web/src/features/operations/routes/overview-route.tsx`, `apps/web/src/features/operations/routes/diagnostics-route.tsx`, `apps/core/test/e2e/console-activity.postgres.e2e.test.ts`, `apps/core/test/harness/signed-in-console.ts`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts` | “Overview shows the current check total and a saved conversation” and “Diagnostics refreshes database and readiness checks” (1, 2). Retain existing console activity cases. | - | Yes | |
| T2 | Show model and policy settings | Models shows which catalog entries are configured. Guardrails shows the configured rule count to administrators. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-runtime-settings.ts`, `apps/web/src/features/runtime/runtime-queries.ts`, `apps/web/src/features/runtime/runtime-preview.ts`, `apps/web/src/features/runtime/runtime-search.ts`, `apps/web/src/features/runtime/routes/models-route.tsx`, `apps/web/src/features/runtime/routes/guardrails-route.tsx`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts` | “Models reflects a saved provider credential” and “Guardrails counts configured rules without revealing hosts” (1, 2) | T1 | Yes | |
| T3 | Show recent work and usage | Activity shows recent runs for this app. Capacity shows measured token use for the last day. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-runtime-usage.ts`, `apps/web/src/features/runtime/runtime-queries.ts`, `apps/web/src/features/runtime/runtime-preview.ts`, `apps/web/src/features/runtime/runtime-search.ts`, `apps/web/src/features/runtime/routes/activity-route.tsx`, `apps/web/src/features/runtime/routes/capacity-route.tsx`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts` | “Activity opens a recent run from this app” and “Capacity totals this app’s token use over 24 hours” (1, 2) | T2 | Yes | |
| T4 | Show memory processing | Memory engine shows whether memory is enabled and when it ran. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-memory.ts`, `apps/web/src/features/runtime/runtime-queries.ts`, `apps/web/src/features/runtime/runtime-preview.ts`, `apps/web/src/features/runtime/routes/memory-engine-route.tsx`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts` | “Memory engine shows a saved maintenance run for an app agent” (1, 2) | T3 | Yes | |
| T5 | Show shared memories | What I remember lists saved statements shared with the app’s agents. Private statements stay out of the list. | 1, 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-memory.ts`, `apps/web/src/features/chat/chat-queries.ts`, `apps/web/src/features/chat/chat-preview.ts`, `apps/web/src/features/chat/chat-search.ts`, `apps/web/src/features/chat/routes/memory-route.tsx`, `apps/core/test/e2e/console-data.postgres.e2e.test.ts` | “What I remember shows only shared statements from this app” (1, 2) | T4 | Yes | |
| T6 | Remove unused pages | The four Workflows pages and External systems are gone. Other direct links still open. | 3 | `apps/web/src/app/router.tsx`, `apps/web/src/app/routes/workflow-routes.ts`, `apps/web/src/features/workflows/**`, `apps/core/test/e2e/console-shell.postgres.e2e.test.ts` | Check deleted paths and router imports, run `npm run typecheck:web`, and update “item 1 keeps routes that leave the menu available by URL” (3) | - | Yes | |

New moving parts: none

## Notes

- Ruling: Reuse the existing page layouts and service reads - the unsupported information comes from local preview queries and constants. No new dashboard service, storage, background refresh or write flow is needed.
- Ruling: Limit What I remember to shared entries - the browser session supplies an app and role but does not establish a private memory subject. Activity and Capacity name the actual data and time range they cover.
- No supplied scope overlaps another started story. T6 can start alongside T1. T1 owns the shared browser test setup and proves it through both health screens. T2–T5 add cases to that suite using the same `withSignedInConsole` callback with page, runtime and origin. Each part registers and documents only its own reads in order. T2 establishes the live runtime query key and removes only its samples. T3 keeps the memory samples until T4 removes the last import and file. T4 owns agent resolution and the memory route matcher, reserving the two memory path names together. T5 extends it for the list. No coordinator guide edits.
- Estimated hand-edited production files for T1–T6 are 9, 8, 8, 6, 7 and 11, counting deletions. Allow roughly 550, 450, 550, 250, 300 and 1,650 changed lines respectively. Keep the two health pages together because they share the query and sample module. The larger runtime edits mostly remove examples and controls. T6 removes ten whole files and edits one router. Estimated new test lines are 110, 120, 120, 70, 80 and 0, reusing the existing sign-in setup.
- Keep `npm run lint:changed`, `npm run lint:web`, `npm run typecheck` and `npm run typecheck:web`. Leave required change tests to pull request CI. The nightly `npm run test:e2e:postgres` discovers the named suite by its filename.
