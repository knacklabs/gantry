# Connect console activity to real data

3 parts · Risks: none · New moving parts: none

## What changes for you

- People can see and answer their waiting questions in the console.
- People can see their jobs and open a job to see its runs.
- People can see their conversations and open one to read its messages.

Design: none (the existing lists, answer controls and detail pages keep the same flow)

## Why

The console shows built-in examples instead of actual waiting questions, jobs, runs, conversations and messages.

## Done when

1. **A browser test against a real database answers a waiting question.**
2. **A browser test against a real database opens a job and shows its runs.**
3. **A browser test against a real database opens a conversation and shows its messages.**

## Risks

Risks: none

## For the builders

### Done-when details

1. **Answer a waiting question.** Use the existing Waiting on you list, selection and decision area. Read pending questions for the signed-in app from the pending interaction repository. Use the stored question text, choices and saved progress. Show the same pending count on Overview. Keep permission decisions out of this flow. The session permission responder explicitly rejects questions and browser roles cannot use `approvals:write`.
   - Add `GET /ui/api/questions` and `POST /ui/api/questions/{requestId}/answer`. Apply the existing session read and write role rules, including administrator access, Origin and CSRF checks for the write. Resolve the selected request within its app and source agent. Take the actor from the session. Validate against the stored question, preserve completed answers and respect single or multiple choices. Use the existing question recovery and completion functions, including `finishDurableQuestionInteraction`. Saving partial progress alone does not finish a request.
   - In the browser test, seed a durable question with distinct choices and a second pending request. Select the target, answer it and verify the stored resolution contains the chosen answer. Reload and check only the other request remains. A rejected answer must show an error and refresh the list without claiming success.
2. **Open a job and read its runs.** Add read-only `GET /ui/api/jobs` and `GET /ui/api/jobs/{jobId}` with `jobs:read`. Use the session app with `ctx.jobManagement.listJobs`, `getJob` and `listJobRuns`. Return the selected job and its runs together. Check visibility before returning detail. A missing job differs from a job with no runs.
   - Keep list search, filters, links and run selection, rebuilt on real job fields. `runtime-search.ts` filters on the stored `JobStatus` values (`active`, `paused`, `running`, `cancelled`, `completed`, `dead_lettered`) with plain labels, sorts by `name`, `status` or `next_run` (default `next_run`, soonest first, jobs with no next run last), and searches the job name. Drop the agent sort and agent column, since a job has no agent name. Load detail by the route parameter even after reload. Show stored schedule, status and run results where available. Remove example runs, timelines and receipts. Leave scheduling and run actions outside this change.
   - Seed two jobs with distinct runs. Open one by name from Jobs, check both its run results and exclude the other job’s run. Reload the detail link and confirm the same job opens.
3. **Open a conversation and read its messages.** Reuse `GET /ui/api/conversations` and its existing response, also used by setup. Add `GET /ui/api/conversations/{conversationId}/messages` to the browser channel account routes with `messages:read`. Read the newest 50 messages with the existing `listRecentMessages` repository method (through the conversation control service), scoped to the session app and selected conversation, and return them oldest to newest. Return only display fields. Keep that order and distinguish an empty conversation from an unavailable one.
   - Keep list search, filters and links, rebuilt on the fields the existing response returns. `operations-search.ts` filters on the stored conversation status (`active`, `archived`, `disabled`), sorts by `title`, `status` or `updated` (default `updated`, newest first), and searches the title. Drop provider and agent columns, sorts and search terms the response does not carry. Use the same list for Overview’s conversation count and recent links. Replace the detail page’s fixed threads with real sender, time and text in Recent messages. Omit invented metadata and sample people. Policy and approver editing stay outside this change.
   - Seed two conversations with distinct messages. Open one by title from Conversations, check its messages in order and exclude the other conversation’s text. Seed 51 messages in the first conversation and check the oldest one is absent and the newest is shown last. Follow the second link and check the messages change with the selection.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Answer a waiting question | Waiting on you lists real questions. An accepted answer stays saved after reload. | 1 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-questions.ts`, `apps/web/src/features/operations/operations-queries.ts`, `apps/web/src/features/operations/operations-preview.ts`, `apps/web/src/features/operations/routes/interactions-route.tsx`, `apps/web/src/features/operations/routes/overview-route.tsx`, `apps/core/test/e2e/console-activity.postgres.e2e.test.ts` | “Waiting on you saves the selected answer and removes the answered question after reload” (1) | - | Yes | |
| T2 | Read job history | Jobs lists real jobs. Opening a job shows only its runs. | 2 | `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-jobs.ts`, `apps/web/src/features/runtime/runtime-queries.ts`, `apps/web/src/features/runtime/runtime-search.ts`, `apps/web/src/features/runtime/jobs-preview.ts`, `apps/web/src/features/runtime/routes/jobs-route.tsx`, `apps/web/src/features/runtime/routes/job-detail-route.tsx`, `apps/core/test/e2e/console-activity.postgres.e2e.test.ts` | “Jobs opens the selected job and shows only its runs” (2) | T1 | Yes | |
| T3 | Read conversation history | Conversations lists real conversations. Opening one shows its messages in order. | 3 | `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-channel-accounts.ts`, `apps/web/src/features/operations/operations-queries.ts`, `apps/web/src/features/operations/operations-preview.ts`, `apps/web/src/features/operations/operations-search.ts`, `apps/web/src/features/operations/routes/overview-route.tsx`, `apps/web/src/features/operations/routes/conversations-route.tsx`, `apps/web/src/features/operations/routes/conversation-detail-route.tsx`, `apps/core/test/e2e/console-activity.postgres.e2e.test.ts` | “Conversations opens the selected conversation and shows only its messages in order” (3) | T2 | Yes | |

New moving parts: none

## Notes

- Use the current browser routes, application services and React Query. Browser sessions cannot call the machine API under `/v1`. Register new paths in the browser dispatch checks and document each method, browser authentication, required scope and purpose in `openapi.ts` with its implementation. T3 extends the existing channel account path matcher. Use `browserFetch` and the existing CSRF header helper for answers. Key detail queries by the selected record. Use existing loading, error and empty states without substituting examples.
- T1 owns the shared signed-in browser setup in the new suite and exercises it from browser to database. Follow `console-employee-tabs.postgres.e2e.test.ts` for Chromium, Vite, the real control server and an isolated Postgres runtime guarded by `hasPostgresIntegrationDatabase`. Configure and clear question durability as in `session-interaction-response.postgres.integration.test.ts`. Each case seeds its own records. T2 and T3 add one case each without copying setup or mocking browser responses.
- The order keeps edits to the route registry, OpenAPI paths and test suite separate. T1 and T3 change only their own entries in the operations queries, examples and Overview. Keep unrelated metrics, diagnostics and other preview pages unchanged. No scoped path overlaps the supplied DIALOG-1/W2 or FULLTEST-1/T4 lists, including tests. No coordinator guide changes.
- Each part has seven hand-edited production paths, including removal of the jobs example file in T2. Allow roughly 400–500 changed lines for T1, 400–500 for T2 including example deletions, and 350–450 for T3. Estimate 180, 80 and 85 new test lines respectively.
- Keep `npm run lint:changed`, `npm run lint:web`, `npm run typecheck` and `npm run typecheck:web` as static checks. The nightly `npm run test:e2e:postgres` includes the suite by filename. Leave required change tests to pull request CI.
