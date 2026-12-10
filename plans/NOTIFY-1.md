# Let AI employees send notifications

2 parts · Risks: a Slack post can be visible before delivery is confirmed · New moving parts: none

## What changes for you

- An AI employee with permission to send notifications can post to a Slack channel where it is installed. It can use the exact channel name or ID.
- The employee receives confirmation when Slack accepts the post, or an error that tells it what it can do next.

Design: none (the employee uses the existing chat flow, and Slack displays a standard channel message).

## Why

An AI employee cannot currently use a dedicated tool to notify another conversation.

## Done when

1. **An employee can send a notification to an eligible channel and receive confirmation.**
2. **An unavailable or ambiguous destination is rejected without posting.**
3. **Scheduled jobs continue to use their existing completion notifications.**

## Risks

- A Slack post is visible to channel members as soon as Slack accepts it. Gantry checks the destination and sending account before posting. If the result is uncertain, the employee is told to check the channel before trying again.

## For the builders

### Done-when details

1. **Send and confirm.** Add the reviewed `notifications.send` capability to the existing catalog. An administrator selects it for the employee through the existing capability controls. It projects the exact `mcp__gantry__send_notification` rule and is off by default. The host rechecks the effective capability and authenticated origin as part of the call. The active, channel-wide install is the target conversation's opt-in for this capability. Use a live chat turn with the employee's current authority. Locked, restricted and scheduled runs cannot use the tool.

   The tool accepts `destination` (1–160 characters) and `text` (1–4,000 characters), both trimmed and nonblank. It posts the supplied text as a new top-level Slack message on the resolved provider account. Keep the caller's thread on the response side only. Reuse durable outbound delivery. Report success with the resolved channel and Slack's message reference only after a confirmed provider receipt. If the capability is missing, tell the employee to ask an administrator to enable it. If the provider response or confirmation is missing, tell the employee that delivery could not be confirmed and to check the channel before retrying. The tool never automatically resends on that outcome. End-to-end proof is `posts by channel name and returns Slack confirmation` for the in-process runtime and `posts by channel ID through the runner and returns Slack confirmation` for the worker.

2. **Reject before posting.** Resolve eligible targets from current Gantry records. Require an active top-level install for the authenticated app and employee, an active Slack channel conversation, and its active Slack account. Scope a Slack-origin call to its originating account. For other origins, require a unique match among that employee's installed Slack accounts. Compare the full channel name with or without `#`, or the exact Slack channel ID. Count distinct account-and-channel pairs. If the requested target is missing, disabled, or outside those records, tell the employee to use a channel where it is installed. For an ambiguous name, suggest the Slack channel ID. If the ID is ambiguous across accounts, tell the employee to use a unique eligible destination. Reject all of these cases before any provider call and keep channel details from other accounts private. A disconnected account returns an unavailable error and cannot fall back to another account. The end-to-end proof is `rejects unavailable and ambiguous destinations without posting`.

3. **Keep scheduler completion delivery.** The scheduler continues to post its existing terminal message to its stored route with the existing delivery and settlement path, even if the employee has the new capability. The worker checks the host-owned run restriction before acting, so a scheduled run cannot use the direct notification path by omitting job fields. The end-to-end proof is `keeps scheduled completion on its stored route`, which observes one terminal message there and zero direct notifications from the scheduled invocation.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Send from an in-process chat turn | The selected capability sends to an installed Slack channel and returns a verified delivery result. About 9 hand-edited production files. | 1, 2 | `apps/core/src/application/core-tools/send-notification.ts`, `apps/core/src/app/bootstrap/channel-wiring.ts`, `apps/core/src/app/bootstrap/channel-wiring-types.ts`, `apps/core/src/app/bootstrap/inline-agent-loop-tools.ts`, `apps/core/src/app/bootstrap/inline-agent-loop-tool-types.ts`, `apps/core/src/runtime/core-tools/registry.ts`, `apps/core/src/runtime/core-tools/schemas.ts`, `apps/core/src/shared/admin-mcp-tools.ts`, `apps/core/src/adapters/storage/postgres/seeds.ts`, `apps/core/test/e2e/send-notification.postgres.e2e.test.ts` | Add `posts by channel name and returns Slack confirmation` and `rejects unavailable and ambiguous destinations without posting` to `apps/core/test/e2e/send-notification.postgres.e2e.test.ts`. Use the same fixture to cover a missing capability and missing provider confirmation. Run `npm run typecheck` and `npm run check:architecture`. | | yes | |
| T2 | Send from a worker chat turn | The worker uses the same host operation through signed requests, and scheduled completion stays on its stored route. About 6 hand-edited production files. | 1, 3 | `apps/core/src/runner/mcp/tools/messaging.ts`, `apps/core/src/shared/gantry-mcp-tool-surface.ts`, `apps/core/src/jobs/ipc-send-notification-handler.ts`, `apps/core/src/jobs/ipc-handler.ts`, `apps/core/src/runtime/ipc-domain-types.ts`, `apps/core/src/app/bootstrap/runtime-services.ts`, `apps/core/test/e2e/send-notification.postgres.e2e.test.ts`, `docs/architecture/agent-e2e-test-matrix.md` | Extend `apps/core/test/e2e/send-notification.postgres.e2e.test.ts` with `posts by channel ID through the runner and returns Slack confirmation` and `keeps scheduled completion on its stored route`. Run `npm run typecheck`, `npm run check:architecture` and `npm run test:integration:postgres -- apps/core/test/integration/jobs-runs-memory-flow.postgres.integration.test.ts`. | T1 | yes | |

