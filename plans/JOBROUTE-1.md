# Approve job notifications sent to another conversation

2 parts · Risks: none · New moving parts: none

## What changes for you

- When you create or update a job in chat and choose to send its notices to another conversation, Gantry asks for approval in the chat where you made the request. Gantry saves the destination only after approval.

Design: none (reuses the existing chat permission prompt in the originating chat and thread; it shows where the job will send notices and offers Allow once or Cancel)

## Why

The current job service rejects notification routes to another conversation when no approval service is connected, so people cannot approve and use those routes.

## Done when

1. **A person can approve a different notification destination in the originating conversation, and the job can then send its notices there.**
2. **A denied or undeliverable approval leaves the requested route unsaved.**
3. **A notification route in the same conversation does not require this approval.**

## Risks

Risks: none. The originating account fits in the existing job record. There is no migration or data rewrite.

## For the builders

### Done-when details

1. In **“approves notification destinations from the originating conversation”**, use the real scheduler tools to preview a job, create it with another conversation as the destination, and then approve a replacement destination on update. The preview does not ask for approval or save a job. Check that each prompt names the requested destinations and reaches the originating conversation, account and thread. While create is waiting, check that there is no job record. While update is waiting, read the job through the scheduler tool and check that it still has the first destination. After approval, check the saved routes and the tool's confirmation. Use a replacement that omits the origin, then read and run the updated job from the originating conversation and observe the terminal notice at the approved destination.
2. In **“leaves notification routes unsaved when approval is denied or undeliverable”**, deny an update and simulate a failed delivery of the approval request on create. Check that the update leaves the existing destination in place, the new job is absent, and both tool calls report failure.
3. In **“saves a same-conversation notification route without approval”**, use an account-bound chat and choose a different topic in that same conversation on create and update. Check that the scheduler saves the destination without opening a permission prompt and that the origin can still read the job. The existing service rule treats another provider account as outside the origin, even when the conversation identifier matches.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Keep job ownership with the originating chat | A job can send notices to another topic in its own conversation without asking for approval. | 3 | `apps/core/src/domain/job-types.ts`, `apps/core/src/adapters/storage/postgres/services/canonical-job-target-state.ts`, `apps/core/src/application/jobs/job-management-access.ts`, `apps/core/src/application/jobs/job-management-types.ts`, `apps/core/src/application/jobs/job-management-helpers.ts`, `apps/core/src/application/jobs/job-management-service.ts`, `apps/core/src/application/jobs/job-management-update.ts`, `apps/core/src/jobs/execution-context.ts`, `apps/core/test/e2e/job-notification-route-approval.postgres.e2e.test.ts` (new) | E2E “saves a same-conversation notification route without approval”. Run `apps/core/test/unit/application/jobs-use-cases.test.ts`, `apps/core/test/unit/application/job-notification-route-approval.test.ts`, and `apps/core/test/unit/jobs/execution-context.test.ts`. | | yes | |
| T2 | Ask in the originating chat before saving another destination | An authorized person can use the existing permission prompt to approve where job notices will go. The job saves the destinations only after approval. | 1, 2 | `apps/core/src/jobs/ipc-scheduler-create-handlers.ts`, `apps/core/src/jobs/ipc-scheduler-mutate-handlers.ts`, `apps/core/src/jobs/ipc-scheduler-notification-route-approval.ts` (new), `apps/core/src/runtime/ipc.ts`, `apps/core/src/runtime/ipc-long-running-task.ts`, `apps/core/src/runner/mcp/tools/scheduler-tool-helpers.ts`, `apps/core/test/e2e/job-notification-route-approval.postgres.e2e.test.ts`, `docs/architecture/agent-e2e-test-matrix.md` (Jobs section) | E2E “approves notification destinations from the originating conversation” and “leaves notification routes unsaved when approval is denied or undeliverable”. Run `apps/core/test/unit/runner/mcp/scheduler-tools.test.ts` and `apps/core/test/unit/runner/ipc-mcp-stdio.test.ts`. | T1 | yes | |

### T1 details

**Done when**

- The originating chat can save a different topic in the same conversation and account without approval, then read the job.

**Implementation**

- Estimate eight hand-edited production files. Store the provider account from the authenticated scheduler context in the existing job execution context on create or upsert. Preserve it when the update replaces the execution context. When a scheduler update replaces the routes on a job whose execution context has no account, record the authenticated account before removing the old routes. Read the account back from Postgres. Scheduler access and execution use the stored account even if the origin is absent from the notice list. Keep the current route-based resolution for jobs without a stored execution account.
- For a scheduler route in the originating conversation with an omitted account, fill in the authenticated account before comparing and saving routes. An explicitly different account still requires approval. Use the same rule for create and update, and keep it available for the host's dispatch check in T2.
- Type the existing optional `approveJobNotificationRoutes` dependency on `JobManagementServiceDeps` and use it in the pre-write gates. Return the saved routes from `upsertJobFromIpc` so T2 can use them in the confirmation. Update already returns the updated job.

### T2 details

**Done when**

- A person can approve a destination from the originating chat and see the job send its notice there.
- Declining the request or failing to deliver it leaves the requested destinations unsaved.

**Implementation**

- Estimate six hand-edited production files. Wire one approval callback into the scheduler create and update handlers. Keep the preview and confirmation token ahead of the create gate. Use the task handler's durable permission request with `same_channel`, `allow_once` and `cancel`. Address it to the authenticated origin account and thread. Show the job and the normalized destination conversations, threads or topics, and any explicit destination account with the existing prompt details. Use the existing origin approver check to accept an authorized person's approval for this request only.
- Dispatch confirmed upserts and route updates that may prompt through the existing long-running IPC path so the watcher can process other requests. Let the runner use the existing interactive wait for these requests and keep the standard wait for ordinary writes. Recheck the existing source-turn restriction after the decision. A cancellation, unavailable approval surface or failed delivery must return an error before the write. Use the saved routes in the create confirmation and in the update confirmation when the routes change.

New moving parts: none

## Notes

- This story covers scheduler tool creates and updates from chat. Use the existing permission and scheduled delivery paths.
- Compared both task scopes with JOBRUNS-1/T1 and PERMFLOW-1/T5, including their tests and architecture references. T1 owns the job service and stored execution account. T2 owns the scheduler permission caller, wait and dispatch, and the three citations in the Jobs section of the end-to-end matrix. T2 extends the test file after T1. The jobs schema, background-work tests and shared prompt builders belong to the other parts.
- Share the disposable Postgres fixture from `apps/core/test/harness/postgres-integration-runtime.ts` and reuse the channel and runner setup in `apps/core/test/harness/runtime-flow-harness.ts` and `apps/core/test/harness/fake-channel.ts`. Drive the scheduler tools through signed IPC, settle approval through the existing response path and observe delivery at the channel boundary. Share setup for the two failure variants in one case and aim for about 250 new hand-written test lines across all three cases. End-to-end tests run nightly. Use `npm run typecheck` and `npm run check:architecture` for implementation checks.
- The scheduler tools, runtime and job JSON stored in Postgres change. Approval audit and cancellation use the existing permission path. Tests and the end-to-end matrix capture the evidence.

### Owner's answer

Can you add the chat approval flow for job notifications, using the existing approval prompt if it fits?

Owner answer (2026-12-11): Yes. Add the chat approval step and reuse the existing permission prompt (the approve/deny card people already see). No new card type.
