# Restore the full test run

4 parts · Risks: none · New moving parts: none

## What changes for you

- The scheduled full test run gives a reliable result after permission and steering changes.

Design: none (this repairs existing behavior and its tests without changing screens or flows)

## Why

The full test run on main fails across 22 unit test files, and the failures may include both outdated tests and product defects.

## Done when

1. **Each reported failure is checked against current behavior, and stale tests or product defects are repaired as appropriate.**
2. **Updated tests use current behavior and do not restore removed interfaces or legacy names.**
3. **The full test run passes on main.**

## Risks

Risks: none

## For the builders

### Done-when details

1. Use the [failed scheduled job](https://github.com/knacklabs/gantry/actions/runs/49137472238/job/151154498217) from 13 December 2026. Vitest reported 70 failed tests and one suite that could not load across 22 files. Use the individual failures, not the repeated environment error in the closing summary. For each part, record the affected cases, expected behavior, cause, repair and passing check in its review evidence. Group cases with a proven common cause. Rerun whole affected files after fixing setup to catch failures it masked. For a defect, show the current contract failing before fixing its implementation.
2. Compare against [one permission flow](../docs/specs/one-permission-flow.md), [steering](../docs/specs/steer-running-answer.md) and existing boundary tests. Update inputs and assertions together. Keep distinct protections and observable effects. No compatibility paths, removed names in tests, skipped cases, blanket exceptions or longer timeouts to hide failures. Use one test per behavior at the strongest relevant boundary.
3. T4 starts after T1, T2 and T3 merge, so its branch holds every repair. Before close, T4 runs `forge test --full` on that branch and records that unit, integration and web tests all pass through `npm test`. Pull request checks and Nightly E2E cannot establish this result. Trace any newly exposed failure before extending scope. The scheduled [Forge run](https://github.com/knacklabs/gantry/actions/workflows/forge.yml) on main after T4 merges is checked after merge (read note 1), not at T4's close.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Runner startup and results | Both engines start and finish under test, including cancellation and error reporting. | 1, 2 | `apps/core/test/unit/runner/query-loop-error-usage.test.ts`, `apps/core/test/unit/runner/agent-runner-ipc.test.ts`, `apps/core/test/unit/adapters/deepagents-inline-lane.test.ts`, `apps/core/test/unit/adapters/deepagents-stream-normalizer.test.ts`, `apps/core/src/adapters/llm/deepagents-langchain/inline-lane/index.ts`, `apps/core/src/adapters/llm/deepagents-langchain/runner/tool-invocation-id.ts`, `apps/core/src/adapters/llm/anthropic-claude-agent/runner/ipc-input.ts`, `apps/core/src/adapters/llm/anthropic-claude-agent/runner/query-loop-phases-messages.ts` | Run all four unit files, including all 40 child-process cases. Check error usage, cancellation during setup and tool identity. |  | no | |
| T2 | Tool decisions | Chat and jobs enforce the host decision and report the action safely. | 1, 2 | `apps/core/test/unit/adapters/anthropic-terminal-denial-guards.test.ts`, `apps/core/test/unit/adapters/deepagents-gantry-shell-tool.test.ts`, `apps/core/test/unit/adapters/deepagents-third-party-mcp-gate.test.ts`, `apps/core/test/unit/bootstrap/inline-agent-loop-tools.test.ts`, `apps/core/test/unit/application/core-tools-shared.test.ts`, `apps/core/test/unit/application/jobperm-edges.test.ts`, `apps/core/test/unit/runner/tool-permission-gate.test.ts`, `apps/core/test/unit/runtime/ipc-interaction-handler.test.ts`, `apps/core/test/unit/runner/mcp/locked-introspection.test.ts`, `apps/core/src/runner/tool-gate-core.ts`, `apps/core/src/adapters/llm/anthropic-claude-agent/runner/tool-permission-gate.ts`, `apps/core/src/adapters/llm/deepagents-langchain/runner/gantry-shell-tool.ts`, `apps/core/src/adapters/llm/deepagents-langchain/runner/third-party-mcp-gate.ts`, `apps/core/src/app/bootstrap/inline-agent-loop-tools.ts`, `apps/core/src/application/permissions/gantry-tool-risk.ts`, `apps/core/src/runtime/ipc-interaction-handler.ts`, `apps/core/src/runtime/ipc-permission-telemetry.ts`, `apps/core/test/integration/permission-decision-chain.postgres.integration.test.ts` | Run all nine unit files. Check allow and deny before execution, inline side effects and redacted events. Use the Postgres decision chain for signed approval and unattended denial. |  | no | |
| T3 | Permission replies and recovery | An authorized answer settles the right prompt once, including after restart. | 1, 2 | `apps/core/test/unit/application/pending-interaction-durability.test.ts`, `apps/core/test/unit/application/pending-interaction-permission-recovery-orchestrator.test.ts`, `apps/core/test/unit/channels/slack.test.ts`, `apps/core/test/unit/jobs/ipc-capability-template-amendment.test.ts`, `apps/core/test/unit/channels/discord/discord.test.ts`, `apps/core/src/application/interactions/pending-interaction-prompt-binding.ts`, `apps/core/src/application/interactions/pending-interaction-permission-recovery.ts`, `apps/core/src/application/interactions/pending-interaction-permission-recovery-orchestrator.ts`, `apps/core/src/channels/slack/channel-interactions.ts`, `apps/core/src/channels/discord/permission-callback.ts`, `apps/core/src/jobs/ipc-capability-template-amendment.ts`, `apps/core/test/integration/permission-prompt-delivery.postgres.integration.test.ts` | Run all five unit files. Check account access, recovery and recorded approver. Use the Postgres prompt delivery cases for restart and duplicate answers. |  | no | |
| T4 | Follow-up delivery and full run | Pending messages reach the right turn once. The complete scheduled run verifies all repairs. | 1, 2, 3 | `apps/core/test/unit/runtime/group-processing.test.ts`, `apps/core/test/unit/runtime/group-queue.test.ts`, `apps/core/test/unit/runtime/live-turn-authority.test.ts`, `apps/core/test/unit/storage/postgres-raw-sql-allowlist.test.ts`, `apps/core/src/runtime/group-processing.ts`, `apps/core/src/runtime/group-queue.ts`, `apps/core/src/runtime/filesystem-runner-control-port.ts`, `apps/core/src/runtime/live-turn-authority.ts`, `apps/core/src/adapters/storage/postgres/repositories/live-input.postgres.ts`, `apps/core/src/runtime/continuation-input.ts`, `apps/core/test/integration/live-admission-work-items.postgres.integration.test.ts` | Run all four unit files. Check preemption, shutdown, error delivery and the SQL guard. Use Postgres admission tests for concurrent consumers and lost runners. Run `forge test --full` on the branch with all repairs before close. | T1, T2, T3 | no | |

New moving parts: none

## Notes

Start with the existing fixtures. Production paths are available only for demonstrated defects. No changes to test selection, workflows or shared guides. The four scopes are disjoint and avoid all DIALOG-1/W2 paths. T4 owns the combined result, so it starts after the other three parts merge and runs the full suite on its branch. The scheduled run on main is an after-merge check.

### T1 — 42 failed tests and one suite load failure

- Supply isolated workspace paths before the query modules load. Stage the permission client and its imports in the existing temporary runner tree. Keep the SDK fake, drain both output streams and retain child diagnostics.
- Verify startup and mid-query input against current steering delivery. Preserve usage on the single error frame.
- Distinguish cancellation during model setup from a genuine startup error. Check provider tool identity separately from tracing metadata.

Estimate 1 production file, 200–350 changed lines, up to 180 new test lines. Share the child setup across all 40 cases.

### T2 — 12 failed tests

- Trace protected writes and denied tools through the host for both engines. Assert denied calls never execute and scheduled denials retain their classification.
- Exercise approved memory and notification calls through the real gate. Check dispatcher risk separately from enforcement.
- Check invocation identity, the executed shell command and redacted decision events for both command tools. Keep secrets out of recorded output.

Estimate 0–2 production files, 220–380 changed lines, up to 180 new test lines. Reuse the signed permission chain and parameterized command cases.

### T3 — 8 failed tests

- Bind the redacted prompt to its app and provider message. Recover only choices actually offered, and update settled copies without another notification.
- Verify Slack account isolation and Discord authorization through the current recovery path.
- Await the amendment repository write and assert the resolved human principal. The test currently waits for a message that approval no longer sends.

Estimate 0–2 production files, 160–300 changed lines, up to 140 new test lines. Share prompt setup and keep durable recovery proof in the existing Postgres suite.

### T4 — 8 failed tests

- Observe continuation and close writes through the runner control port. Check idle preemption and shutdown signal once, with the correct reason.
- Check visible error delivery ordering and distinguish confirmed input, pending input returned for the next turn and unread input kept as history on stop.
- Verify the transaction lock in `live-input.postgres.ts` shares the per-app admission lock. If confirmed, document that file alone in the SQL allowlist and keep the general scan intact.

Estimate 0–2 production files, 120–260 changed lines, up to 110 new test lines. Reuse the admission tests for disjoint consumers and next-turn delivery. Leave required change tests to pull request CI and use focused runs for diagnosis.