New moving parts: none

## Notes

### Part outcomes

**T1 — Send from an in-process chat turn**

- A live turn with the capability can post by channel name and gets a receipt only after Slack confirms delivery.
- A missing or ambiguous target, or a missing capability, results in zero provider calls.

**T2 — Send from a worker chat turn**

- A live worker can post by channel ID and receives the host's signed delivery result.
- A scheduled run sends its normal completion message only to its stored route. Its attempt to use the notification tool results in zero direct posts.

### Build boundaries

- T1 owns the tool inputs, result, capability definition and shared host send. Its nine production files keep registration, routing and the first working send together. Read the existing tool access, conversation-install, conversation and provider-account records. Use the canonical Slack channel title and external ID. Use exact account routing and require a provider receipt before recording a confirmed notification. Preserve existing send behavior and stay within file line limits.
- T2 reuses T1's host operation. Use the existing signed task request and response path, as the canvas tools do. Keep the authenticated chat, account and thread on the IPC envelope and the requested destination only in the tool payload. Resolve the origin with `resolveRunnerIpcRoute` and look up `permissionRunRestriction` using the response key and agent folder. Refuse missing or restricted run context, scheduled runs and delegated work at the host. Use the existing projection to hide the tool from autonomous and locked workers. Keep the MCP description channel-neutral.
- The parts reuse one Postgres end-to-end fixture with a fake runner and Slack transport. T1 owns the name, target rejection and provider-receipt cases. T2 adds the signed worker and scheduled cases to that file after T1 and owns the test matrix update. Use the real tool entry points and outbound storage. Reuse the existing scheduler integration fixture and its terminal-delivery assertions. Keep each part below about 250 new handwritten test lines by sharing setup. The Postgres end-to-end file runs in the nightly lane. Close uses the named tests as evidence in the repo.
- The production paths, tests and matrix guide were checked against the started scopes for `JOBRUNS-1/T1` and `PERMFLOW-1/T5`. `JOBRUNS-1/T1` owns async task and job storage work. `PERMFLOW-1/T5` owns permission prompt and decision changes and its architecture-check references. This story uses those existing interfaces and owns the notification-specific test file and its test matrix entries. It can start independently of both parts.

### Surfaces and evidence

| Surface | Effect |
|---|---|
| Chat and Slack | Existing chat entry point, standard Slack channel message and tool result returned to the employee. |
| Capability controls | The current catalog and capability selection show the new opt-in capability. Existing grants and settings format apply. |
| Storage and runtime | Existing Postgres installation records and outbound delivery evidence, with an existing signed IPC lane for workers. |
| Scheduled jobs | Stored notification routes and terminal delivery remain the scheduler's responsibility. The existing integration test `uses durable scheduler lifecycle notifications for scheduler runs` covers that path in PR CI. |

The reference implementation established the installed-channel rule and exact capability name. This plan uses the current signed task and durable outbound paths for delivery and checks the target against the existing conversation policy. [Reference change](https://github.com/knacklabs/gantry/commit/286902eccf61ef866b3c9d0867156e5deed62028) · [IPC authorization](../docs/SECURITY.md#4-ipc-authorization) · [Scheduler delivery](../docs/architecture/areas/03-jobs.md#b-a-timed-job-runs-and-reports-its-outcome)
