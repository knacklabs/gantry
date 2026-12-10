# Approve job notifications sent to another conversation

2 parts · Risks: none · New moving parts: none

## What changes for you

- When you create or update a job in chat and choose to send its notices to another conversation, Gantry asks for approval in the chat where you made the request. Gantry saves the destination only after approval.

## Why

The current job service rejects notification routes to another conversation when no approval service is connected, so people cannot approve and use those routes.

## Done when

1. **A person can approve a different notification destination in the originating conversation, and the job can then send its notices there.**
2. **A denied or undeliverable approval leaves the requested route unsaved.**
3. **A notification route in the same conversation does not require this approval.**

## Risks

Risks: none. The existing job record can store the originating account without a schema migration or data rewrite.

## For the builders

### Done-when details

1. In **“approves notification destinations from the originating conversation”**, use the real scheduler tools to preview a job, create it with an external destination, and then approve a replacement destination on update. The preview does not ask for approval or save a job. Check that the request reaches the originating conversation, account and thread and that the saved routes change only after the decision. Run the updated job and observe its notice at the approved destination. Use a replacement that omits the origin from the delivery list so the same test also proves that the origin can still manage and run the job.
2. In **“leaves notification routes unsaved when approval is denied or undeliverable”**, deny an update and simulate a failed delivery of the approval request on create. Check that the update leaves the existing destination in place, the new job is absent, and both tool calls report failure.
3. In **“saves a same-conversation notification route without approval”**, use an account-bound chat and choose a different topic in that same conversation and account. Check that the scheduler saves the destination without opening a permission prompt and that the origin can still read the job. The existing service rule treats another provider account as outside the origin, even when the conversation identifier matches.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Keep job ownership with the originating chat | The job keeps its originating account separately from its notice destinations. A destination in the originating conversation and account saves without an approval step. | 3 | `apps/core/src/domain/job-types.ts`, `apps/core/src/adapters/storage/postgres/services/canonical-job-target-state.ts`, `apps/core/src/application/jobs/job-management-access.ts`, `apps/core/src/application/jobs/job-management-types.ts`, `apps/core/src/application/jobs/job-management-service.ts`, `apps/core/src/application/jobs/job-management-update.ts`, `apps/core/src/jobs/execution-context.ts`, `apps/core/src/runner/mcp/tools/scheduler-tool-helpers.ts`, `apps/core/test/e2e/job-notification-route-approval.postgres.e2e.test.ts` (new) | E2E “saves a same-conversation notification route without approval”. Run `apps/core/test/unit/application/jobs-use-cases.test.ts`, `apps/core/test/unit/application/job-notification-route-approval.test.ts`, and `apps/core/test/unit/jobs/execution-context.test.ts`. | | yes | |
| T2 | Ask in the originating chat before saving another destination | The existing permission request lets someone approve the exact destinations for a create or update. An approved destination receives notices, and a decline or failed prompt leaves the requested routes unsaved. | 1, 2 | `apps/core/src/jobs/ipc-scheduler-create-handlers.ts`, `apps/core/src/jobs/ipc-scheduler-mutate-handlers.ts`, `apps/core/src/jobs/ipc-scheduler-notification-route-approval.ts` (new), `apps/core/src/runtime/ipc-long-running-task.ts`, `apps/core/src/runner/mcp/tools/scheduler.ts`, `apps/core/test/e2e/job-notification-route-approval.postgres.e2e.test.ts`, `docs/architecture/agent-e2e-test-matrix.md` | E2E “approves notification destinations from the originating conversation” and “leaves notification routes unsaved when approval is denied or undeliverable”. Run `apps/core/test/unit/runner/mcp/scheduler-tools.test.ts` and `apps/core/test/unit/runner/ipc-mcp-stdio.test.ts`. | T1 | yes | |

### T1 details

**Done when**

- The originating chat can save a different topic in the same conversation and account without approval, then read the job.

- Estimate eight hand-edited production files. Store the provider account from signed scheduler context in the existing job execution context on create or upsert and preserve it on update. Have management access and scheduled execution use that account even when the originating conversation is absent from the delivery list. Keep the existing account check for records without an execution account and verify the new value survives the Postgres round trip. Delivery still follows the stored destination list.
- When a scheduler tool argument supplies a topic in the originating conversation without an account, fill in the originating account before checking the route. Expose whether the resulting route list crosses origin conversation or account so T2 can choose the existing interactive wait. The host remains responsible for the approval decision.
- Give `JobManagementServiceDeps` the existing optional `approveJobNotificationRoutes` contract and use it in the existing pre-write gates for scheduler create and update. T2 supplies the callback at the scheduler IPC boundary.

### T2 details

**Done when**

- An approval in the originating chat lets the job send notices to the chosen destination.
- Declining the request or failing to deliver it leaves the requested destinations unsaved.

- Estimate five hand-edited production files. Supply the same callback to both signed scheduler mutation handlers. Use the existing durable permission request and origin-channel approver check. Bind the request to the normalized destinations and accept only a human decision for that request from the origin. It applies to that mutation only. Follow the approved flow design for what users see, including the creation result so it reports where notices will go.
- Use the existing long-running IPC dispatch and interactive approval wait for mutations that may prompt. The watcher must keep handling other requests while approval is pending. Use existing cancellation and source-turn checks so a decision for an ended turn cannot authorize a write. A missing prompt surface, declined decision or delivery failure must fail before the job write.

New moving parts: none

## Notes

- Use the existing permission path and scheduled delivery. This plan covers job creation and updates through scheduler tools in chat. The Control API keeps its existing route checks.
- Compared both task scopes with the started job-run removal and permission-flow parts. Those parts own the schema and migration files, background-work tests and shared permission UI implementation. This story reads their contracts through the existing interfaces. T1 owns the job-service and route-normalization changes. T2 follows T1 and extends its end-to-end file. T2 owns the jobs section of the end-to-end matrix for this story.
- Share one real-runtime and disposable Postgres fixture across the three cases. Fake the runner and channel at their boundaries and use the real permission request, job storage and delivery paths. Reuse the existing harness and aim to keep the three cases within about 250 new hand-written test lines. Add the three test citations to the jobs section of the end-to-end matrix. End-to-end tests run nightly. Use `npm run typecheck` and `npm run check:architecture` for the implementation checks.
- Surface impact. The scheduler tools, runtime and job JSON stored in Postgres change. Tests and the end-to-end matrix gain evidence. Approval audit and cancellation use the existing path. Settings, Control API, SDK, CLI and provider adapters keep their current contracts.

### Question for the owner

Can you add the chat approval flow for job notifications, using the existing approval prompt if it fits?

Owner answer (2026-12-11): Yes. Add the chat approval step and reuse the existing permission prompt (the approve/deny card people already see). No new card type.
